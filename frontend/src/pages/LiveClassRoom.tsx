import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { io, Socket } from "socket.io-client";
import {
  AlertTriangle, CameraOff, Copy, Hand, MicOff, MonitorUp, Radio, Send,
} from "lucide-react";
import { get, send, uploadRaw } from "../lib/api";
import { isStaff, useAuth } from "../lib/auth";
import { useToast } from "../components/ui";
import {
  MeetBottomBar, MeetLobby, MeetMobileHeader, MeetSideDrawer, fmtMeetClockSec,
} from "../components/GoogleMeetPrimitives";

type PeerTile = {
  socketId: string;
  userId: string;
  name: string;
  role: string;
  stream?: MediaStream;
  streamVersion?: number;
  mic: boolean;
  cam: boolean;
  sharing?: boolean;
  hand?: boolean;
  iceState?: RTCIceConnectionState;
};

function PeerVideo({ tile, className = "" }: { tile: PeerTile; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [autoplayMuted, setAutoplayMuted] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || !tile.stream) return;
    if (el.srcObject !== tile.stream) {
      el.srcObject = tile.stream;
    }
    el.muted = false;
    setAutoplayMuted(false);
    el.play().catch(() => {
      // Android/iOS browsers block unmuted autoplay on dynamically attached streams:
      // mute to guarantee video/screen-share renders immediately, with one-tap unmute pill.
      el.muted = true;
      setAutoplayMuted(true);
      el.play().catch(() => {});
    });
  }, [tile.stream, tile.streamVersion, tile.cam, tile.sharing]);

  const showVideo = !!tile.stream && (tile.cam || !!tile.sharing);
  const kickPlay = () => {
    const el = ref.current;
    if (!el) return;
    el.play().catch(() => {
      el.muted = true;
      setAutoplayMuted(true);
      el.play().catch(() => {});
    });
  };

  return (
    <div className={`relative overflow-hidden rounded-2xl border border-white/10 bg-[#3c4043] ${className}`}>
      <video
        ref={ref}
        autoPlay
        playsInline
        onLoadedMetadata={kickPlay}
        onResize={kickPlay}
        className={`h-full w-full ${tile.sharing ? "object-contain bg-black" : "object-cover"}`}
      />
      {!showVideo && (
        <div className="absolute inset-0 grid place-items-center bg-[#3c4043] text-slate-200">
          <div className="grid h-16 w-16 place-items-center rounded-full bg-[#8ab4f8]/25 text-xl font-medium text-[#8ab4f8] ring-2 ring-[#8ab4f8]/30">
            {tile.name.slice(0, 2).toUpperCase()}
          </div>
        </div>
      )}
      {tile.sharing && (
        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-[#202124]/85 px-3 py-1 text-[11px] font-medium text-[#8ab4f8] backdrop-blur-md shadow">
          <MonitorUp size={12} /> {tile.name} is presenting
        </div>
      )}
      {(tile.iceState === "disconnected" || tile.iceState === "failed") && (
        <div className="absolute left-3 top-11 rounded-full bg-amber-500/90 px-2.5 py-0.5 text-[10px] font-semibold text-slate-950 shadow">
          Reconnecting stream…
        </div>
      )}
      {autoplayMuted && (
        <button
          type="button"
          onClick={() => {
            if (ref.current) {
              ref.current.muted = false;
              ref.current.play().catch(() => {});
            }
            setAutoplayMuted(false);
          }}
          className="absolute right-3 bottom-3 z-20 rounded-full bg-[#8ab4f8] px-3 py-1 text-[11px] font-medium text-[#202124] shadow-lg hover:bg-[#aecbfa]"
        >
          Tap to Unmute
        </button>
      )}
      {tile.hand && (
        <div className="absolute right-3 top-3 flex items-center gap-1 rounded-full bg-[#8ab4f8] px-2.5 py-0.5 text-[11px] font-semibold text-[#202124] shadow">
          <Hand size={12} /> Hand
        </div>
      )}
      <div className="absolute bottom-2.5 left-3 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-xs text-[#e8eaed] backdrop-blur-sm max-w-[85%]">
        <span className="truncate font-medium">{tile.name}</span>
        {tile.role !== "student" && (
          <span className="rounded-full bg-[#8ab4f8]/20 px-1.5 py-0.5 text-[10px] font-medium text-[#8ab4f8]">Host</span>
        )}
        {!tile.mic && <MicOff size={12} className="shrink-0 text-[#ea4335]" />}
      </div>
    </div>
  );
}

function SelfVideo({
  stream,
  camOn,
  micOn,
  handRaised,
  name,
  isHost,
  isPip,
  compact,
}: {
  stream: MediaStream | null;
  camOn: boolean;
  micOn: boolean;
  handRaised: boolean;
  name: string;
  isHost: boolean;
  isPip: boolean;
  compact?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (stream && el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) el.play().catch(() => {});
  }, [stream, camOn, isPip, compact]);

  return (
    <div
      className={
        isPip
          ? "overflow-hidden rounded-2xl border border-white/20 bg-[#3c4043] shadow-2xl aspect-video w-32 sm:w-48 md:w-56 relative"
          : compact
            ? "relative h-28 w-44 sm:w-full sm:aspect-video shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-[#3c4043]"
            : "relative h-full min-h-[210px] w-full overflow-hidden rounded-2xl border border-white/10 bg-[#3c4043] aspect-video"
      }
    >
      <video ref={ref} autoPlay muted playsInline className="h-full w-full -scale-x-100 object-cover" />
      {(!camOn || !stream) && (
        <div className="absolute inset-0 grid place-items-center bg-[#3c4043] text-slate-200">
          <div className={`grid place-items-center rounded-full bg-[#8ab4f8]/25 font-medium text-[#8ab4f8] ring-2 ring-[#8ab4f8]/30 ${isPip ? "h-10 w-10 text-sm" : "h-16 w-16 text-xl"}`}>
            {(name || "ME").slice(0, 2).toUpperCase()}
          </div>
        </div>
      )}
      {handRaised && (
        <div className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-[#8ab4f8] px-2 py-0.5 text-[10px] font-semibold text-[#202124]">
          <Hand size={11} /> {!isPip && "Hand"}
        </div>
      )}
      <div className="absolute bottom-2 left-2.5 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] text-[#e8eaed] backdrop-blur-sm max-w-[88%]">
        <span className="truncate font-medium">{isPip ? "You" : `${name} (You)`}</span>
        {!isPip && isHost && <span className="rounded-full bg-[#8ab4f8]/20 px-1.5 py-0.5 text-[10px] text-[#8ab4f8]">Host</span>}
        {!micOn && <MicOff size={11} className="shrink-0 text-[#ea4335]" />}
      </div>
    </div>
  );
}

export default function LiveClassRoom() {
  const { classId } = useParams();
  const nav = useNavigate();
  const loc = useLocation();
  const { me, loading } = useAuth();
  const toast = useToast();
  const staff = isStaff(me?.role);

  const [cls, setCls] = useState<any>(null);
  const [err, setErr] = useState("");
  const [joined, setJoined] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [sideTab, setSideTab] = useState<"chat" | "participants" | "details">("chat");
  const [lobbyStream, setLobbyStream] = useState<MediaStream | null>(null);
  const lobbyStreamRef = useRef<MediaStream | null>(null);
  const [unreadChat, setUnreadChat] = useState(0);
  const sideOpenRef = useRef(sideOpen);
  const sideTabRef = useRef(sideTab);
  useEffect(() => { sideOpenRef.current = sideOpen; if (sideOpen && sideTab === "chat") setUnreadChat(0); }, [sideOpen, sideTab]);
  useEffect(() => { sideTabRef.current = sideTab; if (sideOpen && sideTab === "chat") setUnreadChat(0); }, [sideTab, sideOpen]);
  const [chatText, setChatText] = useState("");
  const [messages, setMessages] = useState<any[]>([]);
  const [peers, setPeers] = useState<Record<string, PeerTile>>({});
  const [elapsedSec, setElapsedSec] = useState(0);
  const [recordingActive, setRecordingActive] = useState(false);
  const [savingRec, setSavingRec] = useState(false);
  const [autoSavedAtEnd, setAutoSavedAtEnd] = useState(false);
  const [overtimeStage, setOvertimeStage] = useState<0 | 1 | 2>(0);
  const [overtimeCountdownSec, setOvertimeCountdownSec] = useState(0);
  const overtimeStageRef = useRef<0 | 1 | 2 | 3>(0);
  const joinedAtRef = useRef<number>(0);
  const savingRecRef = useRef(false);
  const clsRef = useRef<any>(null);
  const staffRef = useRef(staff);
  useEffect(() => { clsRef.current = cls; }, [cls]);
  useEffect(() => { staffRef.current = staff; }, [staff]);

  const rootRef = useRef<HTMLDivElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const screenPreviewRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const pcsRef = useRef<Record<string, RTCPeerConnection>>({});
  const remoteStreamsRef = useRef<Record<string, MediaStream>>({});
  const iceQueueRef = useRef<Record<string, RTCIceCandidateInit[]>>({});
  const renegotiatePendingRef = useRef<Record<string, boolean>>({});
  const joiningRef = useRef(false);

  // Auto-recording compositor refs (staff/instructor lecture capture)
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const recDrawIntervalRef = useRef<number | null>(null);
  const recAudioCtxRef = useRef<AudioContext | null>(null);
  const recCamVideoElRef = useRef<HTMLVideoElement | null>(null);
  const recScreenVideoElRef = useRef<HTMLVideoElement | null>(null);
  const recStartTsRef = useRef<number>(0);
  const recSessionKeyRef = useRef<string>("");
  const recFirstFlushRef = useRef<number | null>(null);
  const micOnRef = useRef(true);
  const camOnRef = useRef(true);
  const sharingRef = useRef(false);

  useEffect(() => { micOnRef.current = micOn; }, [micOn]);
  useEffect(() => { camOnRef.current = camOn; }, [camOn]);
  useEffect(() => { sharingRef.current = sharing; }, [sharing]);

  const acquirePreviewMedia = async () => {
    try {
      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 854, max: 960 }, height: { ideal: 480, max: 540 }, frameRate: { ideal: 24, max: 30 }, facingMode: "user" },
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: true });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false,
          }).catch(() => null);
        }
      }
      lobbyStreamRef.current?.getTracks().forEach(t => t.stop());
      lobbyStreamRef.current = stream;
      setLobbyStream(stream);
      const hasCam = !!stream?.getVideoTracks().length;
      const hasMic = !!stream?.getAudioTracks().length;
      setCamOn(hasCam);
      setMicOn(hasMic);
      camOnRef.current = hasCam;
      micOnRef.current = hasMic;
    } catch { /* ignore */ }
  };

  useEffect(() => {
    if (!me) return;
    get(`/online-classes/${classId}`)
      .then(setCls)
      .catch((e: any) => setErr(e?.message || "Failed to load online class"));
  }, [classId, me]);

  useEffect(() => {
    if (!me || joined) return;
    void acquirePreviewMedia();
    return () => {
      if (!joined && lobbyStreamRef.current) {
        lobbyStreamRef.current.getTracks().forEach(t => t.stop());
        lobbyStreamRef.current = null;
      }
    };
  }, [me]); // eslint-disable-line

  useEffect(() => {
    if (!joined) {
      overtimeStageRef.current = 0;
      setOvertimeStage(0);
      setOvertimeCountdownSec(0);
      return;
    }
    if (!joinedAtRef.current) joinedAtRef.current = Date.now();
    const endTs = cls?.endTime
      ? new Date(cls.endTime).getTime()
      : cls?.scheduledAt
        ? new Date(cls.scheduledAt).getTime() + (cls.durationMin || 60) * 60_000
        : 0;

    const tick = () => {
      setElapsedSec(s => s + 1);
      if (!endTs || Number.isNaN(endTs)) return;
      const now = Date.now();
      const warn2At = joinedAtRef.current >= endTs + 10 * 60_000
        ? joinedAtRef.current + 10 * 60_000
        : endTs + 10 * 60_000;
      const cutAt = warn2At + 60_000;

      if (now >= cutAt && overtimeStageRef.current < 3 && !savingRecRef.current) {
        overtimeStageRef.current = 3;
        toast.error("Call ended automatically", "Overtime limit reached after 2nd warning.");
        void handleLeaveOrEnd(staffRef.current);
      } else if (now >= warn2At) {
        if (overtimeStageRef.current < 2) {
          overtimeStageRef.current = 2;
          setOvertimeStage(2);
          toast.error("2nd Warning (Final Notice)", "10 minutes past scheduled end time. Call will cut in 60 seconds.");
        }
        setOvertimeCountdownSec(Math.max(0, Math.ceil((cutAt - now) / 1000)));
      } else if (now >= endTs) {
        if (overtimeStageRef.current < 1) {
          overtimeStageRef.current = 1;
          setOvertimeStage(1);
          toast.warning("1st Warning: Class time completed", "Scheduled end time reached — saving auto-recording to Publish Class. 2nd warning in 10 minutes.");
          if (staffRef.current) void uploadCheckpoint(true);
        }
        setOvertimeCountdownSec(Math.max(0, Math.ceil((warn2At - now) / 1000)));
      }
    };

    const iv = window.setInterval(tick, 1000);
    return () => window.clearInterval(iv);
  }, [joined, cls?.endTime, cls?.scheduledAt, cls?.durationMin, staff]);

  const uploadCheckpoint = async (markEndSaved = false): Promise<boolean> => {
    if (savingRecRef.current || !recChunksRef.current.length || !recSessionKeyRef.current) return false;
    const blob = new Blob(recChunksRef.current, { type: "video/webm" });
    if (!blob.size) return false;
    savingRecRef.current = true;
    const durationSec = Math.max(1, Math.round((Date.now() - recStartTsRef.current) / 1000));
    const safeTitle = String(clsRef.current?.title || "class-recording").replace(/[^\w.\- ]/g, "_").trim() || "class-recording";
    try {
      const file = new File([blob], `${safeTitle}.webm`, { type: "video/webm" });
      await uploadRaw(
        `/online-classes/${classId}/recording?durationSec=${durationSec}&filename=${encodeURIComponent(`${safeTitle}.webm`)}&sessionKey=${encodeURIComponent(recSessionKeyRef.current)}`,
        file
      );
      if (markEndSaved) setAutoSavedAtEnd(true);
      return true;
    } catch {
      return false;
    } finally {
      savingRecRef.current = false;
    }
  };

  const stopRecorderAndUpload = async (markCompleted = false, restartAfter = false): Promise<boolean> => {
    if (recFirstFlushRef.current) { window.clearTimeout(recFirstFlushRef.current); recFirstFlushRef.current = null; }
    if (recTimerRef.current) { window.clearInterval(recTimerRef.current); recTimerRef.current = null; }
    if (recDrawIntervalRef.current) { window.clearInterval(recDrawIntervalRef.current); recDrawIntervalRef.current = null; }

    const rec = recorderRef.current;
    if (!rec) return false;
    for (let i = 0; i < 40 && savingRecRef.current; i++) {
      await new Promise(r => setTimeout(r, 150));
    }
    if (savingRecRef.current) return false;
    savingRecRef.current = true;
    recorderRef.current = null;
    setRecordingActive(false);

    const blob = await new Promise<Blob>(async resolve => {
      if (rec.state === "inactive") {
        resolve(new Blob(recChunksRef.current, { type: "video/webm" }));
        return;
      }
      rec.onstop = () => {
        resolve(new Blob(recChunksRef.current, { type: "video/webm" }));
      };
      try {
        try { rec.requestData(); } catch { /* ignore */ }
        if (recChunksRef.current.length === 0) {
          await new Promise(r => setTimeout(r, 250));
        }
        if (String(rec.state) !== "inactive") rec.stop();
        else resolve(new Blob(recChunksRef.current, { type: "video/webm" }));
      } catch {
        resolve(new Blob(recChunksRef.current, { type: "video/webm" }));
      }
    });

    try { await recAudioCtxRef.current?.close(); } catch { /* ignore */ }
    recAudioCtxRef.current = null;
    recCamVideoElRef.current = null;
    recScreenVideoElRef.current = null;
    recCanvasRef.current = null;

    if (!blob || blob.size === 0) {
      savingRecRef.current = false;
      recChunksRef.current = [];
      if (!restartAfter) {
        toast.warning("No recording data captured", "Try keeping the class live for a few seconds before ending.");
      }
      if (restartAfter && clsRef.current) startAutoRecording(clsRef.current);
      return false;
    }

    const durationSec = Math.max(1, Math.round((Date.now() - recStartTsRef.current) / 1000));
    const safeTitle = String(clsRef.current?.title || "class-recording").replace(/[^\w.\- ]/g, "_").trim() || "class-recording";
    const skParam = recSessionKeyRef.current ? `&sessionKey=${encodeURIComponent(recSessionKeyRef.current)}` : "";
    setSavingRec(true);
    try {
      const file = new File([blob], `${safeTitle}.webm`, { type: "video/webm" });
      await uploadRaw(
        `/online-classes/${classId}/recording?durationSec=${durationSec}&filename=${encodeURIComponent(`${safeTitle}.webm`)}${skParam}`,
        file
      );
      if (markCompleted) {
        await send(`/online-classes/${classId}`, { status: "completed" }, "PATCH").catch(() => {});
      }
      if (restartAfter) setAutoSavedAtEnd(true);
      toast.success("Class recording saved", "Recording is ready in Publish Class.");
      return true;
    } catch (e: any) {
      toast.error("Recording upload failed", e?.message || "Could not save class recording");
      return false;
    } finally {
      savingRecRef.current = false;
      setSavingRec(false);
      recChunksRef.current = [];
      if (restartAfter && clsRef.current && overtimeStageRef.current < 3) {
        startAutoRecording(clsRef.current);
      }
    }
  };

  const stopMediaAndSocket = () => {
    Object.values(pcsRef.current).forEach(pc => { try { pc.close(); } catch { /* ignore */ } });
    pcsRef.current = {};
    remoteStreamsRef.current = {};
    try { socketRef.current?.emit("class:leave", classId); } catch { /* ignore */ }
    try { socketRef.current?.disconnect(); } catch { /* ignore */ }
    socketRef.current = null;
    localStreamRef.current?.getTracks().forEach(t => t.stop());
    localStreamRef.current = null;
    screenStreamRef.current?.getTracks().forEach(t => t.stop());
    screenStreamRef.current = null;
  };

  useEffect(() => () => {
    if (staffRef.current && recorderRef.current && recChunksRef.current.length > 0 && !savingRecRef.current) {
      void stopRecorderAndUpload(false);
    } else if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try { recorderRef.current.stop(); } catch { /* ignore */ }
    }
    if (recDrawIntervalRef.current) window.clearInterval(recDrawIntervalRef.current);
    try { recAudioCtxRef.current?.close(); } catch { /* ignore */ }
    stopMediaAndSocket();
  }, []); // eslint-disable-line

  useEffect(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
      localVideoRef.current.play().catch(() => {});
    }
  }, [joined, camOn]);

  useEffect(() => {
    if (screenPreviewRef.current && screenStreamRef.current) {
      screenPreviewRef.current.srcObject = screenStreamRef.current;
      screenPreviewRef.current.play().catch(() => {});
    }
  }, [sharing]);

  const startAutoRecording = (classMeta: any) => {
    if (recorderRef.current || typeof MediaRecorder === "undefined") return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 854;
      canvas.height = 480;
      recCanvasRef.current = canvas;
      const ctx = canvas.getContext("2d");

      const camEl = document.createElement("video");
      camEl.muted = true;
      camEl.playsInline = true;
      if (localStreamRef.current) {
        camEl.srcObject = localStreamRef.current;
        camEl.play().catch(() => {});
      }
      recCamVideoElRef.current = camEl;

      const screenEl = document.createElement("video");
      screenEl.muted = true;
      screenEl.playsInline = true;
      recScreenVideoElRef.current = screenEl;

      const drawFrame = () => {
        if (!ctx) return;
        ctx.fillStyle = "#0F172A";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const sEl = recScreenVideoElRef.current;
        const cEl = recCamVideoElRef.current;

        if (sharingRef.current && sEl && sEl.readyState >= 2 && sEl.videoWidth > 0) {
          ctx.drawImage(sEl, 0, 0, canvas.width, canvas.height);
          if (camOnRef.current && cEl && cEl.readyState >= 2 && cEl.videoWidth > 0) {
            ctx.drawImage(cEl, canvas.width - 196, canvas.height - 122, 180, 108);
            ctx.strokeStyle = "#4F46E5";
            ctx.lineWidth = 2.5;
            ctx.strokeRect(canvas.width - 196, canvas.height - 122, 180, 108);
          }
        } else if (camOnRef.current && cEl && cEl.readyState >= 2 && cEl.videoWidth > 0) {
          ctx.drawImage(cEl, 0, 0, canvas.width, canvas.height);
        } else {
          ctx.fillStyle = "#1E293B";
          ctx.beginPath();
          ctx.arc(canvas.width / 2, canvas.height / 2 - 22, 46, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 30px Inter, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText((me?.name || "IN").slice(0, 2).toUpperCase(), canvas.width / 2, canvas.height / 2 - 11);
          ctx.font = "600 20px Inter, sans-serif";
          ctx.fillText(classMeta?.title || "Online Class", canvas.width / 2, canvas.height / 2 + 54);
          ctx.fillStyle = "#94A3B8";
          ctx.font = "400 14px Inter, sans-serif";
          ctx.fillText(classMeta?.instructorName || me?.name || "", canvas.width / 2, canvas.height / 2 + 80);
        }

        // Recording watermark timestamp
        ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
        ctx.fillRect(16, 14, 190, 26);
        ctx.fillStyle = "#F8FAFC";
        ctx.textAlign = "left";
        ctx.font = "600 12px Inter, sans-serif";
        ctx.fillText(`REC · ${new Date().toLocaleTimeString()}`, 24, 31);
      };

      drawFrame();
      recDrawIntervalRef.current = window.setInterval(drawFrame, 100);

      const outStream = canvas.captureStream(10);
      const rawMicTrack = localStreamRef.current?.getAudioTracks()?.find(t => t.readyState === "live");
      if (rawMicTrack) {
        try {
          outStream.addTrack(rawMicTrack.clone());
        } catch { /* proceed video-only if clone blocked */ }
      }

      const pickMime = (withAudio: boolean) =>
        (withAudio
          ? ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"]
          : ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"]
        ).find(m => MediaRecorder.isTypeSupported(m)) || "";

      const mime = pickMime(outStream.getAudioTracks().length > 0);
      recChunksRef.current = [];
      let mr: MediaRecorder;
      try {
        mr = new MediaRecorder(outStream, {
          ...(mime ? { mimeType: mime } : {}),
          videoBitsPerSecond: 350_000,
          ...(outStream.getAudioTracks().length > 0 ? { audioBitsPerSecond: 64_000 } : {}),
        });
      } catch {
        mr = mime ? new MediaRecorder(outStream, { mimeType: mime }) : new MediaRecorder(outStream);
      }
      mr.ondataavailable = ev => {
        if (ev.data && ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      mr.start(1000);
      recorderRef.current = mr;
      recStartTsRef.current = Date.now();
      recSessionKeyRef.current = typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setRecordingActive(true);

      // Persist early at 8s and every 20s in-place so recordings are never lost if a tab closes unexpectedly
      recFirstFlushRef.current = window.setTimeout(() => { void uploadCheckpoint(false); }, 8000);
      recTimerRef.current = window.setInterval(() => { void uploadCheckpoint(false); }, 20000);

      // Safety fallback: if muxing audio caused 0 chunks after 3.5s, switch to guaranteed video-only WebM
      if (outStream.getAudioTracks().length > 0) {
        window.setTimeout(() => {
          if (recorderRef.current === mr && recChunksRef.current.length === 0 && mr.state === "recording") {
            try { mr.stop(); } catch { /* ignore */ }
            const videoOnly = canvas.captureStream(10);
            const vMime = pickMime(false);
            try {
              const mr2 = new MediaRecorder(videoOnly, {
                ...(vMime ? { mimeType: vMime } : {}),
                videoBitsPerSecond: 350_000,
              });
              mr2.ondataavailable = ev => {
                if (ev.data && ev.data.size > 0) recChunksRef.current.push(ev.data);
              };
              mr2.start(1000);
              recorderRef.current = mr2;
            } catch { /* ignore */ }
          }
        }, 3500);
      }
    } catch {
      toast.warning("Auto-recording unavailable", "Browser denied MediaRecorder capture.");
    }
  };

  const upsertPeer = (socketId: string, patch: Partial<PeerTile> & { userId?: string }) => {
    if (patch.userId && me?._id && String(patch.userId) === String(me._id)) return;
    setPeers(prev => {
      const next: Record<string, PeerTile> = {};
      for (const [sid, tile] of Object.entries(prev)) {
        // Drop older duplicate socket tiles belonging to the same user
        if (sid !== socketId && patch.userId && String(tile.userId) === String(patch.userId)) continue;
        if (me?._id && String(tile.userId) === String(me._id)) continue;
        next[sid] = tile;
      }
      const existing = next[socketId];
      next[socketId] = {
        socketId,
        userId: patch.userId ?? existing?.userId ?? "",
        name: patch.name ?? existing?.name ?? "Participant",
        role: patch.role ?? existing?.role ?? "student",
        stream: patch.stream ?? existing?.stream,
        streamVersion: patch.streamVersion ?? existing?.streamVersion,
        mic: patch.mic ?? existing?.mic ?? true,
        cam: patch.cam ?? existing?.cam ?? true,
        sharing: patch.sharing ?? existing?.sharing ?? false,
        hand: patch.hand ?? existing?.hand ?? false,
        iceState: patch.iceState ?? existing?.iceState,
      };
      return next;
    });
  };

  const joinClass = async () => {
    if (joiningRef.current || joined) return;
    joiningRef.current = true;
    setErr("");
    try {
      // Tear down any previous stale socket/peer connections before opening a fresh room session
      Object.values(pcsRef.current).forEach(pc => { try { pc.close(); } catch { /* ignore */ } });
      pcsRef.current = {};
      remoteStreamsRef.current = {};
      iceQueueRef.current = {};
      renegotiatePendingRef.current = {};
      try { socketRef.current?.disconnect(); } catch { /* ignore */ }
      socketRef.current = null;
      setPeers({});

      let stream: MediaStream | null = lobbyStreamRef.current;
      lobbyStreamRef.current = null;
      setLobbyStream(null);
      if (!stream) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 854, max: 960 }, height: { ideal: 480, max: 540 }, frameRate: { ideal: 24, max: 30 }, facingMode: "user" },
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
        } catch {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: true });
          } catch {
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false,
              });
            } catch {
              stream = null;
            }
          }
        }
      }

      stream?.getVideoTracks().forEach(t => { t.enabled = camOnRef.current; });
      stream?.getAudioTracks().forEach(t => { t.enabled = micOnRef.current; });
      localStreamRef.current = stream;
      const curCam = !!stream?.getVideoTracks().some(t => t.enabled);
      const curMic = !!stream?.getAudioTracks().some(t => t.enabled);
      setCamOn(curCam);
      setMicOn(curMic);
      micOnRef.current = curMic;
      camOnRef.current = curCam;

      const socket = io({ withCredentials: true, transports: ["websocket", "polling"] });
      socketRef.current = socket;

      const flushIce = async (peerSocketId: string, pc: RTCPeerConnection) => {
        const queued = iceQueueRef.current[peerSocketId];
        if (!queued?.length) return;
        delete iceQueueRef.current[peerSocketId];
        for (const cand of queued) {
          try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch { /* ignore */ }
        }
      };

      const bindLocalTracks = async (pc: RTCPeerConnection) => {
        const isScreen = sharingRef.current && !!screenStreamRef.current?.getVideoTracks()?.[0];
        const activeVideo = isScreen
          ? screenStreamRef.current!.getVideoTracks()[0]
          : localStreamRef.current?.getVideoTracks()?.[0] ?? null;
        const activeVideoStream = isScreen ? screenStreamRef.current : localStreamRef.current;
        if (activeVideo && isScreen) {
          try { (activeVideo as any).contentHint = "detail"; } catch { /* ignore */ }
        }
        const videoTransceivers = pc.getTransceivers().filter(
          t => t.receiver.track?.kind === "video" || t.sender.track?.kind === "video"
        );
        const videoT = videoTransceivers.find(t => t.mid !== null) ?? videoTransceivers[0];
        if (videoT) {
          try { videoT.direction = "sendrecv"; } catch { /* ignore */ }
          await videoT.sender.replaceTrack(activeVideo).catch(() => {});
        } else if (activeVideo && activeVideoStream) {
          pc.addTrack(activeVideo, activeVideoStream);
        } else {
          pc.addTransceiver("video", { direction: "sendrecv" });
        }

        const audioTrack = localStreamRef.current?.getAudioTracks()?.[0] ?? null;
        const audioTransceivers = pc.getTransceivers().filter(
          t => t.receiver.track?.kind === "audio" || t.sender.track?.kind === "audio"
        );
        const audioT = audioTransceivers.find(t => t.mid !== null) ?? audioTransceivers[0];
        if (audioT) {
          try { audioT.direction = "sendrecv"; } catch { /* ignore */ }
          await audioT.sender.replaceTrack(audioTrack).catch(() => {});
        } else if (audioTrack && localStreamRef.current) {
          pc.addTrack(audioTrack, localStreamRef.current);
        } else {
          pc.addTransceiver("audio", { direction: "sendrecv" });
        }
      };

      const createPc = (peerSocketId: string, meta?: { userId?: string; name?: string; role?: string }) => {
        if (meta?.userId && me?._id && String(meta.userId) === String(me._id)) return null;
        if (pcsRef.current[peerSocketId]) return pcsRef.current[peerSocketId];
        const pc = new RTCPeerConnection({
          iceServers: [
            { urls: "stun:stun.l.google.com:19302" },
            { urls: "stun:stun1.l.google.com:19302" },
            { urls: "stun:stun2.l.google.com:19302" },
            { urls: "stun:stun3.l.google.com:19302" },
          ],
          bundlePolicy: "max-bundle",
          iceCandidatePoolSize: 2,
        });
        pcsRef.current[peerSocketId] = pc;
        pc.ontrack = ev => {
          const prevStream = remoteStreamsRef.current[peerSocketId];
          const keptTracks = prevStream
            ? prevStream.getTracks().filter(t => t.kind !== ev.track.kind)
            : [];
          const nextStream = new MediaStream([...keptTracks, ev.track]);
          remoteStreamsRef.current[peerSocketId] = nextStream;
          upsertPeer(peerSocketId, {
            userId: meta?.userId,
            name: meta?.name,
            role: meta?.role,
            stream: nextStream,
            streamVersion: Date.now(),
          });
          ev.track.onunmute = () => {
            const cur = remoteStreamsRef.current[peerSocketId];
            const refreshed = new MediaStream(cur ? cur.getTracks() : [ev.track]);
            remoteStreamsRef.current[peerSocketId] = refreshed;
            upsertPeer(peerSocketId, {
              stream: refreshed,
              streamVersion: Date.now(),
            });
          };
        };
        pc.onicecandidate = ev => {
          if (ev.candidate) socket.emit("class:ice", { to: peerSocketId, candidate: ev.candidate });
        };
        pc.oniceconnectionstatechange = () => {
          upsertPeer(peerSocketId, { iceState: pc.iceConnectionState });
          if (pc.iceConnectionState === "failed") {
            void (async () => {
              try {
                if (pc.signalingState !== "stable") return;
                const offer = await pc.createOffer({ iceRestart: true });
                await pc.setLocalDescription(offer);
                socket.emit("class:offer", { to: peerSocketId, sdp: offer, classId });
              } catch { /* ignore */ }
            })();
          }
        };
        pc.onsignalingstatechange = () => {
          if (pc.signalingState === "stable" && renegotiatePendingRef.current[peerSocketId]) {
            renegotiatePendingRef.current[peerSocketId] = false;
            void (async () => {
              try {
                await bindLocalTracks(pc);
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                socket.emit("class:offer", { to: peerSocketId, sdp: offer, classId });
              } catch { /* ignore */ }
            })();
          }
        };
        return pc;
      };

      socket.on("connect", () => {
        socket.emit("class:join", classId, async (res: any) => {
          if (!res?.ok) {
            setErr("Unable to join this classroom.");
            joiningRef.current = false;
            return;
          }
          setJoined(true);
          joinedAtRef.current = Date.now();
          socket.emit("class:media-state", { classId, mic: curMic, cam: curCam, sharing: sharingRef.current });
          if (staff) {
            send(`/online-classes/${classId}`, { status: "live" }, "PATCH").catch(() => {});
            startAutoRecording(cls);
          }
          for (const p of (res.peers ?? []) as any[]) {
            if (me?._id && String(p.userId) === String(me._id)) continue;
            upsertPeer(p.socketId, { userId: p.userId, name: p.name, role: p.role, mic: p.mic ?? true, cam: p.cam ?? true, sharing: !!p.sharing, hand: !!p.hand });
            const pc = createPc(p.socketId, p);
            if (!pc) continue;
            await bindLocalTracks(pc);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socket.emit("class:offer", { to: p.socketId, sdp: offer, classId });
          }
        });
      });

      socket.on("class:peer-joined", (p: any) => {
        upsertPeer(p.socketId, { userId: p.userId, name: p.name, role: p.role, mic: p.mic ?? true, cam: p.cam ?? true, sharing: !!p.sharing, hand: !!p.hand });
        socketRef.current?.emit("class:media-state", { classId, mic: micOnRef.current, cam: camOnRef.current, sharing: sharingRef.current });
      });

      socket.on("class:offer", async (msg: any) => {
        try {
          const pc = createPc(msg.from, msg);
          if (!pc) return;
          if (pc.signalingState === "have-local-offer") {
            await pc.setLocalDescription({ type: "rollback" });
          }
          await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          await bindLocalTracks(pc);
          await flushIce(msg.from, pc);
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          socket.emit("class:answer", { to: msg.from, sdp: ans });
        } catch { /* ignore */ }
      });

      socket.on("class:answer", async (msg: any) => {
        try {
          const pc = pcsRef.current[msg.from];
          if (pc && pc.signalingState !== "stable") {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
            await flushIce(msg.from, pc);
          }
        } catch { /* ignore */ }
      });

      socket.on("class:ice", async (msg: any) => {
        try {
          if (!msg.candidate) return;
          const pc = pcsRef.current[msg.from];
          if (!pc || !pc.remoteDescription) {
            (iceQueueRef.current[msg.from] ??= []).push(msg.candidate);
            return;
          }
          await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
        } catch { /* ignore */ }
      });

      socket.on("class:media-state", (d: any) => {
        setPeers(prev => prev[d.socketId] ? ({ ...prev, [d.socketId]: { ...prev[d.socketId], mic: !!d.mic, cam: !!d.cam, sharing: !!d.sharing } }) : prev);
      });

      socket.on("class:hand", (d: any) => {
        setPeers(prev => prev[d.socketId] ? ({ ...prev, [d.socketId]: { ...prev[d.socketId], hand: !!d.raised } }) : prev);
      });

      socket.on("class:ended", (d: any) => {
        toast.info("Class ended", `${d?.by || "Instructor"} ended the live class.`);
        stopMediaAndSocket();
        nav("/online-classes");
      });

      socket.on("class:peer-left", ({ socketId }: { socketId: string }) => {
        try { pcsRef.current[socketId]?.close(); } catch { /* ignore */ }
        delete pcsRef.current[socketId];
        delete remoteStreamsRef.current[socketId];
        delete iceQueueRef.current[socketId];
        delete renegotiatePendingRef.current[socketId];
        setPeers(prev => {
          const next = { ...prev };
          delete next[socketId];
          return next;
        });
      });

      socket.on("class:chat", (m: any) => {
        if (!sideOpenRef.current || sideTabRef.current !== "chat") {
          setUnreadChat(c => c + 1);
        }
        setMessages(prev => (prev.some(x => x.id === m.id) ? prev : [...prev, m]));
      });
    } catch (e: any) {
      joiningRef.current = false;
      setErr(e?.message || "Could not connect to live classroom.");
    }
  };

  const toggleMic = () => {
    const next = !micOn;
    (joined ? localStreamRef.current : lobbyStreamRef.current)?.getAudioTracks().forEach(t => { t.enabled = next; });
    micOnRef.current = next;
    setMicOn(next);
    if (joined) {
      socketRef.current?.emit("class:media-state", { classId, mic: next, cam: camOnRef.current, sharing: sharingRef.current });
    }
  };

  const toggleCam = () => {
    const next = !camOn;
    (joined ? localStreamRef.current : lobbyStreamRef.current)?.getVideoTracks().forEach(t => { t.enabled = next; });
    camOnRef.current = next;
    setCamOn(next);
    if (joined) {
      socketRef.current?.emit("class:media-state", { classId, mic: micOnRef.current, cam: next, sharing: sharingRef.current });
    }
  };

  const toggleHand = () => {
    const next = !handRaised;
    setHandRaised(next);
    socketRef.current?.emit("class:hand", { classId, raised: next });
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await rootRef.current?.requestFullscreen?.();
        setFullscreen(true);
      } else {
        await document.exitFullscreen?.();
        setFullscreen(false);
      }
    } catch { /* ignore */ }
  };

  const swapVideoTrackOnPeers = async (newTrack: MediaStreamTrack | null, ownerStream: MediaStream | null, renegotiate = true) => {
    if (newTrack && sharingRef.current) {
      try { (newTrack as any).contentHint = "detail"; } catch { /* ignore */ }
    }
    for (const [peerSid, pc] of Object.entries(pcsRef.current)) {
      const videoTransceivers = pc.getTransceivers().filter(
        t => t.receiver.track?.kind === "video" || t.sender.track?.kind === "video"
      );
      const videoTransceiver = videoTransceivers.find(t => t.mid !== null) ?? videoTransceivers[0];
      const sender = videoTransceiver?.sender ?? pc.getSenders().find(s => s.track?.kind === "video");
      if (sender) {
        if (videoTransceiver && newTrack && videoTransceiver.direction !== "sendrecv") {
          try { videoTransceiver.direction = "sendrecv"; } catch { /* ignore */ }
        }
        await sender.replaceTrack(newTrack).catch(() => {});
      } else if (newTrack && ownerStream) {
        pc.addTrack(newTrack, ownerStream);
      }
      if (renegotiate) {
        if (pc.signalingState === "stable") {
          try {
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socketRef.current?.emit("class:offer", { to: peerSid, sdp: offer, classId });
          } catch {
            renegotiatePendingRef.current[peerSid] = true;
          }
        } else {
          renegotiatePendingRef.current[peerSid] = true;
        }
      }
    }
  };

  const toggleScreenShare = async () => {
    if (sharing) {
      screenStreamRef.current?.getTracks().forEach(t => t.stop());
      screenStreamRef.current = null;
      if (recScreenVideoElRef.current) recScreenVideoElRef.current.srcObject = null;
      const camTrack = localStreamRef.current?.getVideoTracks()?.[0] ?? null;
      sharingRef.current = false;
      setSharing(false);
      await swapVideoTrackOnPeers(camTrack, localStreamRef.current, true);
      socketRef.current?.emit("class:media-state", { classId, mic: micOnRef.current, cam: camOnRef.current, sharing: false });
      return;
    }
    try {
      const ds = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 }, frameRate: { ideal: 15, max: 20 } },
      });
      screenStreamRef.current = ds;
      if (recScreenVideoElRef.current) {
        recScreenVideoElRef.current.srcObject = ds;
        recScreenVideoElRef.current.play().catch(() => {});
      }
      const screenTrack = ds.getVideoTracks()[0];
      sharingRef.current = true;
      setSharing(true);
      await swapVideoTrackOnPeers(screenTrack, ds, true);
      screenTrack.onended = () => {
        sharingRef.current = false;
        setSharing(false);
        if (recScreenVideoElRef.current) recScreenVideoElRef.current.srcObject = null;
        const camTrack = localStreamRef.current?.getVideoTracks()?.[0] ?? null;
        void swapVideoTrackOnPeers(camTrack, localStreamRef.current, true);
        socketRef.current?.emit("class:media-state", { classId, mic: micOnRef.current, cam: camOnRef.current, sharing: false });
      };
      socketRef.current?.emit("class:media-state", { classId, mic: micOnRef.current, cam: camOnRef.current, sharing: true });
    } catch { /* cancelled */ }
  };

  const handleLeaveOrEnd = async (endForAll = false) => {
    if (savingRecRef.current) return;
    if (staffRef.current) await stopRecorderAndUpload(endForAll);
    if (endForAll && staffRef.current) {
      socketRef.current?.emit("class:end", classId);
      await send(`/online-classes/${classId}`, { status: "completed" }, "PATCH").catch(() => {});
    }
    stopMediaAndSocket();
    nav(staffRef.current ? "/online-classes?tab=publish" : "/online-classes");
  };

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim() || !socketRef.current) return;
    socketRef.current.emit("class:chat", { classId, text: chatText.trim() });
    setChatText("");
  };

  const shareUrl = `${window.location.origin}/class/${classId}`;

  if (loading) {
    return <div className="grid min-h-screen place-items-center bg-[#202124] text-sm text-[#e8eaed]">Checking session…</div>;
  }
  if (!me) {
    return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />;
  }

  if (err && !joined) {
    return (
      <div className="grid min-h-screen place-items-center bg-[#202124] p-4 text-white">
        <div className="w-full max-w-md rounded-2xl bg-[#292a2d] border border-white/10 p-6 space-y-4 text-center shadow-2xl">
          <p className="text-sm font-medium text-red-400">{err}</p>
          <button
            type="button"
            className="w-full rounded-full bg-[#8ab4f8] py-2.5 text-sm font-medium text-[#202124] hover:bg-[#aecbfa]"
            onClick={() => nav("/online-classes")}
          >
            Back to Online Classes
          </button>
        </div>
      </div>
    );
  }

  if (!cls) {
    return <div className="grid min-h-screen place-items-center bg-[#202124] text-sm text-[#e8eaed]">Loading classroom…</div>;
  }

  if (!joined) {
    return (
      <MeetLobby
        badge="Live Classroom"
        title={cls.title}
        stream={lobbyStream}
        micOn={micOn}
        camOn={camOn}
        onToggleMic={toggleMic}
        onToggleCam={toggleCam}
        onRetryMedia={() => void acquirePreviewMedia()}
        mediaError={err}
        primaryLabel={staff ? "Launch class now" : "Join now"}
        onJoin={joinClass}
        onBack={() => {
          lobbyStreamRef.current?.getTracks().forEach(t => t.stop());
          lobbyStreamRef.current = null;
          nav("/online-classes");
        }}
        onCopyLink={() => {
          navigator.clipboard.writeText(shareUrl);
          toast.success("Classroom link copied", shareUrl);
        }}
        userLabel={me?.name}
        metaRows={[
          { label: "Tutor / College", value: cls.collegeId?.name ?? "-" },
          ...(cls.subject ? [{ label: "Subject", value: cls.subject }] : []),
          { label: "Instructor", value: cls.instructorName || cls.instructor?.name || "-" },
          { label: "Scheduled", value: `${new Date(cls.scheduledAt).toLocaleString()} (${cls.durationMin || 60} min)` },
        ]}
        notice={staff ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            <Radio size={15} className="shrink-0 text-emerald-400" />
            <span><b>Auto-Recording Enabled:</b> Joining automatically records and saves the session to <b>Publish Class</b>.</span>
          </div>
        ) : undefined}
      />
    );
  }

  const peerList = Object.values(peers);
  const remotePresenter = peerList.find(p => p.sharing);
  const toggleSidePanel = (tab: "chat" | "participants" | "details" | "eval") => {
    const resolved = tab === "eval" ? "details" : tab;
    if (sideOpen && sideTab === resolved) {
      setSideOpen(false);
    } else {
      setSideTab(resolved);
      setSideOpen(true);
    }
  };

  return (
    <div ref={rootRef} className="flex h-[100dvh] flex-col overflow-hidden bg-[#202124] text-[#e8eaed]">
      <MeetMobileHeader
        title={cls.title}
        subtitle={cls.collegeId?.name}
        recording={recordingActive}
        timerLabel={fmtMeetClockSec(elapsedSec)}
        peopleCount={peerList.length + 1}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
        onCopyLink={() => { navigator.clipboard.writeText(shareUrl); toast.success("Link copied", shareUrl); }}
        onOpenPeople={() => toggleSidePanel("participants")}
        extraBadge={savingRec ? (
          <span className="rounded-full bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">Saving…</span>
        ) : undefined}
      />

      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* Main Google Meet Video Stage */}
        <div className="flex flex-1 flex-col justify-between min-w-0 p-2.5 sm:p-4 overflow-hidden">
          {overtimeStage === 1 && (
            <div className="mb-2.5 shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs text-amber-100">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle size={15} className="shrink-0 text-amber-400" />
                <span>
                  <b>1st Warning:</b> Scheduled class time completed. 2nd warning in <b className="font-mono">{fmtMeetClockSec(overtimeCountdownSec)}</b> before auto-hangup.
                  {autoSavedAtEnd && <span className="ml-2 rounded bg-emerald-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">Auto-recording saved</span>}
                </span>
              </div>
              {staff && (
                <button
                  type="button"
                  onClick={() => void handleLeaveOrEnd(true)}
                  className="rounded-full bg-amber-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                >
                  End Class Now
                </button>
              )}
            </div>
          )}

          {overtimeStage === 2 && (
            <div className="mb-2.5 shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/50 bg-red-600/25 px-3.5 py-2.5 text-xs text-red-100 shadow-lg">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle size={16} className="shrink-0 animate-pulse text-red-400" />
                <span>
                  <b>2nd Warning (Final):</b> 10 minutes overtime reached. Call will cut automatically in <b className="font-mono text-sm text-white">{overtimeCountdownSec}s</b>.
                </span>
              </div>
              {staff && (
                <button
                  type="button"
                  onClick={() => void handleLeaveOrEnd(true)}
                  className="rounded-full bg-[#ea4335] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#d93025]"
                >
                  End &amp; Save Now
                </button>
              )}
            </div>
          )}

          <div className="relative flex-1 min-h-0 flex flex-col justify-center overflow-hidden">
            {sharing ? (
              <div className="flex h-full min-h-0 flex-col lg:flex-row gap-3">
                <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-black">
                  <div className="flex items-center justify-between bg-[#3c4043]/90 px-4 py-2 text-xs text-[#e8eaed]">
                    <span className="flex items-center gap-2 font-medium text-[#8ab4f8]">
                      <MonitorUp size={14} /> You are presenting your screen
                    </span>
                    <button
                      type="button"
                      onClick={toggleScreenShare}
                      className="rounded-full bg-[#8ab4f8] px-3 py-1 text-[11px] font-semibold text-[#202124] hover:bg-[#aecbfa]"
                    >
                      Stop presenting
                    </button>
                  </div>
                  <video ref={screenPreviewRef} autoPlay muted playsInline className="flex-1 min-h-0 w-full object-contain bg-black" />
                </div>
                <div className="flex lg:w-60 shrink-0 lg:flex-col gap-2.5 overflow-x-auto lg:overflow-y-auto pb-1 lg:pb-0">
                  <SelfVideo stream={localStreamRef.current} camOn={camOn} micOn={micOn} handRaised={handRaised} name={me?.name || "Me"} isHost={staff} isPip={false} compact />
                  {peerList.map(p => (
                    <PeerVideo key={p.socketId} tile={p} className="h-28 w-44 lg:h-auto lg:w-full aspect-video shrink-0" />
                  ))}
                </div>
              </div>
            ) : remotePresenter ? (
              <div className="flex h-full min-h-0 flex-col lg:flex-row gap-3">
                <PeerVideo key={remotePresenter.socketId} tile={remotePresenter} className="flex-1 min-h-0 w-full" />
                <div className="flex lg:w-60 shrink-0 lg:flex-col gap-2.5 overflow-x-auto lg:overflow-y-auto pb-1 lg:pb-0">
                  <SelfVideo stream={localStreamRef.current} camOn={camOn} micOn={micOn} handRaised={handRaised} name={me?.name || "Me"} isHost={staff} isPip={false} compact />
                  {peerList
                    .filter(p => p.socketId !== remotePresenter.socketId)
                    .map(p => (
                      <PeerVideo key={p.socketId} tile={p} className="h-28 w-44 lg:h-auto lg:w-full aspect-video shrink-0" />
                    ))}
                </div>
              </div>
            ) : peerList.length === 1 ? (
              <div className="relative h-full w-full">
                <PeerVideo tile={peerList[0]} className="h-full w-full" />
                <div className="absolute bottom-3 right-3 z-10">
                  <SelfVideo stream={localStreamRef.current} camOn={camOn} micOn={micOn} handRaised={handRaised} name={me?.name || "Me"} isHost={staff} isPip />
                </div>
              </div>
            ) : peerList.length === 0 ? (
              <div className="relative mx-auto h-full w-full max-w-4xl flex items-center justify-center">
                <SelfVideo stream={localStreamRef.current} camOn={camOn} micOn={micOn} handRaised={handRaised} name={me?.name || "Me"} isHost={staff} isPip={false} />
                {staff && (
                  <div className="hidden sm:flex absolute bottom-4 left-4 items-center gap-3 rounded-2xl bg-[#292a2d]/95 border border-white/10 px-4 py-3 text-xs shadow-2xl backdrop-blur-md">
                    <div>
                      <div className="font-medium text-white">Your class is ready</div>
                      <div className="text-[11px] text-[#9aa0a6]">Share this link so students can join</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => { navigator.clipboard.writeText(shareUrl); toast.success("Link copied", shareUrl); }}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#8ab4f8] px-3 py-1.5 font-medium text-[#202124] hover:bg-[#aecbfa]"
                    >
                      <Copy size={12} /> Copy
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className={`grid gap-2.5 sm:gap-3 w-full h-full items-center ${peerList.length <= 3 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"}`}>
                <SelfVideo stream={localStreamRef.current} camOn={camOn} micOn={micOn} handRaised={handRaised} name={me?.name || "Me"} isHost={staff} isPip={false} />
                {peerList.map(p => <PeerVideo key={p.socketId} tile={p} className="aspect-video w-full h-full max-h-[380px]" />)}
              </div>
            )}
          </div>
        </div>

        {/* Google Meet Floating Right Side Drawer */}
        {sideOpen && (
          <MeetSideDrawer
            title={sideTab === "chat" ? "In-call messages" : sideTab === "participants" ? `People (${peerList.length + 1})` : "Meeting details"}
            onClose={() => setSideOpen(false)}
          >
            <div className="flex items-center gap-1 border-b border-white/10 px-3 py-2">
              {([
                ["chat", `Chat (${messages.length})`],
                ["participants", `People (${peerList.length + 1})`],
                ["details", "Info"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSideTab(k)}
                  className={`flex-1 rounded-full py-1.5 text-xs font-medium transition ${
                    sideTab === k ? "bg-[#8ab4f8]/20 text-[#8ab4f8]" : "text-[#9aa0a6] hover:text-white"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {sideTab === "chat" ? (
              <>
                <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
                  {!messages.length ? (
                    <p className="py-10 text-center text-xs text-[#9aa0a6]">Messages sent here are visible to everyone in the call.</p>
                  ) : (
                    messages.map(m => (
                      <div key={m.id} className="rounded-xl bg-[#3c4043]/60 px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[#8ab4f8]">{m.name}</span>
                          {m.at && <span className="text-[10px] text-[#9aa0a6]">{new Date(m.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
                        </div>
                        <div className="mt-1 text-[#e8eaed] break-words">{m.text}</div>
                      </div>
                    ))
                  )}
                </div>
                <form onSubmit={sendChat} className="border-t border-white/10 p-3 flex items-center gap-2">
                  <input
                    className="flex-1 rounded-full border border-white/15 bg-[#3c4043] px-4 py-2 text-xs text-white placeholder-[#9aa0a6] focus:outline-none focus:border-[#8ab4f8]"
                    placeholder="Send a message to everyone"
                    value={chatText}
                    onChange={e => setChatText(e.target.value)}
                  />
                  <button type="submit" className="grid h-9 w-9 place-items-center rounded-full bg-[#8ab4f8] text-[#202124] hover:bg-[#aecbfa]"><Send size={14} /></button>
                </form>
              </>
            ) : sideTab === "participants" ? (
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                <div className="flex items-center justify-between rounded-xl bg-[#3c4043]/60 px-3 py-2.5 text-xs">
                  <span className="font-medium text-white">{me?.name} (You)</span>
                  <div className="flex items-center gap-1.5 text-[#9aa0a6]">
                    {handRaised && <Hand size={12} className="text-[#8ab4f8]" />}
                    {!micOn && <MicOff size={12} className="text-[#ea4335]" />}
                    {!camOn && <CameraOff size={12} />}
                  </div>
                </div>
                {peerList.map(p => (
                  <div key={p.socketId} className="flex items-center justify-between rounded-xl bg-[#3c4043]/40 px-3 py-2.5 text-xs">
                    <span className="font-medium text-[#e8eaed]">{p.name}</span>
                    <div className="flex items-center gap-1.5 text-[#9aa0a6]">
                      {p.hand && <Hand size={12} className="text-[#8ab4f8]" />}
                      {!p.mic && <MicOff size={12} className="text-[#ea4335]" />}
                      {!p.cam && <CameraOff size={12} />}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
                <div className="space-y-1">
                  <div className="text-[#9aa0a6]">Joining info</div>
                  <div className="rounded-xl bg-[#3c4043]/50 p-3 break-all text-[#e8eaed]">{shareUrl}</div>
                  <button
                    type="button"
                    onClick={() => { navigator.clipboard.writeText(shareUrl); toast.success("Link copied", shareUrl); }}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#8ab4f8]/15 px-3.5 py-1.5 font-medium text-[#8ab4f8] hover:bg-[#8ab4f8]/25"
                  >
                    <Copy size={13} /> Copy joining info
                  </button>
                </div>
                <div className="rounded-xl bg-[#3c4043]/40 p-3 space-y-1.5">
                  <div><span className="text-[#9aa0a6]">Class:</span> <b className="text-white">{cls.title}</b></div>
                  <div><span className="text-[#9aa0a6]">College:</span> <b>{cls.collegeId?.name ?? "-"}</b></div>
                  {cls.subject && <div><span className="text-[#9aa0a6]">Subject:</span> <b>{cls.subject}</b></div>}
                  <div><span className="text-[#9aa0a6]">Instructor:</span> <b>{cls.instructorName || cls.instructor?.name || "-"}</b></div>
                </div>
              </div>
            )}
          </MeetSideDrawer>
        )}
      </div>

      <MeetBottomBar
        title={cls.title}
        timerLabel={fmtMeetClockSec(elapsedSec)}
        recording={recordingActive}
        extraLeft={savingRec ? (
          <span className="rounded-full bg-amber-500/25 px-2 py-0.5 text-[10px] font-semibold text-amber-200">Saving…</span>
        ) : undefined}
        micOn={micOn}
        camOn={camOn}
        handRaised={handRaised}
        sharing={sharing}
        canShare={staff}
        onToggleMic={toggleMic}
        onToggleCam={toggleCam}
        onToggleHand={toggleHand}
        onToggleShare={toggleScreenShare}
        onHangup={() => void handleLeaveOrEnd(staff)}
        hangupLabel={staff ? (savingRec ? "Saving…" : "End") : "Leave"}
        hangupTitle={staff ? "End class & save recording" : "Leave class"}
        hangupDisabled={staff && savingRec}
        peopleCount={peerList.length + 1}
        unreadChat={unreadChat}
        activePanel={sideOpen ? sideTab : ""}
        onTogglePanel={toggleSidePanel}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
      />
    </div>
  );
}
