import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { io, Socket } from "socket.io-client";
import {
  Camera, CameraOff, Copy, MessageSquare, Mic, MicOff,
  MonitorUp, PhoneOff, Send, Users, Video,
} from "lucide-react";
import { get } from "../lib/api";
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
};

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
      <div className="absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-lg bg-black/70 px-2.5 py-1 text-xs text-white backdrop-blur-sm">
        <span className="font-medium">{tile.name}</span>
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
  const [chatOpen, setChatOpen] = useState(true);
  const [chatText, setChatText] = useState("");
  const [messages, setMessages] = useState<any[]>([]);
  const [peers, setPeers] = useState<Record<string, PeerTile>>({});

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const pcsRef = useRef<Record<string, RTCPeerConnection>>({});

  useEffect(() => {
    if (!me) return;
    get(`/online-classes/${classId}`)
      .then(setCls)
      .catch((e: any) => setErr(e?.message || "Failed to load online class"));
  }, [classId, me]);

  const stopAll = () => {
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

  useEffect(() => () => stopAll(), []); // eslint-disable-line

  useEffect(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
      localVideoRef.current.play().catch(() => {});
    }
  }, [joined, camOn]);

  const joinClass = async () => {
    setErr("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: true,
      }).catch(() => navigator.mediaDevices.getUserMedia({ audio: true, video: false }));
      localStreamRef.current = stream;
      setCamOn(stream.getVideoTracks().some(t => t.enabled));
      setMicOn(stream.getAudioTracks().some(t => t.enabled));

      const socket = io({ withCredentials: true });
      socketRef.current = socket;

      const ensurePc = (peerSocketId: string, meta?: { userId?: string; name?: string; role?: string }) => {
        if (pcsRef.current[peerSocketId]) return pcsRef.current[peerSocketId];
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        pcsRef.current[peerSocketId] = pc;
        localStreamRef.current?.getTracks().forEach(t => {
          if (localStreamRef.current) pc.addTrack(t, localStreamRef.current);
        });
        pc.ontrack = ev => {
          setPeers(prev => ({
            ...prev,
            [peerSocketId]: {
              socketId: peerSocketId,
              userId: meta?.userId ?? prev[peerSocketId]?.userId ?? "",
              name: meta?.name ?? prev[peerSocketId]?.name ?? "Participant",
              role: meta?.role ?? prev[peerSocketId]?.role ?? "student",
              stream: ev.streams[0],
              mic: prev[peerSocketId]?.mic ?? true,
              cam: prev[peerSocketId]?.cam ?? true,
            },
          }));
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
            return;
          }
          setJoined(true);
          for (const p of (res.peers ?? []) as any[]) {
            setPeers(prev => ({
              ...prev,
              [p.socketId]: { socketId: p.socketId, userId: p.userId, name: p.name, role: p.role, mic: true, cam: true },
            }));
            const pc = ensurePc(p.socketId, p);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socket.emit("class:offer", { to: p.socketId, sdp: offer, classId });
          }
        });
      });

      socket.on("class:peer-joined", (p: any) => {
        setPeers(prev => ({
          ...prev,
          [p.socketId]: { socketId: p.socketId, userId: p.userId, name: p.name, role: p.role, mic: true, cam: true },
        }));
      });

      socket.on("class:offer", async (msg: any) => {
        try {
          const pc = ensurePc(msg.from, msg);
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

      socket.on("class:peer-left", ({ socketId }: { socketId: string }) => {
        try { pcsRef.current[socketId]?.close(); } catch { /* ignore */ }
        delete pcsRef.current[socketId];
        setPeers(prev => {
          const next = { ...prev };
          delete next[socketId];
          return next;
        });
      });

      socket.on("class:chat", (m: any) => setMessages(prev => [...prev, m]));
    } catch (e: any) {
      setErr(e?.message || "Camera/Microphone permission is needed to join the live class.");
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

  const toggleScreenShare = async () => {
    if (sharing) {
      screenStreamRef.current?.getTracks().forEach(t => t.stop());
      screenStreamRef.current = null;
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
      const screenTrack = ds.getVideoTracks()[0];
      Object.values(pcsRef.current).forEach(pc => {
        const sender = pc.getSenders().find(s => s.track?.kind === "video");
        if (sender) sender.replaceTrack(screenTrack).catch(() => {});
      });
      screenTrack.onended = () => {
        setSharing(false);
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
            <div><span className="text-slate-500">Tutor:</span> <b>{cls.collegeId?.name ?? "-"}</b></div>
            <div><span className="text-slate-500">Scheduled:</span> <b>{fmt(cls.scheduledAt)}</b> ({cls.durationMin} min)</div>
            {cls.description && <div className="pt-1 text-xs text-slate-500">{cls.description}</div>}
          </div>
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
              <button type="button" className="btn" onClick={joinClass}>Join Live Class</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const peerList = Object.values(peers);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0B1120] text-white">
      <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#111827] px-5 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-600/20 text-indigo-400"><Video size={18} /></div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-semibold">
              <span className="truncate">{cls.title}</span>
              <StatusBadge label="LIVE" tone="success" />
            </div>
            <div className="text-xs text-slate-400">{cls.collegeId?.name} · {peerList.length + 1} participant(s)</div>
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
            onClick={() => setChatOpen(o => !o)}
            className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 inline-flex items-center gap-1.5"
          >
            <MessageSquare size={13} /> Chat
          </button>
        </div>
      </header>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex flex-1 flex-col justify-between p-4 md:p-6 overflow-y-auto">
          <div className={`grid gap-4 ${peerList.length === 0 ? "max-w-3xl mx-auto w-full" : peerList.length === 1 ? "md:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3"}`}>
            {/* Local Feed */}
            <div className="relative aspect-video overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
              <video ref={localVideoRef} autoPlay muted playsInline className="h-full w-full object-cover" />
              {!camOn && (
                <div className="absolute inset-0 grid place-items-center bg-slate-900 text-slate-300">
                  <div className="grid h-14 w-14 place-items-center rounded-full bg-indigo-600/30 text-lg font-bold text-indigo-300">
                    {(me?.name || "ME").slice(0, 2).toUpperCase()}
                  </div>
                </div>
              )}
              <div className="absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-lg bg-black/70 px-2.5 py-1 text-xs backdrop-blur-sm">
                <span className="font-medium">{me?.name} (You)</span>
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
            {staff && (
              <button
                type="button"
                onClick={toggleScreenShare}
                className={`inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-semibold transition ${sharing ? "bg-indigo-600 text-white" : "bg-slate-800 text-white hover:bg-slate-700"}`}
              >
                <MonitorUp size={16} /> {sharing ? "Stop Sharing" : "Share Screen"}
              </button>
            )}
            <button
              type="button"
              onClick={() => { stopAll(); nav("/online-classes"); }}
              className="inline-flex items-center gap-2 rounded-2xl bg-red-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-red-700"
            >
              <PhoneOff size={16} /> Leave Class
            </button>
          </div>
        </div>

        {chatOpen && (
          <aside className="w-80 shrink-0 border-l border-slate-800 bg-[#111827] flex flex-col">
            <div className="border-b border-slate-800 px-4 py-3 flex items-center justify-between text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5"><Users size={14} className="text-indigo-400" /> Class Chat ({peerList.length + 1})</span>
            </div>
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
          </aside>
        )}
      </div>
    </div>
  );
}
