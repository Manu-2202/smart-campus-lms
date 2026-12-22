import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, CheckCircle2, Mic, ShieldCheck } from "lucide-react";

interface Props {
  mode: "examination" | "interview";
  title: string;
  requireCamera: boolean;
  requireMic: boolean;
  busy?: boolean;
  error?: string;
  onConfirm: (stream: MediaStream | null) => void;
  onCancel?: () => void;
}

export function MediaConsentCheck({ mode, title, requireCamera, requireMic, busy, error, onConfirm, onCancel }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [testing, setTesting] = useState(false);
  const [camReady, setCamReady] = useState(!requireCamera);
  const [micReady, setMicReady] = useState(!requireMic);
  const [micLevel, setMicLevel] = useState(0);
  const [permErr, setPermErr] = useState("");
  const [agreed, setAgreed] = useState(false);
  const handedOff = useRef(false);

  useEffect(() => {
    return () => {
      if (!handedOff.current) {
        streamRef.current?.getTracks().forEach(t => t.stop());
      }
    };
  }, []);

  const testDevices = async () => {
    setPermErr("");
    setTesting(true);
    try {
      streamRef.current?.getTracks().forEach(t => t.stop());
      const s = await navigator.mediaDevices.getUserMedia({
        video: requireCamera ? { width: 640, height: 480 } : false,
        audio: requireMic ? true : false,
      });
      streamRef.current = s;
      const hasCam = !requireCamera || s.getVideoTracks().some(t => t.readyState === "live");
      const hasMic = !requireMic || s.getAudioTracks().some(t => t.readyState === "live");
      setCamReady(hasCam);
      setMicReady(hasMic);
      if (videoRef.current && requireCamera) {
        videoRef.current.srcObject = s;
      }
      if (requireMic && s.getAudioTracks().length > 0) {
        try {
          const ctx = new AudioContext();
          const src = ctx.createMediaStreamSource(s);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const iv = setInterval(() => {
            if (!streamRef.current) { clearInterval(iv); ctx.close().catch(() => {}); return; }
            analyser.getByteFrequencyData(data);
            const avg = data.reduce((a, b) => a + b, 0) / data.length;
            setMicLevel(Math.min(100, Math.round(avg * 1.8)));
          }, 120);
        } catch { /* audio meter optional */ }
      }
    } catch (e: any) {
      setCamReady(!requireCamera);
      setMicReady(!requireMic);
      setPermErr(e?.message || "Camera/Microphone permission was denied or unavailable.");
    } finally {
      setTesting(false);
    }
  };

  const ready = (!requireCamera || camReady) && (!requireMic || micReady) && agreed && !busy;

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8 dark:bg-slate-950 grid place-items-center">
      <div className="card w-full max-w-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold uppercase text-brand dark:bg-blue-950/60">
              {mode === "interview" ? "Virtual Interview" : "Online Examination"}
            </span>
            <h2 className="mt-1 text-xl font-semibold">{title}</h2>
            <p className="text-xs text-slate-500">
              {mode === "interview" ? "Camera & Microphone Setup" : "System Readiness & Proctoring Verification"}
            </p>
          </div>
          {onCancel && <button type="button" className="btn-ghost text-xs" onClick={onCancel}>Back</button>}
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm space-y-2 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
            <ShieldCheck size={16} className="text-brand" /> {mode === "interview" ? "Audio & Video Readiness" : "Session Guidelines & Transparency Notice"}
          </div>
          {mode === "interview" ? (
            <ul className="list-disc pl-5 text-xs space-y-1 text-slate-600 dark:text-slate-300">
              <li><b>Camera &amp; Microphone Check:</b> Verify your webcam and microphone work cleanly before joining the call.</li>
              <li><b>No Recording or Restrictions:</b> This platform does <b>not</b> record video, audio, or desktop screens during virtual interviews.</li>
            </ul>
          ) : (
            <>
              <ul className="list-disc pl-5 text-xs space-y-1 text-slate-600 dark:text-slate-300">
                <li><b>Webcam &amp; Microphone Monitoring:</b> Only your webcam and microphone are monitored during this examination.</li>
                <li><b>No Screen Recording:</b> This platform does <b>not</b> capture screenshots or record your desktop screen.</li>
                <li><b>Continuous Presence Checks:</b> Ensure good lighting, keep your face clearly visible, stay centered, and do not switch tabs or allow others into the frame.</li>
              </ul>
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                <div>
                  <b>Strict Mobile Phone Policy:</b> AI camera monitoring detects mobile phones. If a mobile phone is detected in your camera view, the warning <i>"MOBILE PHONE DETECTED! Your session is being terminated due to suspicious activity."</i> will be shown once and your session will terminate immediately with no re-entry.
                </div>
              </div>
            </>
          )}
        </div>

        {(requireCamera || requireMic) && (
          <div className="grid gap-4 md:grid-cols-2 items-center rounded-xl border p-3 dark:border-slate-800">
            <div>
              {requireCamera ? (
                <video ref={videoRef} autoPlay muted playsInline className="aspect-video w-full rounded-xl bg-slate-900 object-cover" />
              ) : (
                <div className="aspect-video w-full rounded-xl bg-slate-100 grid place-items-center text-xs text-slate-500 dark:bg-slate-800">Camera check not required</div>
              )}
            </div>
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-medium"><Camera size={14} /> Webcam</span>
                <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${camReady ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-800"}`}>
                  {camReady ? <><CheckCircle2 size={12} /> Ready</> : "Not verified"}
                </span>
              </div>
              {requireMic && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-medium"><Mic size={14} /> Microphone</span>
                    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${micReady ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-800"}`}>
                      {micReady ? <><CheckCircle2 size={12} /> Ready</> : "Not verified"}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div className="h-2 bg-green-500 transition-all" style={{ width: `${micLevel}%` }} />
                  </div>
                  <div className="text-[11px] text-slate-500">Speak briefly to verify your microphone level.</div>
                </div>
              )}
              <button type="button" className="btn w-full" onClick={testDevices} disabled={testing}>
                {testing ? "Requesting access…" : "Test Camera & Microphone"}
              </button>
            </div>
          </div>
        )}

        {permErr && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700 space-y-1 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <div className="font-semibold">Permission Required: {permErr}</div>
            <div>To enable access: click the camera/site permissions icon next to the URL bar in Chrome or Edge, set <b>Camera</b> and <b>Microphone</b> to <b>Allow</b>, and click <b>Test Camera &amp; Microphone</b> again.</div>
          </div>
        )}

        {error && <div className="rounded-xl bg-red-50 p-2.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</div>}

        <label className="flex items-start gap-2 text-xs cursor-pointer">
          <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} className="mt-0.5" />
          <span>
            {mode === "interview"
              ? "I confirm that my camera and microphone are ready to join the virtual interview."
              : "I confirm that I have read the guidelines, authorize webcam and microphone monitoring (no screen recording), and understand that mobile phone detection terminates the session immediately."}
          </span>
        </label>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="btn"
            disabled={!ready}
            onClick={() => {
              handedOff.current = true;
              onConfirm(streamRef.current);
            }}
          >
            {busy ? "Starting…" : mode === "interview" ? "Join Virtual Interview" : "Start Examination"}
          </button>
        </div>
      </div>
    </div>
  );
}
