import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { io, Socket } from "socket.io-client";
import {
  CameraOff, CheckCircle2, ClipboardCheck, Copy, Hand, MicOff,
  MonitorUp, Send, ShieldAlert, UserCheck, Wifi,
} from "lucide-react";
import { get, send } from "../lib/api";
import { ConfirmationDialog, StatusBadge, useToast } from "../components/ui";
import { useLiveCamBroadcast } from "../lib/useLiveCamBroadcast";
import {
  MeetBottomBar, MeetLobby, MeetMobileHeader, MeetSideDrawer, fmtMeetClockSec,
} from "../components/GoogleMeetPrimitives";

const DEFAULT_QUESTIONS = [
  "Walk through your background and strongest technical project.",
  "How do you approach debugging a slow database query or API bottleneck?",
  "Design & complexity discussion on a problem of your choice.",
  "Team collaboration & conflict resolution scenario.",
];

type InterviewChatMsg = {
  id: string;
  name: string;
  role?: string;
  text: string;
  at?: string;
};

export default function InterviewRoom() {
  const { interviewId } = useParams();
  const nav = useNavigate();
  const toast = useToast();

  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState("");
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [done, setDone] = useState<"" | "completed" | "terminated">("");
  const [termReason, setTermReason] = useState("");
  const [peerConnected, setPeerConnected] = useState(false);
  const [peerMedia, setPeerMedia] = useState<{ cam: boolean; mic: boolean; sharing?: boolean }>({ cam: true, mic: true, sharing: false });
  const [peerHand, setPeerHand] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [autoplayMuted, setAutoplayMuted] = useState(false);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [remoteStreamVersion, setRemoteStreamVersion] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);

  const [now, setNow] = useState(Date.now());
  const [offset, setOffset] = useState(0);
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null);

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<"chat" | "participants" | "details" | "eval">("chat");
  const [messages, setMessages] = useState<InterviewChatMsg[]>([]);
  const [chatText, setChatText] = useState("");
  const [unreadChat, setUnreadChat] = useState(0);
  const [checkedQs, setCheckedQs] = useState<Record<number, boolean>>({});
  const [confirmEnd, setConfirmEnd] = useState(false);

  const [feedback, setFeedback] = useState("");
  const [rating, setRating] = useState(4);
  const [recommendation, setRecommendation] = useState("pending");

  const [lobbyStream, setLobbyStream] = useState<MediaStream | null>(null);
  const lobbyStreamRef = useRef<MediaStream | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const screenPreviewRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const renegotiatePendingRef = useRef(false);
  const socketRef = useRef<Socket | null>(null);

  const micOnRef = useRef(true);
  const camOnRef = useRef(true);
  const sharingRef = useRef(false);
  const panelOpenRef = useRef(false);
  const panelTabRef = useRef<"chat" | "participants" | "details" | "eval">("chat");

  useEffect(() => { micOnRef.current = micOn; }, [micOn]);
  useEffect(() => { camOnRef.current = camOn; }, [camOn]);
  useEffect(() => { sharingRef.current = sharing; }, [sharing]);
  useEffect(() => {
    panelOpenRef.current = panelOpen;
    panelTabRef.current = panelTab;
    if (panelOpen && panelTab === "chat") setUnreadChat(0);
  }, [panelOpen, panelTab]);

  const role: "candidate" | "interviewer" = data?.role ?? "candidate";
  const iv = data?.interview;

  const acquirePreviewMedia = useCallback(async () => {
    try {
      let s: MediaStream | null = null;
      try {
        s = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 854, max: 960 }, height: { ideal: 480, max: 540 }, facingMode: "user" },
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        try {
          s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: true });
        } catch {
          s = await navigator.mediaDevices.getUserMedia({ audio: true, video: false }).catch(() => null);
        }
      }
      lobbyStreamRef.current?.getTracks().forEach(t => t.stop());
      lobbyStreamRef.current = s;
      setLobbyStream(s);
      const hasCam = !!s?.getVideoTracks().length;
      const hasMic = !!s?.getAudioTracks().length;
      setCamOn(hasCam);
      setMicOn(hasMic);
      camOnRef.current = hasCam;
      micOnRef.current = hasMic;
    } catch { /* ignore */ }
  }, []);

  const stopEverything = useCallback(() => {
    try { pcRef.current?.close(); } catch { /* ignore */ }
    pcRef.current = null;
    iceQueueRef.current = [];
    renegotiatePendingRef.current = false;
    try { socketRef.current?.disconnect(); } catch { /* ignore */ }
    socketRef.current = null;
    lobbyStreamRef.current?.getTracks().forEach(t => t.stop());
    lobbyStreamRef.current = null;
    localStreamRef.current?.getTracks().forEach(t => t.stop());
    localStreamRef.current = null;
    screenStreamRef.current?.getTracks().forEach(t => t.stop());
    screenStreamRef.current = null;
    remoteStreamRef.current = null;
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await get(`/interviews/${interviewId}`);
      setData(res);
      setOffset((res.serverNow ?? Date.now()) - Date.now());
      setFeedback(res.interview?.feedback ?? "");
      setRating(res.interview?.rating ?? 4);
      setRecommendation(res.interview?.recommendation ?? "pending");
      if (res.interview?.startedAt && res.interview?.durationMin) {
        setDeadlineAt(new Date(res.interview.startedAt).getTime() + res.interview.durationMin * 60_000);
      }
      if (res.interview?.status === "terminated") {
        setTermReason(res.interview.terminationReason || (res.interview.mobileDetected ? "Terminated – Policy Violation" : "Terminated"));
        setDone("terminated");
      } else if (res.interview?.status === "completed") {
        setDone("completed");
      }
    } catch (e: any) {
      setErr(e.message);
    }
  }, [interviewId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => () => stopEverything(), [stopEverything]);

  useEffect(() => {
    if (!iv || joined || done) return;
    void acquirePreviewMedia();
  }, [iv?._id, joined, done, acquirePreviewMedia]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const attachLocalPreview = useCallback(() => {
    if (localVideoRef.current && localStreamRef.current) {
      if (localVideoRef.current.srcObject !== localStreamRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
      }
      localVideoRef.current.play().catch(() => {});
    }
  }, []);

  useEffect(() => { attachLocalPreview(); }, [joined, camOn, sharing, attachLocalPreview]);

  useEffect(() => {
    if (screenPreviewRef.current && screenStreamRef.current) {
      screenPreviewRef.current.srcObject = screenStreamRef.current;
      screenPreviewRef.current.play().catch(() => {});
    }
  }, [sharing]);

  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el || !remoteStream) return;
    if (el.srcObject !== remoteStream) {
      el.srcObject = remoteStream;
    }
    el.muted = false;
    setAutoplayMuted(false);
    el.play().catch(() => {
      el.muted = true;
      setAutoplayMuted(true);
      el.play().catch(() => {});
    });
  }, [remoteStream, remoteStreamVersion, peerMedia.cam, peerMedia.sharing]);

  useEffect(() => {
    if (!joined || !interviewId || done) return;
    let alive = true;
    const socket = io({ withCredentials: true, transports: ["websocket", "polling"] });
    socketRef.current = socket;

    const flushIce = async (pc: RTCPeerConnection) => {
      const queued = iceQueueRef.current;
      if (!queued.length) return;
      iceQueueRef.current = [];
      for (const c of queued) {
        try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch { /* ignore */ }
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

    const createPc = () => {
      if (pcRef.current) return pcRef.current;
      const pc = new RTCPeerConnection({
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:stun1.l.google.com:19302" },
          { urls: "stun:stun2.l.google.com:19302" },
        ],
        bundlePolicy: "max-bundle",
        iceCandidatePoolSize: 2,
      });
      pcRef.current = pc;
      pc.ontrack = ev => {
        const prev = remoteStreamRef.current;
        const kept = prev ? prev.getTracks().filter(t => t.kind !== ev.track.kind) : [];
        const nextStream = new MediaStream([...kept, ev.track]);
        remoteStreamRef.current = nextStream;
        setRemoteStream(nextStream);
        setRemoteStreamVersion(Date.now());
        setPeerConnected(true);
        ev.track.onunmute = () => {
          const cur = remoteStreamRef.current;
          const refreshed = new MediaStream(cur ? cur.getTracks() : [ev.track]);
          remoteStreamRef.current = refreshed;
          setRemoteStream(refreshed);
          setRemoteStreamVersion(Date.now());
        };
      };
      pc.onicecandidate = ev => {
        if (ev.candidate) socket.emit("webrtc:ice", { interviewId, candidate: ev.candidate });
      };
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
          setPeerConnected(true);
        } else if (pc.iceConnectionState === "failed") {
          setPeerConnected(false);
          if (role === "interviewer" && pc.signalingState === "stable") {
            void (async () => {
              try {
                const offer = await pc.createOffer({ iceRestart: true });
                await pc.setLocalDescription(offer);
                socket.emit("webrtc:offer", { interviewId, sdp: offer });
              } catch { /* ignore */ }
            })();
          }
        }
      };
      pc.onsignalingstatechange = () => {
        if (pc.signalingState === "stable" && renegotiatePendingRef.current) {
          renegotiatePendingRef.current = false;
          void (async () => {
            try {
              await bindLocalTracks(pc);
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              socket.emit("webrtc:offer", { interviewId, sdp: offer });
            } catch { /* ignore */ }
          })();
        }
      };
      return pc;
    };

    const makeOffer = async () => {
      const pc = createPc();
      if (pc.signalingState !== "stable") {
        renegotiatePendingRef.current = true;
        return;
      }
      await bindLocalTracks(pc);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("webrtc:offer", { interviewId, sdp: offer });
    };

    socket.on("connect", () => {
      socket.emit("interview:join", interviewId, async (resp: any) => {
        if (!alive || !resp?.ok) return;
        createPc();
        socket.emit("webrtc:ready", { interviewId, role });
        socket.emit("interview:media-state", { interviewId, cam: camOnRef.current, mic: micOnRef.current, sharing: sharingRef.current });
      });
    });

    socket.on("interview:peer-joined", () => {
      if (role === "interviewer") makeOffer().catch(() => {});
      socket.emit("interview:media-state", { interviewId, cam: camOnRef.current, mic: micOnRef.current, sharing: sharingRef.current });
    });

    socket.on("webrtc:ready", () => {
      if (role === "interviewer") makeOffer().catch(() => {});
    });

    socket.on("webrtc:offer", async (msg: any) => {
      try {
        const pc = createPc();
        if (pc.signalingState === "have-local-offer") {
          await pc.setLocalDescription({ type: "rollback" });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await bindLocalTracks(pc);
        await flushIce(pc);
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        socket.emit("webrtc:answer", { interviewId, sdp: ans });
      } catch { /* ignore */ }
    });

    socket.on("webrtc:answer", async (msg: any) => {
      try {
        if (pcRef.current && pcRef.current.signalingState !== "stable") {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          await flushIce(pcRef.current);
        }
      } catch { /* ignore */ }
    });

    socket.on("webrtc:ice", async (msg: any) => {
      try {
        if (!msg.candidate) return;
        const pc = pcRef.current;
        if (!pc || !pc.remoteDescription) {
          iceQueueRef.current.push(msg.candidate);
          return;
        }
        await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
      } catch { /* ignore */ }
    });

    socket.on("interview:media-state", (msg: any) => {
      setPeerMedia({ cam: !!msg.cam, mic: !!msg.mic, sharing: !!msg.sharing });
      setPeerConnected(true);
    });
    socket.on("interview:hand", (msg: any) => setPeerHand(!!msg?.raised));
    socket.on("interview:chat", (m: InterviewChatMsg) => {
      if (!panelOpenRef.current || panelTabRef.current !== "chat") setUnreadChat(c => c + 1);
      setMessages(prev => (prev.some(x => x.id === m.id) ? prev : [...prev, m]));
    });
    socket.on("interview:updated", (patch: any) => setData((prev: any) => prev ? ({ ...prev, interview: { ...prev.interview, ...patch } }) : prev));
    socket.on("interview:completed", () => { stopEverything(); setDone("completed"); });

    return () => {
      alive = false;
      try { pcRef.current?.close(); } catch { /* ignore */ }
      pcRef.current = null;
      iceQueueRef.current = [];
      socket.disconnect();
      socketRef.current = null;
    };
  }, [joined, interviewId, role, done, stopEverything]);

  useLiveCamBroadcast({
    enabled: !!(joined && role === "candidate" && camOn && !done),
    kind: "interview",
    sessionId: interviewId,
    streamRef: localStreamRef,
  });

  const handleJoinRoom = async () => {
    setJoining(true);
    setErr("");
    try {
      let stream = lobbyStreamRef.current;
      lobbyStreamRef.current = null;
      setLobbyStream(null);
      if (!stream) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 854, max: 960 }, height: { ideal: 480, max: 540 }, facingMode: "user" },
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false }).catch(() => null);
        }
      }
      stream?.getVideoTracks().forEach(t => { t.enabled = camOnRef.current; });
      stream?.getAudioTracks().forEach(t => { t.enabled = micOnRef.current; });
      localStreamRef.current = stream;
      const r = await send(`/interviews/${interviewId}/join`, { consent: true });
      if (r.deadlineAt) setDeadlineAt(new Date(r.deadlineAt).getTime());
      if (r.serverNow) setOffset(r.serverNow - Date.now());
      setJoined(true);
    } catch (e: any) {
      setErr(e?.message || "Failed to join interview call");
    } finally {
      setJoining(false);
    }
  };

  const toggleMic = () => {
    const next = !micOn;
    (joined ? localStreamRef.current : lobbyStreamRef.current)?.getAudioTracks().forEach(t => { t.enabled = next; });
    micOnRef.current = next;
    setMicOn(next);
    if (joined) {
      socketRef.current?.emit("interview:media-state", { interviewId, cam: camOnRef.current, mic: next, sharing: sharingRef.current });
    }
  };

  const toggleCam = () => {
    const next = !camOn;
    (joined ? localStreamRef.current : lobbyStreamRef.current)?.getVideoTracks().forEach(t => { t.enabled = next; });
    camOnRef.current = next;
    setCamOn(next);
    if (joined) {
      socketRef.current?.emit("interview:media-state", { interviewId, cam: next, mic: micOnRef.current, sharing: sharingRef.current });
    }
  };

  const toggleHand = () => {
    const next = !handRaised;
    setHandRaised(next);
    socketRef.current?.emit("interview:hand", { interviewId, raised: next });
  };

  const swapVideoTrack = async (newTrack: MediaStreamTrack | null, ownerStream: MediaStream | null) => {
    const pc = pcRef.current;
    if (!pc) return;
    if (newTrack && sharingRef.current) {
      try { (newTrack as any).contentHint = "detail"; } catch { /* ignore */ }
    }
    const videoTransceivers = pc.getTransceivers().filter(
      t => t.receiver.track?.kind === "video" || t.sender.track?.kind === "video"
    );
    const videoT = videoTransceivers.find(t => t.mid !== null) ?? videoTransceivers[0];
    const sender = videoT?.sender ?? pc.getSenders().find(s => s.track?.kind === "video");
    if (sender) {
      if (videoT && newTrack && videoT.direction !== "sendrecv") {
        try { videoT.direction = "sendrecv"; } catch { /* ignore */ }
      }
      await sender.replaceTrack(newTrack).catch(() => {});
    } else if (newTrack && ownerStream) {
      pc.addTrack(newTrack, ownerStream);
    }
    if (pc.signalingState === "stable") {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socketRef.current?.emit("webrtc:offer", { interviewId, sdp: offer });
      } catch {
        renegotiatePendingRef.current = true;
      }
    } else {
      renegotiatePendingRef.current = true;
    }
  };

  const toggleScreenShare = async () => {
    if (sharing) {
      screenStreamRef.current?.getTracks().forEach(t => t.stop());
      screenStreamRef.current = null;
      const camTrack = localStreamRef.current?.getVideoTracks()?.[0] ?? null;
      sharingRef.current = false;
      setSharing(false);
      await swapVideoTrack(camTrack, localStreamRef.current);
      socketRef.current?.emit("interview:media-state", { interviewId, cam: camOnRef.current, mic: micOnRef.current, sharing: false });
      return;
    }
    try {
      const ds = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 }, frameRate: { ideal: 15, max: 20 } },
      });
      screenStreamRef.current = ds;
      const screenTrack = ds.getVideoTracks()[0];
      sharingRef.current = true;
      setSharing(true);
      await swapVideoTrack(screenTrack, ds);
      screenTrack.onended = () => {
        sharingRef.current = false;
        setSharing(false);
        const camTrack = localStreamRef.current?.getVideoTracks()?.[0] ?? null;
        void swapVideoTrack(camTrack, localStreamRef.current);
        socketRef.current?.emit("interview:media-state", { interviewId, cam: camOnRef.current, mic: micOnRef.current, sharing: false });
      };
      socketRef.current?.emit("interview:media-state", { interviewId, cam: camOnRef.current, mic: micOnRef.current, sharing: true });
    } catch { /* cancelled */ }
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

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim() || !socketRef.current) return;
    socketRef.current.emit("interview:chat", { interviewId, text: chatText.trim() });
    setChatText("");
  };

  const verifyIdentity = async (verified: boolean) => {
    try {
      await send(`/interviews/${interviewId}/identity`, { verified });
      setData((prev: any) => prev ? ({ ...prev, interview: { ...prev.interview, identityVerified: verified } }) : prev);
      toast.success(verified ? "Candidate identity verified" : "Verification cleared");
    } catch (e: any) { toast.error("Failed", e.message); }
  };

  const saveEvaluation = async (completeAfter = false) => {
    try {
      if (completeAfter) {
        await send(`/interviews/${interviewId}/complete`, { feedback, rating: Number(rating), recommendation });
        setConfirmEnd(false);
        stopEverything();
        toast.success("Interview completed & evaluation saved");
        setDone("completed");
      } else {
        await send(`/interviews/${interviewId}/evaluate`, { feedback, rating: Number(rating), recommendation }, "PATCH");
        toast.success("Evaluation notes saved");
      }
    } catch (e: any) {
      toast.error("Save failed", e.message);
    }
  };

  if (err && !data) {
    return (
      <div className="grid min-h-screen place-items-center bg-[#202124] p-4 text-white">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#292a2d] p-6 space-y-4 text-center shadow-2xl">
          <h2 className="text-lg font-medium text-red-400">{err}</h2>
          <button
            type="button"
            className="w-full rounded-full bg-[#8ab4f8] py-2.5 text-sm font-medium text-[#202124] hover:bg-[#aecbfa]"
            onClick={() => nav("/")}
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  if (done) {
    const terminated = done === "terminated";
    return (
      <div className="grid min-h-screen place-items-center bg-[#202124] p-4 text-[#e8eaed]">
        <div className={`w-full max-w-md rounded-2xl border bg-[#292a2d] p-6 space-y-4 text-center shadow-2xl ${terminated ? "border-red-500/60" : "border-white/10"}`}>
          <div className={`mx-auto grid h-14 w-14 place-items-center rounded-full ${terminated ? "bg-red-500/20 text-red-400" : "bg-emerald-500/20 text-emerald-400"}`}>
            {terminated ? <ShieldAlert size={28} /> : <CheckCircle2 size={28} />}
          </div>
          <h2 className="text-xl font-normal text-white">
            {terminated ? (termReason || "Terminated – Policy Violation") : "You left the meeting"}
          </h2>
          <p className="text-xs text-[#9aa0a6]">
            {terminated
              ? "This interview session was ended and recorded. Re-entry is blocked."
              : "The virtual interview session has ended and evaluation notes were saved. No audio or video was recorded."}
          </p>
          <button
            type="button"
            className="w-full rounded-full bg-[#8ab4f8] py-2.5 text-sm font-medium text-[#202124] hover:bg-[#aecbfa]"
            onClick={() => nav("/")}
          >
            Return to dashboard
          </button>
        </div>
      </div>
    );
  }

  if (!iv) {
    return (
      <div className="grid min-h-screen place-items-center bg-[#202124]">
        <div className="h-9 w-9 animate-spin rounded-full border-4 border-[#8ab4f8] border-t-transparent" />
      </div>
    );
  }

  const shareUrl = `${window.location.origin}/interview/${interviewId}`;
  const selfName = role === "candidate" ? (iv.candidate?.name || "You") : (iv.interviewer?.name || "Interviewer");
  const remoteName = role === "candidate" ? (iv.interviewer?.name || "Interviewer") : (iv.candidate?.name || "Candidate");

  if (!joined) {
    return (
      <MeetLobby
        badge={role === "candidate" ? "Virtual Interview · Candidate" : "Virtual Interview · Interviewer"}
        title={iv.title}
        stream={lobbyStream}
        micOn={micOn}
        camOn={camOn}
        onToggleMic={toggleMic}
        onToggleCam={toggleCam}
        onRetryMedia={() => void acquirePreviewMedia()}
        mediaError={err}
        primaryLabel={role === "interviewer" ? "Join interview" : "Join now"}
        busy={joining}
        onJoin={handleJoinRoom}
        onBack={() => { stopEverything(); nav("/"); }}
        onCopyLink={() => { navigator.clipboard.writeText(shareUrl); toast.success("Interview link copied", shareUrl); }}
        userLabel={selfName}
        metaRows={[
          { label: "Candidate", value: `${iv.candidate?.name || "-"}${iv.candidate?.rollNo ? ` (${iv.candidate.rollNo})` : ""}` },
          { label: "Interviewer", value: iv.interviewer?.name || "-" },
          { label: "Duration", value: `${iv.durationMin} minutes` },
          { label: "Room Code", value: iv.roomCode || "-" },
        ]}
        notice={
          <div className="rounded-xl border border-white/10 bg-[#3c4043]/40 px-3.5 py-2.5 text-xs text-[#9aa0a6]">
            Encrypted peer-to-peer WebRTC call. No audio, video, or screen recording is stored.
          </div>
        }
      />
    );
  }

  const remaining = deadlineAt ? Math.max(0, Math.floor((deadlineAt - (now + offset)) / 1000)) : iv.durationMin * 60;
  const remainingLabel = fmtMeetClockSec(remaining);
  const toggleSidePanel = (tab: "chat" | "participants" | "details" | "eval") => {
    if (panelOpen && panelTab === tab) {
      setPanelOpen(false);
    } else {
      setPanelTab(tab);
      setPanelOpen(true);
    }
  };

  const kickRemotePlay = () => {
    const el = remoteVideoRef.current;
    if (!el) return;
    el.play().catch(() => {
      el.muted = true;
      setAutoplayMuted(true);
      el.play().catch(() => {});
    });
  };

  const showRemoteVideo = !!remoteStream && (peerMedia.cam || !!peerMedia.sharing);

  const renderSelfTile = (pip: boolean) => (
    <div
      className={
        pip
          ? "overflow-hidden rounded-2xl border border-white/20 bg-[#3c4043] shadow-2xl aspect-video w-32 sm:w-48 md:w-56 relative"
          : "relative h-28 w-44 lg:h-auto lg:w-full aspect-video shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-[#3c4043]"
      }
    >
      <video ref={localVideoRef} autoPlay muted playsInline className="h-full w-full -scale-x-100 object-cover" />
      {(!camOn || !localStreamRef.current) && (
        <div className="absolute inset-0 grid place-items-center bg-[#3c4043]">
          <div className={`grid place-items-center rounded-full bg-[#8ab4f8]/25 font-medium text-[#8ab4f8] ring-2 ring-[#8ab4f8]/30 ${pip ? "h-10 w-10 text-sm" : "h-12 w-12 text-base"}`}>
            {selfName.slice(0, 2).toUpperCase()}
          </div>
        </div>
      )}
      {handRaised && (
        <div className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-[#8ab4f8] px-2 py-0.5 text-[10px] font-semibold text-[#202124]">
          <Hand size={11} />
        </div>
      )}
      <div className="absolute bottom-2 left-2.5 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] text-[#e8eaed] backdrop-blur-sm max-w-[88%]">
        <span className="truncate font-medium">{pip ? "You" : `${selfName} (You)`}</span>
        {!micOn && <MicOff size={11} className="shrink-0 text-[#ea4335]" />}
      </div>
    </div>
  );

  const renderRemoteTile = (compact = false) => (
    <div className={`relative overflow-hidden rounded-2xl border border-white/10 bg-[#3c4043] ${compact ? "h-28 w-44 lg:h-auto lg:w-full aspect-video shrink-0" : "h-full w-full"}`}>
      <video
        ref={remoteVideoRef}
        autoPlay
        playsInline
        onLoadedMetadata={kickRemotePlay}
        onResize={kickRemotePlay}
        className={`h-full w-full ${peerMedia.sharing ? "object-contain bg-black" : "object-cover"}`}
      />
      {(!peerConnected || !showRemoteVideo) && (
        <div className="absolute inset-0 grid place-items-center bg-[#3c4043] p-4 text-center">
          {!peerConnected ? (
            <div className="space-y-2.5">
              <Wifi size={compact ? 22 : 34} className="mx-auto animate-pulse text-[#8ab4f8]" />
              <div className="text-sm text-[#e8eaed]">Waiting for {remoteName}…</div>
              {!compact && (
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-[#9aa0a6]">
                  <span>Room: <span className="font-mono text-[#e8eaed]">{iv.roomCode}</span></span>
                  <button
                    type="button"
                    onClick={() => { navigator.clipboard.writeText(shareUrl); toast.success("Invite link copied", shareUrl); }}
                    className="inline-flex items-center gap-1 rounded-full bg-[#8ab4f8]/20 px-2.5 py-1 text-[#8ab4f8] hover:bg-[#8ab4f8]/30"
                  >
                    <Copy size={11} /> Copy link
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className={`grid place-items-center rounded-full bg-[#8ab4f8]/25 font-medium text-[#8ab4f8] ring-2 ring-[#8ab4f8]/30 ${compact ? "h-12 w-12 text-base" : "h-20 w-20 text-2xl"}`}>
              {remoteName.slice(0, 2).toUpperCase()}
            </div>
          )}
        </div>
      )}
      {peerMedia.sharing && (
        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-[#202124]/85 px-3 py-1 text-[11px] font-medium text-[#8ab4f8] backdrop-blur-md shadow">
          <MonitorUp size={12} /> {remoteName} is presenting
        </div>
      )}
      {autoplayMuted && (
        <button
          type="button"
          onClick={() => {
            if (remoteVideoRef.current) {
              remoteVideoRef.current.muted = false;
              remoteVideoRef.current.play().catch(() => {});
            }
            setAutoplayMuted(false);
          }}
          className="absolute right-3 bottom-3 z-20 rounded-full bg-[#8ab4f8] px-3 py-1 text-[11px] font-medium text-[#202124] shadow-lg hover:bg-[#aecbfa]"
        >
          Tap to Unmute
        </button>
      )}
      {peerHand && (
        <div className="absolute right-3 top-3 flex items-center gap-1 rounded-full bg-[#8ab4f8] px-2.5 py-0.5 text-[11px] font-semibold text-[#202124] shadow">
          <Hand size={12} /> Hand
        </div>
      )}
      <div className="absolute bottom-2.5 left-3 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-xs text-[#e8eaed] backdrop-blur-sm max-w-[85%]">
        <span className="truncate font-medium">{remoteName}</span>
        {iv.identityVerified && role === "interviewer" && (
          <span className="rounded-full bg-emerald-500/25 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">ID Verified</span>
        )}
        {!peerMedia.mic && <MicOff size={12} className="shrink-0 text-[#ea4335]" />}
      </div>
    </div>
  );

  return (
    <div ref={rootRef} className="flex h-[100dvh] flex-col overflow-hidden bg-[#202124] text-[#e8eaed]">
      <MeetMobileHeader
        title={iv.title}
        subtitle={`${remoteName} · ${peerConnected ? "Connected" : "Waiting"}`}
        timerLabel={remainingLabel}
        peopleCount={peerConnected ? 2 : 1}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
        onCopyLink={() => { navigator.clipboard.writeText(shareUrl); toast.success("Link copied", shareUrl); }}
        onOpenPeople={() => toggleSidePanel("participants")}
        extraBadge={iv.identityVerified ? <StatusBadge label="ID Verified" tone="indigo" /> : undefined}
      />

      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* Main Google Meet Video Stage */}
        <div className="flex flex-1 flex-col min-w-0 p-2.5 sm:p-4 overflow-hidden">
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
                {renderSelfTile(false)}
                {renderRemoteTile(true)}
              </div>
            </div>
          ) : (
            <div className="relative h-full w-full">
              {renderRemoteTile(false)}
              <div className="absolute bottom-3 right-3 z-10">
                {renderSelfTile(true)}
              </div>
            </div>
          )}
        </div>

        {/* Google Meet Floating Right Side Drawer */}
        {panelOpen && (
          <MeetSideDrawer
            title={
              panelTab === "chat"
                ? "In-call messages"
                : panelTab === "participants"
                  ? `People (${peerConnected ? 2 : 1})`
                  : panelTab === "eval"
                    ? (role === "interviewer" ? "Interview Evaluation" : "Guidelines")
                    : "Meeting details"
            }
            onClose={() => setPanelOpen(false)}
          >
            <div className="flex items-center gap-1 border-b border-white/10 px-2.5 py-2">
              {([
                ["chat", `Chat (${messages.length})`],
                ["participants", "People"],
                ["eval", role === "interviewer" ? "Evaluate" : "Guide"],
                ["details", "Info"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setPanelTab(k)}
                  className={`flex-1 rounded-full py-1.5 text-[11px] font-medium transition ${
                    panelTab === k ? "bg-[#8ab4f8]/20 text-[#8ab4f8]" : "text-[#9aa0a6] hover:text-white"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {panelTab === "chat" ? (
              <>
                <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
                  {!messages.length ? (
                    <p className="py-10 text-center text-xs text-[#9aa0a6]">Messages sent here are visible to everyone in the interview.</p>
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
                  <button type="submit" className="grid h-9 w-9 place-items-center rounded-full bg-[#8ab4f8] text-[#202124] hover:bg-[#aecbfa]">
                    <Send size={14} />
                  </button>
                </form>
              </>
            ) : panelTab === "participants" ? (
              <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between rounded-xl bg-[#3c4043]/60 px-3 py-2.5">
                  <span className="font-medium text-white">{selfName} (You)</span>
                  <div className="flex items-center gap-1.5 text-[#9aa0a6]">
                    {handRaised && <Hand size={12} className="text-[#8ab4f8]" />}
                    {!micOn && <MicOff size={12} className="text-[#ea4335]" />}
                    {!camOn && <CameraOff size={12} />}
                  </div>
                </div>
                {peerConnected && (
                  <div className="flex items-center justify-between rounded-xl bg-[#3c4043]/40 px-3 py-2.5">
                    <span className="font-medium text-[#e8eaed]">{remoteName}</span>
                    <div className="flex items-center gap-1.5 text-[#9aa0a6]">
                      {peerHand && <Hand size={12} className="text-[#8ab4f8]" />}
                      {!peerMedia.mic && <MicOff size={12} className="text-[#ea4335]" />}
                      {!peerMedia.cam && <CameraOff size={12} />}
                    </div>
                  </div>
                )}
              </div>
            ) : panelTab === "eval" ? (
              <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
                {role === "interviewer" ? (
                  <>
                    <div className="flex items-center justify-between rounded-xl bg-[#3c4043]/50 p-3">
                      <div>
                        <div className="font-medium text-white">{iv.candidate?.name}</div>
                        <div className="text-[#9aa0a6]">{iv.candidate?.email}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => verifyIdentity(!iv.identityVerified)}
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-medium transition ${
                          iv.identityVerified ? "bg-emerald-500/20 text-emerald-300" : "bg-[#8ab4f8]/20 text-[#8ab4f8]"
                        }`}
                      >
                        <UserCheck size={13} />
                        {iv.identityVerified ? "ID Verified" : "Verify ID"}
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-[#9aa0a6]">Checklist</div>
                      {DEFAULT_QUESTIONS.map((qText, idx) => (
                        <label key={idx} className="flex cursor-pointer items-start gap-2 rounded-xl bg-[#3c4043]/40 p-2.5 text-[#e8eaed]">
                          <input
                            type="checkbox"
                            className="mt-0.5 accent-[#8ab4f8]"
                            checked={!!checkedQs[idx]}
                            onChange={e => setCheckedQs(p => ({ ...p, [idx]: e.target.checked }))}
                          />
                          <span className={checkedQs[idx] ? "line-through text-[#9aa0a6]" : ""}>{qText}</span>
                        </label>
                      ))}
                    </div>

                    <div>
                      <label className="mb-1 block font-medium text-[#e8eaed]">Recommendation</label>
                      <select
                        className="w-full rounded-xl border border-white/15 bg-[#3c4043] px-3 py-2 text-white focus:outline-none focus:border-[#8ab4f8]"
                        value={recommendation}
                        onChange={e => setRecommendation(e.target.value)}
                      >
                        <option value="pending">Pending Decision</option>
                        <option value="strong_hire">Strong Hire</option>
                        <option value="hire">Hire</option>
                        <option value="hold">Hold</option>
                        <option value="no_hire">No Hire</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block font-medium text-[#e8eaed]">Score Rating ({rating} / 5)</label>
                      <input type="range" min={1} max={5} value={rating} onChange={e => setRating(Number(e.target.value))} className="w-full accent-[#8ab4f8]" />
                    </div>

                    <div>
                      <label className="mb-1 block font-medium text-[#e8eaed]">Feedback &amp; Criteria Notes</label>
                      <textarea
                        className="h-28 w-full rounded-xl border border-white/15 bg-[#3c4043] px-3 py-2 text-white placeholder-[#9aa0a6] focus:outline-none focus:border-[#8ab4f8]"
                        placeholder="Technical depth, problem solving, communication…"
                        value={feedback}
                        onChange={e => setFeedback(e.target.value)}
                      />
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => saveEvaluation(false)}
                        className="flex-1 rounded-full border border-white/20 py-2 font-medium text-[#8ab4f8] hover:bg-white/5"
                      >
                        Save Notes
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmEnd(true)}
                        className="flex-1 rounded-full bg-[#8ab4f8] py-2 font-medium text-[#202124] hover:bg-[#aecbfa]"
                      >
                        Complete
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="rounded-xl bg-[#3c4043]/50 p-3.5 space-y-2 text-[#e8eaed]">
                    <div className="font-medium text-white">Interview Session Guidelines</div>
                    <ul className="list-disc pl-4 space-y-1.5 text-[#9aa0a6]">
                      <li>Keep your camera and microphone unmuted when speaking.</li>
                      <li>No video, audio, or screen recording is stored by the platform.</li>
                    </ul>
                  </div>
                )}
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
                  <div><span className="text-[#9aa0a6]">Interview:</span> <b className="text-white">{iv.title}</b></div>
                  <div><span className="text-[#9aa0a6]">Candidate:</span> <b>{iv.candidate?.name}</b></div>
                  <div><span className="text-[#9aa0a6]">Interviewer:</span> <b>{iv.interviewer?.name}</b></div>
                  <div><span className="text-[#9aa0a6]">Room Code:</span> <span className="font-mono text-[#e8eaed]">{iv.roomCode}</span></div>
                </div>
              </div>
            )}
          </MeetSideDrawer>
        )}
      </div>

      <MeetBottomBar
        title={iv.title}
        timerLabel={remainingLabel}
        extraLeft={
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${peerConnected ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-200"}`}>
            {peerConnected ? "Connected" : "Waiting"}
          </span>
        }
        micOn={micOn}
        camOn={camOn}
        handRaised={handRaised}
        sharing={sharing}
        canShare
        onToggleMic={toggleMic}
        onToggleCam={toggleCam}
        onToggleHand={toggleHand}
        onToggleShare={toggleScreenShare}
        onHangup={() => {
          if (role === "interviewer") {
            setConfirmEnd(true);
          } else {
            stopEverything();
            nav("/");
          }
        }}
        hangupLabel={role === "interviewer" ? "End" : "Leave"}
        hangupTitle={role === "interviewer" ? "End & evaluate interview" : "Leave interview"}
        peopleCount={peerConnected ? 2 : 1}
        unreadChat={unreadChat}
        activePanel={panelOpen ? panelTab : ""}
        onTogglePanel={toggleSidePanel}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
        extraRightButtons={role === "interviewer" ? (
          <button
            type="button"
            onClick={() => toggleSidePanel("eval")}
            title="Evaluation notes"
            className={`grid h-11 w-11 sm:h-12 sm:w-12 place-items-center rounded-full transition ${
              panelOpen && panelTab === "eval" ? "bg-[#8ab4f8] text-[#202124]" : "bg-[#3c4043] text-white hover:bg-[#4c5156]"
            }`}
          >
            <ClipboardCheck size={18} />
          </button>
        ) : undefined}
      />

      <ConfirmationDialog
        open={confirmEnd}
        variant="confirm"
        title="Complete & end virtual interview?"
        description="Your rating, recommendation, and feedback notes will be saved permanently."
        confirmLabel="Complete Interview"
        onConfirm={() => saveEvaluation(true)}
        onCancel={() => setConfirmEnd(false)}
      />
    </div>
  );
}
