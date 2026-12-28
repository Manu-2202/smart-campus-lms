import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { io, Socket } from "socket.io-client";
import {
  Camera, CameraOff, Copy, Hand, Maximize2, MessageSquare, Mic, MicOff,
  Minimize2, MonitorUp, PhoneOff, Radio, Send, Users, Video,
} from "lucide-react";
import { get, send, uploadRaw } from "../lib/api";
import { isStaff, useAuth } from "../lib/auth";
import { StatusBadge, fmt, useToast } from "../components/ui";

type PeerTile = {
  socketId: string;
  userId: string;
  name: string;
  role: string;
  stream?: MediaStream;
  mic: boolean;
  cam: boolean;
  hand?: boolean;
};

function fmtClockSec(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

function PeerVideo({ tile }: { tile: PeerTile }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && tile.stream && ref.current.srcObject !== tile.stream) {
      ref.current.srcObject = tile.stream;
      ref.current.play().catch(() => {});
    }
  }, [tile.stream]);

  return (
    <div className="relative aspect-video overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
      <video ref={ref} autoPlay playsInline className="h-full w-full object-cover" />
      {(!tile.stream || !tile.cam) && (
        <div className="absolute inset-0 grid place-items-center bg-slate-900 text-slate-300">
          <div className="grid h-14 w-14 place-items-center rounded-full bg-indigo-600/30 text-lg font-bold text-indigo-300">
            {tile.name.slice(0, 2).toUpperCase()}
          </div>
        </div>
      )}
      {tile.hand && (
        <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-amber-500 px-2.5 py-0.5 text-[11px] font-bold text-slate-950 shadow">
          <Hand size={12} /> Hand Raised
        </div>
      )}
      <div className="absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-lg bg-black/70 px-2.5 py-1 text-xs text-white backdrop-blur-sm">
        <span className="font-medium">{tile.name}</span>
        {tile.role !== "student" && (
          <span className="rounded bg-indigo-500/30 px-1.5 py-0.5 text-[10px] text-indigo-200">Host</span>
        )}
        {!tile.mic && <MicOff size={12} className="text-red-400" />}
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
  const [sideOpen, setSideOpen] = useState(true);
  const [sideTab, setSideTab] = useState<"chat" | "participants">("chat");
  const [chatText, setChatText] = useState("");
  const [messages, setMessages] = useState<any[]>([]);
  const [peers, setPeers] = useState<Record<string, PeerTile>>({});
  const [elapsedSec, setElapsedSec] = useState(0);
  const [recordingActive, setRecordingActive] = useState(false);
  const [savingRec, setSavingRec] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const screenPreviewRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const pcsRef = useRef<Record<string, RTCPeerConnection>>({});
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
  const camOnRef = useRef(true);
  const sharingRef = useRef(false);

  useEffect(() => { camOnRef.current = camOn; }, [camOn]);
  useEffect(() => { sharingRef.current = sharing; }, [sharing]);

  useEffect(() => {
    if (!me) return;
    get(`/online-classes/${classId}`)
      .then(setCls)
      .catch((e: any) => setErr(e?.message || "Failed to load online class"));
  }, [classId, me]);

  useEffect(() => {
    if (!joined) return;
    const iv = window.setInterval(() => setElapsedSec(s => s + 1), 1000);
    return () => window.clearInterval(iv);
  }, [joined]);

  const stopRecorderAndUpload = async (markCompleted = false): Promise<boolean> => {
    if (recTimerRef.current) { window.clearInterval(recTimerRef.current); recTimerRef.current = null; }
    if (recDrawIntervalRef.current) { window.clearInterval(recDrawIntervalRef.current); recDrawIntervalRef.current = null; }

    const rec = recorderRef.current;
    if (!rec) return false;
    recorderRef.current = null;
    setRecordingActive(false);

    const blob = await new Promise<Blob>(resolve => {
      if (rec.state === "inactive") {
        resolve(new Blob(recChunksRef.current, { type: "video/webm" }));
        return;
      }
      rec.onstop = () => {
        resolve(new Blob(recChunksRef.current, { type: "video/webm" }));
      };
      try {
        try { rec.requestData(); } catch { /* ignore */ }
        rec.stop();
      } catch {
        resolve(new Blob(recChunksRef.current, { type: "video/webm" }));
      }
    });

    try { await recAudioCtxRef.current?.close(); } catch { /* ignore */ }
    recAudioCtxRef.current = null;
    recCamVideoElRef.current = null;
    recScreenVideoElRef.current = null;
    recCanvasRef.current = null;

    if (!blob || blob.size === 0) return false;

    const durationSec = Math.max(1, Math.round((Date.now() - recStartTsRef.current) / 1000));
    const safeTitle = String(cls?.title || "class-recording").replace(/[^\w.\- ]/g, "_").trim() || "class-recording";
    setSavingRec(true);
    try {
      const file = new File([blob], `${safeTitle}.webm`, { type: "video/webm" });
      await uploadRaw(
        `/online-classes/${classId}/recording?durationSec=${durationSec}&filename=${encodeURIComponent(`${safeTitle}.webm`)}`,
        file
      );
      if (markCompleted) {
        await send(`/online-classes/${classId}`, { status: "completed" }, "PATCH").catch(() => {});
      }
      toast.success("Class recording saved", "Recording is ready in Publish Class.");
      return true;
    } catch (e: any) {
      toast.error("Recording upload failed", e?.message || "Could not save class recording");
      return false;
    } finally {
      setSavingRec(false);
      recChunksRef.current = [];
    }
  };

  const stopMediaAndSocket = () => {
    Object.values(pcsRef.current).forEach(pc => { try { pc.close(); } catch { /* ignore */ } });
    pcsRef.current = {};
    try { socketRef.current?.emit("class:leave", classId); } catch { /* ignore */ }
    try { socketRef.current?.disconnect(); } catch { /* ignore */ }
    socketRef.current = null;
    localStreamRef.current?.getTracks().forEach(t => t.stop());
    localStreamRef.current = null;
    screenStreamRef.current?.getTracks().forEach(t => t.stop());
    screenStreamRef.current = null;
  };

  useEffect(() => () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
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
      canvas.width = 1280;
      canvas.height = 720;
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
            ctx.drawImage(cEl, canvas.width - 260, canvas.height - 166, 240, 146);
            ctx.strokeStyle = "#4F46E5";
            ctx.lineWidth = 3;
            ctx.strokeRect(canvas.width - 260, canvas.height - 166, 240, 146);
          }
        } else if (camOnRef.current && cEl && cEl.readyState >= 2 && cEl.videoWidth > 0) {
          ctx.drawImage(cEl, 0, 0, canvas.width, canvas.height);
        } else {
          ctx.fillStyle = "#1E293B";
          ctx.beginPath();
          ctx.arc(canvas.width / 2, canvas.height / 2 - 30, 64, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 42px Inter, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText((me?.name || "IN").slice(0, 2).toUpperCase(), canvas.width / 2, canvas.height / 2 - 15);
          ctx.font = "600 26px Inter, sans-serif";
          ctx.fillText(classMeta?.title || "Online Class", canvas.width / 2, canvas.height / 2 + 76);
          ctx.fillStyle = "#94A3B8";
          ctx.font = "400 18px Inter, sans-serif";
          ctx.fillText(classMeta?.instructorName || me?.name || "", canvas.width / 2, canvas.height / 2 + 110);
        }

        // Recording watermark timestamp
        ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
        ctx.fillRect(20, 18, 220, 32);
        ctx.fillStyle = "#F8FAFC";
        ctx.textAlign = "left";
        ctx.font = "600 14px Inter, sans-serif";
        ctx.fillText(`REC · ${new Date().toLocaleTimeString()}`, 32, 39);
      };

      drawFrame();
      recDrawIntervalRef.current = window.setInterval(drawFrame, 66);

      const outStream = canvas.captureStream(15);
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const audioCtx = new AudioCtx();
          if (audioCtx.state === "suspended") void audioCtx.resume().catch(() => {});
          recAudioCtxRef.current = audioCtx;
          const dest = audioCtx.createMediaStreamDestination();
          if (localStreamRef.current && localStreamRef.current.getAudioTracks().length > 0) {
            const micSrc = audioCtx.createMediaStreamSource(new MediaStream(localStreamRef.current.getAudioTracks()));
            micSrc.connect(dest);
          } else {
            // Keep silent audio channel so WebM container has deterministic audio track
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            gain.gain.value = 0;
            osc.connect(gain);
            gain.connect(dest);
            osc.start();
          }
          dest.stream.getAudioTracks().forEach(t => outStream.addTrack(t));
        }
      } catch { /* proceed video-only if audio context blocked */ }

      const mime = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"]
        .find(m => MediaRecorder.isTypeSupported(m)) || "";

      recChunksRef.current = [];
      const mr = mime ? new MediaRecorder(outStream, { mimeType: mime }) : new MediaRecorder(outStream);
      mr.ondataavailable = ev => {
        if (ev.data && ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      mr.start(1500);
      recorderRef.current = mr;
      recStartTsRef.current = Date.now();
      setRecordingActive(true);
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
        mic: patch.mic ?? existing?.mic ?? true,
        cam: patch.cam ?? existing?.cam ?? true,
        hand: patch.hand ?? existing?.hand ?? false,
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
      try { socketRef.current?.disconnect(); } catch { /* ignore */ }
      socketRef.current = null;
      setPeers({});

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
          audio: true,
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        } catch {
          stream = null;
        }
      }

      localStreamRef.current = stream;
      const curCam = !!stream?.getVideoTracks().some(t => t.enabled);
      const curMic = !!stream?.getAudioTracks().some(t => t.enabled);
      setCamOn(curCam);
      setMicOn(curMic);

      const socket = io({ withCredentials: true });
      socketRef.current = socket;

      const ensurePc = (peerSocketId: string, meta?: { userId?: string; name?: string; role?: string }) => {
        if (meta?.userId && me?._id && String(meta.userId) === String(me._id)) return null;
        if (pcsRef.current[peerSocketId]) return pcsRef.current[peerSocketId];
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        pcsRef.current[peerSocketId] = pc;
        const activeVideo = sharingRef.current && screenStreamRef.current?.getVideoTracks()?.[0]
          ? screenStreamRef.current.getVideoTracks()[0]
          : localStreamRef.current?.getVideoTracks()?.[0];
        if (activeVideo) {
          const trackStream = sharingRef.current && screenStreamRef.current ? screenStreamRef.current : localStreamRef.current!;
          pc.addTrack(activeVideo, trackStream);
        }
        localStreamRef.current?.getAudioTracks().forEach(t => {
          if (localStreamRef.current) pc.addTrack(t, localStreamRef.current);
        });
        pc.ontrack = ev => {
          upsertPeer(peerSocketId, {
            userId: meta?.userId,
            name: meta?.name,
            role: meta?.role,
            stream: ev.streams[0],
          });
        };
        pc.onicecandidate = ev => {
          if (ev.candidate) socket.emit("class:ice", { to: peerSocketId, candidate: ev.candidate });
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
          socket.emit("class:media-state", { classId, mic: curMic, cam: curCam });
          if (staff) {
            send(`/online-classes/${classId}`, { status: "live" }, "PATCH").catch(() => {});
            startAutoRecording(cls);
          }
          for (const p of (res.peers ?? []) as any[]) {
            if (me?._id && String(p.userId) === String(me._id)) continue;
            upsertPeer(p.socketId, { userId: p.userId, name: p.name, role: p.role, mic: p.mic ?? true, cam: p.cam ?? true, hand: !!p.hand });
            const pc = ensurePc(p.socketId, p);
            if (!pc) continue;
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socket.emit("class:offer", { to: p.socketId, sdp: offer, classId });
          }
        });
      });

      socket.on("class:peer-joined", (p: any) => {
        upsertPeer(p.socketId, { userId: p.userId, name: p.name, role: p.role, mic: p.mic ?? true, cam: p.cam ?? true, hand: !!p.hand });
      });

      socket.on("class:offer", async (msg: any) => {
        try {
          const pc = ensurePc(msg.from, msg);
          if (!pc) return;
          await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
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
          }
        } catch { /* ignore */ }
      });

      socket.on("class:ice", async (msg: any) => {
        try {
          const pc = pcsRef.current[msg.from];
          if (pc && msg.candidate) await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
        } catch { /* ignore */ }
      });

      socket.on("class:media-state", (d: any) => {
        setPeers(prev => prev[d.socketId] ? ({ ...prev, [d.socketId]: { ...prev[d.socketId], mic: !!d.mic, cam: !!d.cam } }) : prev);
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
        setPeers(prev => {
          const next = { ...prev };
          delete next[socketId];
          return next;
        });
      });

      socket.on("class:chat", (m: any) => setMessages(prev => (prev.some(x => x.id === m.id) ? prev : [...prev, m])));
    } catch (e: any) {
      joiningRef.current = false;
      setErr(e?.message || "Could not connect to live classroom.");
    }
  };

  const toggleMic = () => {
    const next = !micOn;
    localStreamRef.current?.getAudioTracks().forEach(t => { t.enabled = next; });
    setMicOn(next);
    socketRef.current?.emit("class:media-state", { classId, mic: next, cam: camOn });
  };

  const toggleCam = () => {
    const next = !camOn;
    localStreamRef.current?.getVideoTracks().forEach(t => { t.enabled = next; });
    setCamOn(next);
    socketRef.current?.emit("class:media-state", { classId, mic: micOn, cam: next });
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

  const toggleScreenShare = async () => {
    if (sharing) {
      screenStreamRef.current?.getTracks().forEach(t => t.stop());
      screenStreamRef.current = null;
      if (recScreenVideoElRef.current) recScreenVideoElRef.current.srcObject = null;
      const camTrack = localStreamRef.current?.getVideoTracks()?.[0];
      if (camTrack) {
        Object.values(pcsRef.current).forEach(pc => {
          const sender = pc.getSenders().find(s => s.track?.kind === "video");
          if (sender) sender.replaceTrack(camTrack).catch(() => {});
        });
      }
      setSharing(false);
      return;
    }
    try {
      const ds = await navigator.mediaDevices.getDisplayMedia({ video: true });
      screenStreamRef.current = ds;
      if (recScreenVideoElRef.current) {
        recScreenVideoElRef.current.srcObject = ds;
        recScreenVideoElRef.current.play().catch(() => {});
      }
      const screenTrack = ds.getVideoTracks()[0];
      Object.values(pcsRef.current).forEach(pc => {
        const sender = pc.getSenders().find(s => s.track?.kind === "video");
        if (sender) sender.replaceTrack(screenTrack).catch(() => {});
      });
      screenTrack.onended = () => {
        setSharing(false);
        if (recScreenVideoElRef.current) recScreenVideoElRef.current.srcObject = null;
        const camTrack = localStreamRef.current?.getVideoTracks()?.[0];
        if (camTrack) {
          Object.values(pcsRef.current).forEach(pc => {
            const sender = pc.getSenders().find(s => s.track?.kind === "video");
            if (sender) sender.replaceTrack(camTrack).catch(() => {});
          });
        }
      };
      setSharing(true);
    } catch { /* cancelled */ }
  };

  const handleLeaveOrEnd = async (endForAll = false) => {
    if (savingRec) return;
    const saved = staff ? await stopRecorderAndUpload(endForAll) : false;
    if (endForAll && staff) {
      socketRef.current?.emit("class:end", classId);
      await send(`/online-classes/${classId}`, { status: "completed" }, "PATCH").catch(() => {});
    }
    stopMediaAndSocket();
    nav(staff && saved ? "/online-classes?tab=publish" : "/online-classes");
  };

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim() || !socketRef.current) return;
    socketRef.current.emit("class:chat", { classId, text: chatText.trim() });
    setChatText("");
  };

  const shareUrl = `${window.location.origin}/class/${classId}`;

  if (loading) {
    return <div className="grid min-h-screen place-items-center bg-[#0B1120] text-sm text-slate-300">Checking session…</div>;
  }
  if (!me) {
    return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />;
  }

  if (err && !joined) {
    return (
      <div className="grid min-h-screen place-items-center bg-[#0B1120] p-4 text-white">
        <div className="card max-w-md space-y-3 text-center">
          <p className="text-sm font-medium text-red-500">{err}</p>
          <button className="btn w-full" onClick={() => nav("/online-classes")}>Back to Online Classes</button>
        </div>
      </div>
    );
  }

  if (!cls) {
    return <div className="grid min-h-screen place-items-center bg-[#0B1120] text-sm text-slate-300">Loading classroom…</div>;
  }

  if (!joined) {
    return (
      <div className="grid min-h-screen place-items-center bg-[#0B1120] p-4">
        <div className="card w-full max-w-lg space-y-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-2xl bg-indigo-600 text-white"><Video size={22} /></div>
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">Smart Campus Live Classroom</span>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">{cls.title}</h2>
            </div>
          </div>
          <div className="space-y-1.5 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 text-sm dark:border-slate-800 dark:bg-slate-950/50">
            <div><span className="text-slate-500">Tutor / College:</span> <b>{cls.collegeId?.name ?? "-"}</b></div>
            {cls.subject && <div><span className="text-slate-500">Subject:</span> <b>{cls.subject}</b></div>}
            <div><span className="text-slate-500">Instructor:</span> <b>{cls.instructorName || cls.instructor?.name || "-"}</b></div>
            <div><span className="text-slate-500">Scheduled:</span> <b>{fmt(cls.scheduledAt)}</b> ({cls.durationMin} min)</div>
            {cls.description && <div className="pt-1 text-xs text-slate-500">{cls.description}</div>}
          </div>
          {staff && (
            <div className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
              <Radio size={15} className="shrink-0 text-emerald-600" />
              <span><b>Auto-Recording Enabled:</b> Joining as host automatically records the class and saves it to <b>Publish Class</b> when you end or leave.</span>
            </div>
          )}
          {err && <div className="rounded-xl bg-red-50 p-3 text-xs font-medium text-red-700">{err}</div>}
          <div className="flex flex-wrap justify-between gap-2">
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => { navigator.clipboard.writeText(shareUrl); toast.success("Classroom link copied", shareUrl); }}
            >
              <Copy size={13} /> Copy Class Link
            </button>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost" onClick={() => nav("/online-classes")}>Back</button>
              <button type="button" className="btn" onClick={joinClass}>
                {staff ? "Launch Live Class" : "Join Live Class"}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const peerList = Object.values(peers);

  return (
    <div ref={rootRef} className="flex h-screen flex-col overflow-hidden bg-[#0B1120] text-white">
      <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#111827] px-5 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-600/20 text-indigo-400"><Video size={18} /></div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              <span className="truncate">{cls.title}</span>
              <StatusBadge label="LIVE" tone="success" />
              {recordingActive && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600/25 px-2.5 py-0.5 text-[11px] font-semibold text-red-300 ring-1 ring-red-500/40">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                  AUTO REC · {fmtClockSec(elapsedSec)}
                </span>
              )}
              {savingRec && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                  Saving recording…
                </span>
              )}
            </div>
            <div className="text-xs text-slate-400">{cls.collegeId?.name} · {peerList.length + 1} participant(s) · {fmtClockSec(elapsedSec)}</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => { navigator.clipboard.writeText(shareUrl); toast.success("Link copied — share with others", shareUrl); }}
            className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 inline-flex items-center gap-1.5"
          >
            <Copy size={13} /> Share Link
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="rounded-xl border border-slate-700 bg-slate-800/80 p-1.5 text-slate-200 hover:bg-slate-700"
            title="Toggle fullscreen"
          >
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            onClick={() => setSideOpen(o => !o)}
            className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 inline-flex items-center gap-1.5"
          >
            <MessageSquare size={13} /> {sideOpen ? "Hide Panel" : "Chat & People"}
          </button>
        </div>
      </header>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex flex-1 flex-col justify-between p-4 md:p-6 overflow-y-auto">
          {sharing && (
            <div className="mb-4 overflow-hidden rounded-2xl border border-indigo-500/40 bg-slate-950">
              <div className="flex items-center justify-between bg-slate-900/90 px-3 py-1.5 text-xs text-indigo-300">
                <span>Presenting Your Screen (Being Recorded)</span>
                <button type="button" onClick={toggleScreenShare} className="text-red-400 hover:underline">Stop Sharing</button>
              </div>
              <video ref={screenPreviewRef} autoPlay muted playsInline className="max-h-80 w-full object-contain bg-black" />
            </div>
          )}

          <div className={`grid gap-4 ${peerList.length === 0 ? "max-w-3xl mx-auto w-full" : peerList.length === 1 ? "md:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3"}`}>
            <div className="relative aspect-video overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
              <video ref={localVideoRef} autoPlay muted playsInline className="h-full w-full object-cover" />
              {!camOn && (
                <div className="absolute inset-0 grid place-items-center bg-slate-900 text-slate-300">
                  <div className="grid h-14 w-14 place-items-center rounded-full bg-indigo-600/30 text-lg font-bold text-indigo-300">
                    {(me?.name || "ME").slice(0, 2).toUpperCase()}
                  </div>
                </div>
              )}
              {handRaised && (
                <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-amber-500 px-2.5 py-0.5 text-[11px] font-bold text-slate-950">
                  <Hand size={12} /> Hand Raised
                </div>
              )}
              <div className="absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-lg bg-black/70 px-2.5 py-1 text-xs backdrop-blur-sm">
                <span className="font-medium">{me?.name} (You)</span>
                {staff && <span className="rounded bg-indigo-500/30 px-1.5 py-0.5 text-[10px] text-indigo-200">Host</span>}
                {!micOn && <MicOff size={12} className="text-red-400" />}
              </div>
            </div>

            {peerList.map(p => <PeerVideo key={p.socketId} tile={p} />)}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={toggleMic}
              className={`inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-semibold transition ${micOn ? "bg-slate-800 text-white hover:bg-slate-700" : "bg-red-600 text-white"}`}
            >
              {micOn ? <Mic size={16} /> : <MicOff size={16} />} {micOn ? "Mute Mic" : "Unmute"}
            </button>
            <button
              type="button"
              onClick={toggleCam}
              className={`inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-semibold transition ${camOn ? "bg-slate-800 text-white hover:bg-slate-700" : "bg-red-600 text-white"}`}
            >
              {camOn ? <Camera size={16} /> : <CameraOff size={16} />} {camOn ? "Stop Cam" : "Start Cam"}
            </button>
            <button
              type="button"
              onClick={toggleHand}
              className={`inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-semibold transition ${handRaised ? "bg-amber-500 text-slate-950" : "bg-slate-800 text-white hover:bg-slate-700"}`}
            >
              <Hand size={16} /> {handRaised ? "Lower Hand" : "Raise Hand"}
            </button>
            {staff && (
              <button
                type="button"
                onClick={toggleScreenShare}
                className={`inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-semibold transition ${sharing ? "bg-indigo-600 text-white" : "bg-slate-800 text-white hover:bg-slate-700"}`}
              >
                <MonitorUp size={16} /> {sharing ? "Stop Sharing" : "Share Screen"}
              </button>
            )}
            {staff ? (
              <button
                type="button"
                disabled={savingRec}
                onClick={() => void handleLeaveOrEnd(true)}
                className="inline-flex items-center gap-2 rounded-2xl bg-red-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
              >
                <PhoneOff size={16} /> {savingRec ? "Saving Recording…" : "End Class & Save Recording"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleLeaveOrEnd(false)}
                className="inline-flex items-center gap-2 rounded-2xl bg-red-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-red-700"
              >
                <PhoneOff size={16} /> Leave Class
              </button>
            )}
          </div>
        </div>

        {sideOpen && (
          <aside className="w-80 shrink-0 border-l border-slate-800 bg-[#111827] flex flex-col">
            <div className="border-b border-slate-800 px-3 py-2 flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSideTab("chat")}
                className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${sideTab === "chat" ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-white"}`}
              >
                Chat ({messages.length})
              </button>
              <button
                type="button"
                onClick={() => setSideTab("participants")}
                className={`flex-1 rounded-lg py-1.5 text-xs font-semibold ${sideTab === "participants" ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-white"}`}
              >
                People ({peerList.length + 1})
              </button>
            </div>

            {sideTab === "chat" ? (
              <>
                <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                  {!messages.length ? (
                    <p className="py-10 text-center text-xs text-slate-500">No messages yet. Say hello!</p>
                  ) : (
                    messages.map(m => (
                      <div key={m.id} className="rounded-xl bg-slate-800/70 p-2.5 text-xs">
                        <div className="font-semibold text-indigo-300">{m.name}</div>
                        <div className="mt-0.5 text-slate-200 break-words">{m.text}</div>
                      </div>
                    ))
                  )}
                </div>
                <form onSubmit={sendChat} className="border-t border-slate-800 p-2.5 flex gap-2">
                  <input
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                    placeholder="Type message…"
                    value={chatText}
                    onChange={e => setChatText(e.target.value)}
                  />
                  <button type="submit" className="rounded-xl bg-indigo-600 p-2 text-white hover:bg-indigo-500"><Send size={14} /></button>
                </form>
              </>
            ) : (
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                <div className="flex items-center justify-between rounded-xl bg-slate-800/70 px-3 py-2 text-xs">
                  <span className="font-semibold text-white">{me?.name} (You)</span>
                  <div className="flex items-center gap-1.5 text-slate-300">
                    {handRaised && <Hand size={12} className="text-amber-400" />}
                    {!micOn && <MicOff size={12} className="text-red-400" />}
                    {!camOn && <CameraOff size={12} className="text-slate-400" />}
                  </div>
                </div>
                {peerList.map(p => (
                  <div key={p.socketId} className="flex items-center justify-between rounded-xl bg-slate-800/50 px-3 py-2 text-xs">
                    <span className="font-medium text-slate-200">{p.name}</span>
                    <div className="flex items-center gap-1.5 text-slate-400">
                      {p.hand && <Hand size={12} className="text-amber-400" />}
                      {!p.mic && <MicOff size={12} className="text-red-400" />}
                      {!p.cam && <CameraOff size={12} />}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
