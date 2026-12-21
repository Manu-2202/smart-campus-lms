import { useEffect, useRef } from "react";

interface ProctorOptions {
  enabled: boolean;
  requireCamera: boolean;
  requireMic: boolean;
  detectMicNoise?: boolean;
  videoRef: React.RefObject<HTMLVideoElement>;
  streamRef: React.MutableRefObject<MediaStream | null>;
  onReportEvent: (type: string, meta?: any) => Promise<any>;
  onCameraStatus: (ok: boolean) => void;
  onMicStatus: (ok: boolean) => void;
  onWarning: (msg: string) => void;
  onMobileDetected: (confidence: number) => void;
  onAiStatus?: (status: "loading" | "active" | "fallback" | "error") => void;
  onFallbackFrame?: (imageBase64: string) => Promise<void>;
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

/**
 * Shared webcam & audio proctoring hook (NO screen recording / NO screenshots stored).
 * - Uses higher confidence + multi-frame confirmation so no mobile warning fires falsely when no phone is involved.
 * - Monitors microphone permission loss, track mute, and sustained loud background speech/noise.
 */
export function useWebcamProctor({
  enabled,
  requireCamera,
  requireMic,
  detectMicNoise = false,
  videoRef,
  streamRef,
  onReportEvent,
  onCameraStatus,
  onMicStatus,
  onWarning,
  onMobileDetected,
  onAiStatus,
  onFallbackFrame,
}: ProctorOptions) {
  const mobileFired = useRef(false);
  const phoneStreak = useRef<number[]>([]);
  const missingStreak = useRef(0);
  const awayStreak = useRef(0);
  const camDown = useRef(false);
  const micDown = useRef(false);
  const micMutedRef = useRef(false);
  const noiseStreak = useRef(0);
  const lastEvAt = useRef<Record<string, number>>({});

  const emitOnce = (type: string, cooldownMs: number, msg: string, meta?: any) => {
    const now = Date.now();
    if (now - (lastEvAt.current[type] ?? 0) < cooldownMs) return;
    lastEvAt.current[type] = now;
    if (msg) onWarning(msg);
    onReportEvent(type, { eventId: uid(), ...meta }).catch(() => {});
  };

  // Device + microphone disconnect / mute checks
  useEffect(() => {
    if (!enabled || (!requireCamera && !requireMic)) return;

    const checkDevices = async () => {
      const s = streamRef.current;
      if (requireCamera) {
        const vt = s?.getVideoTracks()?.[0];
        const live = !!(vt && vt.readyState === "live" && vt.enabled);
        if (!live && !camDown.current) {
          camDown.current = true;
          onCameraStatus(false);
          emitOnce("camera_lost", 8000, "Camera disconnected or disabled! Reconnect your camera immediately.");
        } else if (live && camDown.current) {
          camDown.current = false;
          onCameraStatus(true);
          emitOnce("camera_restored", 4000, "");
        }
      }

      if (requireMic) {
        const at = s?.getAudioTracks()?.[0];
        const micLive = !!(at && at.readyState === "live");
        const micMuted = !!(at && at.readyState === "live" && (!at.enabled || at.muted));
        let permDenied = false;
        try {
          const p = await navigator.permissions?.query?.({ name: "microphone" as PermissionName });
          if (p?.state === "denied") permDenied = true;
        } catch { /* unsupported browser query */ }

        if ((!micLive || permDenied) && !micDown.current) {
          micDown.current = true;
          onMicStatus(false);
          emitOnce("mic_revoked", 8000, "Microphone warning: Access disconnected or revoked!");
        } else if (micLive && !permDenied && micDown.current) {
          micDown.current = false;
          onMicStatus(!micMuted);
          if (!micMuted) emitOnce("mic_restored", 4000, "");
        } else if (micLive && !permDenied && micMuted && !micMutedRef.current) {
          micMutedRef.current = true;
          onMicStatus(false);
          emitOnce("mic_muted", 12_000, "Microphone warning: Your microphone is muted. Please unmute immediately.");
        } else if (micLive && !permDenied && !micMuted && micMutedRef.current) {
          micMutedRef.current = false;
          onMicStatus(true);
          emitOnce("mic_restored", 4000, "");
        }
      }
    };

    const devTimer = setInterval(checkDevices, 2000);
    return () => clearInterval(devTimer);
  }, [enabled, requireCamera, requireMic]); // eslint-disable-line

  // Microphone audio level monitoring (detects loud speech / background audio during exams)
  useEffect(() => {
    if (!enabled || !requireMic || !detectMicNoise) return;
    let ac: AudioContext | null = null;
    let timer: any = null;
    let stopped = false;

    const startAudioMonitor = () => {
      const s = streamRef.current;
      const track = s?.getAudioTracks()?.[0];
      if (!s || !track || track.readyState !== "live" || stopped) return;
      try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        if (!Ctx) return;
        ac = new Ctx();
        const src = ac.createMediaStreamSource(new MediaStream([track]));
        const analyser = ac.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);

        timer = setInterval(() => {
          if (stopped || !track.enabled || track.muted || track.readyState !== "live") {
            noiseStreak.current = 0;
            return;
          }
          if (ac?.state === "suspended") ac.resume().catch(() => {});
          analyser.getByteTimeDomainData(buf);
          let sumSq = 0;
          for (let i = 0; i < buf.length; i++) {
            const norm = (buf[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / buf.length);
          if (rms > 0.16) {
            noiseStreak.current += 1;
            if (noiseStreak.current >= 2) {
              emitOnce(
                "mic_noise_detected",
                15_000,
                "Microphone warning: Background speech or loud audio detected.",
                { level: Number(rms.toFixed(3)) }
              );
              noiseStreak.current = 0;
            }
          } else {
            noiseStreak.current = 0;
          }
        }, 1000);
      } catch { /* ignore unsupported audio monitor */ }
    };

    const boot = setTimeout(startAudioMonitor, 800);
    return () => {
      stopped = true;
      clearTimeout(boot);
      if (timer) clearInterval(timer);
      ac?.close().catch(() => {});
    };
  }, [enabled, requireMic, detectMicNoise]); // eslint-disable-line

  useEffect(() => {
    if (!enabled || !requireCamera) return;
    let cancelled = false;
    let objTimer: any = null;
    let faceTimer: any = null;
    let fallbackTimer: any = null;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    const captureFrameCanvas = () => {
      const v = videoRef.current;
      if (!v || !streamRef.current || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0 || !ctx) return null;
      const w = Math.min(640, v.videoWidth);
      const h = Math.round((v.videoHeight / v.videoWidth) * w);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(v, 0, 0, w, h);
      return canvas;
    };

    (async () => {
      onAiStatus?.("loading");
      let tfReady = false;
      try {
        const tf = await import("@tensorflow/tfjs");
        await tf.ready();
        tfReady = true;
      } catch {
        tfReady = false;
      }

      if (!tfReady || cancelled) {
        if (!cancelled) {
          onAiStatus?.(onFallbackFrame ? "fallback" : "error");
          if (onFallbackFrame) {
            fallbackTimer = setInterval(() => {
              if (cancelled || mobileFired.current) return;
              const c = captureFrameCanvas();
              if (!c) return;
              const img = c.toDataURL("image/jpeg", 0.65).split(",")[1];
              onFallbackFrame(img).catch(() => {});
            }, 4000);
          }
        }
        return;
      }

      // 1) Independent COCO-SSD Object Detector with false-positive guard
      (async () => {
        try {
          const cocoSsd = await import("@tensorflow-models/coco-ssd");
          let objModel: any = null;
          try {
            objModel = await cocoSsd.load({ base: "mobilenet_v2" });
          } catch {
            objModel = await cocoSsd.load({ base: "lite_mobilenet_v2" });
          }
          if (cancelled) return;
          onAiStatus?.("active");

          objTimer = setInterval(async () => {
            if (cancelled || mobileFired.current) return;
            const c = captureFrameCanvas();
            if (!c) return;
            try {
              // High threshold (0.65) + overlap/area check + unbroken streak to eliminate false detections
              const preds = await objModel.detect(c, 10, 0.65);
              const frameArea = Math.max(1, c.width * c.height);
              const iou = (a: number[], b: number[]) => {
                const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
                const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
                const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
                const uni = a[2] * a[3] + b[2] * b[3] - inter;
                return uni > 0 ? inter / uni : 0;
              };
              const nonPhoneDistractors = preds.filter((p: any) => ["book", "remote", "keyboard", "laptop", "mouse", "tv"].includes(p.class));
              const phone = preds
                .filter((p: any) => {
                  if (p.class !== "cell phone") return false;
                  const bb = (p.bbox ?? [0, 0, 0, 0]) as [number, number, number, number];
                  const ratio = (bb[2] * bb[3]) / frameArea;
                  if (ratio < 0.03 || ratio > 0.55) return false;
                  // Ignore if an overlapping non-phone object (e.g. remote/book/laptop) fits the same region
                  if (nonPhoneDistractors.some((d: any) => iou(bb, d.bbox ?? [0, 0, 0, 0]) >= 0.35 && d.score >= p.score - 0.08)) return false;
                  return true;
                })
                .sort((a: any, b: any) => b.score - a.score)[0];

              if (!phone || cancelled || mobileFired.current) {
                phoneStreak.current = [];
                return;
              }

              phoneStreak.current = [...phoneStreak.current, phone.score];
              const len = phoneStreak.current.length;
              const strongStreak = phoneStreak.current.every(s => s >= 0.78);

              if (len <= 2) {
                emitOnce(
                  "phone_warning",
                  12_000,
                  "Mobile Warning: Possible mobile-like object in view. If no mobile is used, keep hands and desk clear.",
                  { confidence: Number(phone.score.toFixed(3)), streak: len }
                );
                return;
              }

              // Terminate only after uninterrupted confirmation (4 consecutive frames >=0.65 OR 3 consecutive frames >=0.78)
              if (len >= 4 || (len >= 3 && strongStreak)) {
                mobileFired.current = true;
                onMobileDetected(Number(phone.score.toFixed(3)));
              }
            } catch { /* ignore single frame tensor error */ }
          }, 800);
        } catch {
          if (!cancelled) {
            onAiStatus?.(onFallbackFrame ? "fallback" : "error");
            if (onFallbackFrame) {
              fallbackTimer = setInterval(() => {
                if (cancelled || mobileFired.current) return;
                const c = captureFrameCanvas();
                if (!c) return;
                const img = c.toDataURL("image/jpeg", 0.65).split(",")[1];
                onFallbackFrame(img).catch(() => {});
              }, 4000);
            }
          }
        }
      })();

      // 2) Independent BlazeFace Detector for Face Presence, Multi-Face & Looking Away
      (async () => {
        try {
          const blazeface = await import("@tensorflow-models/blazeface");
          const faceModel = await blazeface.load();
          if (cancelled) return;

          faceTimer = setInterval(async () => {
            if (cancelled || mobileFired.current) return;
            const c = captureFrameCanvas();
            if (!c) return;
            try {
              const faces = await faceModel.estimateFaces(c, false);
              if (cancelled) return;
              if (faces.length === 0) {
                missingStreak.current += 1;
                awayStreak.current = 0;
                if (missingStreak.current >= 2) {
                  emitOnce("face_missing", 15_000, "Face not visible in webcam. Please stay centered in view.", { faces: 0 });
                }
              } else if (faces.length > 1) {
                missingStreak.current = 0;
                awayStreak.current = 0;
                emitOnce("multiple_faces", 15_000, `Warning: ${faces.length} faces detected in camera view.`, { faces: faces.length });
              } else {
                missingStreak.current = 0;
                const f: any = faces[0];
                const tl = f.topLeft as [number, number];
                const br = f.bottomRight as [number, number];
                const lm = f.landmarks as [number, number][] | undefined;
                let lookingAway = false;
                if (lm && lm.length >= 3 && tl && br) {
                  const rightEye = lm[0], leftEye = lm[1], nose = lm[2];
                  const eyeMidX = (rightEye[0] + leftEye[0]) / 2;
                  const boxW = Math.max(1, br[0] - tl[0]);
                  const yawOffset = Math.abs(nose[0] - eyeMidX) / boxW;
                  if (yawOffset > 0.24) lookingAway = true;
                }
                if (lookingAway) {
                  awayStreak.current += 1;
                  if (awayStreak.current >= 2) {
                    emitOnce("looking_away", 15_000, "Warning: Repeatedly looking away from screen detected.", { reason: "head_turn" });
                  }
                } else {
                  awayStreak.current = 0;
                }
              }
            } catch { /* ignore face scan glitch */ }
          }, 2500);
        } catch { /* ignore if blazeface CDN blocked; COCO-SSD phone guard still runs */ }
      })();
    })();

    return () => {
      cancelled = true;
      if (objTimer) clearInterval(objTimer);
      if (faceTimer) clearInterval(faceTimer);
      if (fallbackTimer) clearInterval(fallbackTimer);
    };
  }, [enabled, requireCamera]); // eslint-disable-line
}
