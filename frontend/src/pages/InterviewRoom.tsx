import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { io, Socket } from "socket.io-client";
import {
  Camera, CameraOff, CheckCircle2, Clock, Mic, MicOff,
  PanelRightClose, PanelRightOpen, PhoneOff, ShieldAlert,
  UserCheck, Video, Wifi,
} from "lucide-react";
import { get, send } from "../lib/api";
import { MediaConsentCheck } from "../components/MediaConsentCheck";
import { ConfirmationDialog, StatusBadge, useToast } from "../components/ui";
import { useLiveCamBroadcast } from "../lib/useLiveCamBroadcast";

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

const DEFAULT_QUESTIONS = [
  "Walk through your background and strongest technical project.",
  "How do you approach debugging a slow database query or API bottleneck?",
  "Design & complexity discussion on a problem of your choice.",
  "Team collaboration & conflict resolution scenario.",
];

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
  const [peerMedia, setPeerMedia] = useState<{ cam: boolean; mic: boolean }>({ cam: true, mic: true });
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [offset, setOffset] = useState(0);
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null);

  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTab, setPanelTab] = useState<"profile" | "eval">("profile");
  const [checkedQs, setCheckedQs] = useState<Record<number, boolean>>({});
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [candProfile, setCandProfile] = useState<any>(null);

  const [feedback, setFeedback] = useState("");
  const [rating, setRating] = useState(4);
  const [recommendation, setRecommendation] = useState("pending");

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const role: "candidate" | "interviewer" = data?.role ?? "candidate";
  const iv = data?.interview;

  const stopEverything = useCallback(() => {
    try { pcRef.current?.close(); } catch { /* ignore */ }
    pcRef.current = null;
    try { socketRef.current?.disconnect(); } catch { /* ignore */ }
    socketRef.current = null;
    localStreamRef.current?.getTracks().forEach(t => t.stop());
    localStreamRef.current = null;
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
        setTermReason(res.interview.terminationReason || (res.interview.mobileDetected ? "Terminated – Mobile Phone Detected" : "Terminated"));
        setDone("terminated");
      } else if (res.interview?.status === "completed") {
        setDone("completed");
      }
      if (res.role === "interviewer" && res.interview?.candidate?._id) {
        get("/placements/profiles").then((list: any[]) => {
          const match = list.find(p => String(p.student?._id ?? p.student) === String(res.interview.candidate._id));
          if (match) setCandProfile(match);
        }).catch(() => {});
      }
    } catch (e: any) {
      setErr(e.message);
    }
  }, [interviewId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => () => stopEverything(), [stopEverything]);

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

  useEffect(() => { attachLocalPreview(); }, [joined, camOn, attachLocalPreview]);

  useEffect(() => {
    if (!joined || !interviewId || done) return;
    let alive = true;
    const socket = io({ withCredentials: true });
    socketRef.current = socket;

    const createPc = () => {
      if (pcRef.current) return pcRef.current;
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      pcRef.current = pc;
      localStreamRef.current?.getTracks().forEach(track => {
        if (localStreamRef.current) pc.addTrack(track, localStreamRef.current);
      });
      pc.ontrack = ev => {
        if (remoteVideoRef.current && ev.streams[0]) {
          remoteVideoRef.current.srcObject = ev.streams[0];
          remoteVideoRef.current.play().catch(() => {});
        }
        setPeerConnected(true);
      };
      pc.onicecandidate = ev => {
        if (ev.candidate) socket.emit("webrtc:ice", { interviewId, candidate: ev.candidate });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") setPeerConnected(true);
        if (["disconnected", "failed", "closed"].includes(pc.connectionState)) setPeerConnected(false);
      };
      return pc;
    };

    const makeOffer = async () => {
      if (role !== "interviewer") return;
      const pc = createPc();
      if (pc.signalingState !== "stable") return;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("webrtc:offer", { interviewId, sdp: offer });
    };

    socket.on("connect", () => {
      socket.emit("interview:join", interviewId, (resp: any) => {
        if (!alive || !resp?.ok) return;
        createPc();
        socket.emit("webrtc:ready", { interviewId, role });
        socket.emit("interview:media-state", { interviewId, cam: camOn, mic: micOn });
      });
    });

    socket.on("interview:peer-joined", () => {
      if (role === "interviewer") makeOffer().catch(() => {});
      socket.emit("interview:media-state", { interviewId, cam: camOn, mic: micOn });
    });

    socket.on("webrtc:ready", () => {
      if (role === "interviewer") makeOffer().catch(() => {});
    });

    socket.on("webrtc:offer", async (msg: any) => {
      try {
        const pc = createPc();
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        socket.emit("webrtc:answer", { interviewId, sdp: ans });
      } catch { /* ignore */ }
    });

    socket.on("webrtc:answer", async (msg: any) => {
      try {
        if (pcRef.current && pcRef.current.signalingState !== "stable") {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        }
      } catch { /* ignore */ }
    });

    socket.on("webrtc:ice", async (msg: any) => {
      try {
        if (pcRef.current && msg.candidate) {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(msg.candidate));
        }
      } catch { /* ignore */ }
    });

    socket.on("interview:media-state", (msg: any) => setPeerMedia({ cam: !!msg.cam, mic: !!msg.mic }));
    socket.on("interview:updated", (patch: any) => setData((prev: any) => prev ? ({ ...prev, interview: { ...prev.interview, ...patch } }) : prev));
    socket.on("interview:completed", () => { stopEverything(); setDone("completed"); });

    return () => {
      alive = false;
      try { pcRef.current?.close(); } catch { /* ignore */ }
      pcRef.current = null;
      socket.disconnect();
      socketRef.current = null;
    };
  }, [joined, interviewId, role, done, stopEverything]); // eslint-disable-line

  useLiveCamBroadcast({
    enabled: !!(joined && role === "candidate" && camOn && !done),
    kind: "interview",
    sessionId: interviewId,
    streamRef: localStreamRef,
  });

  const startAsInterviewer = async () => {
    setJoining(true);
    setErr("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: true,
      });
      localStreamRef.current = stream;
      const r = await send(`/interviews/${interviewId}/join`, { consent: true });
      if (r.deadlineAt) setDeadlineAt(new Date(r.deadlineAt).getTime());
      if (r.serverNow) setOffset(r.serverNow - Date.now());
      setJoined(true);
    } catch (e: any) {
      setErr(e?.message || "Could not access camera/microphone or join interview");
    } finally {
      setJoining(false);
    }
  };

  const confirmCandidateJoin = async (stream: MediaStream | null) => {
    setJoining(true);
    setErr("");
    try {
      localStreamRef.current = stream;
      const r = await send(`/interviews/${interviewId}/join`, { consent: true });
      if (r.deadlineAt) setDeadlineAt(new Date(r.deadlineAt).getTime());
      if (r.serverNow) setOffset(r.serverNow - Date.now());
      setJoined(true);
    } catch (e: any) {
      stream?.getTracks().forEach(t => t.stop());
      setErr(e?.message || "Failed to join virtual interview");
    } finally {
      setJoining(false);
    }
  };

  const toggleMic = () => {
    const next = !micOn;
    localStreamRef.current?.getAudioTracks().forEach(t => { t.enabled = next; });
    setMicOn(next);
    socketRef.current?.emit("interview:media-state", { interviewId, cam: camOn, mic: next });
  };

  const toggleCam = () => {
    const next = !camOn;
    localStreamRef.current?.getVideoTracks().forEach(t => { t.enabled = next; });
    setCamOn(next);
    socketRef.current?.emit("interview:media-state", { interviewId, cam: next, mic: micOn });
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
      <div className="grid min-h-screen place-items-center bg-[#0B1120] p-4 text-white">
        <div className="card max-w-md space-y-3 text-center text-slate-900 dark:text-white">
          <h2 className="text-lg font-semibold text-red-600">{err}</h2>
          <button className="btn w-full" onClick={() => nav("/")}>Back to Dashboard</button>
        </div>
      </div>
    );
  }

  if (done) {
    const terminated = done === "terminated";
    return (
      <div className="grid min-h-screen place-items-center bg-[#0B1120] p-4">
        <div className={`animate-scale-in card max-w-md space-y-4 text-center shadow-2xl ${terminated ? "border-2 border-red-500" : ""}`}>
          <div className={`mx-auto grid h-14 w-14 place-items-center rounded-2xl ${terminated ? "bg-red-100 text-red-600" : "bg-emerald-100 text-emerald-600"}`}>
            {terminated ? <ShieldAlert size={28} /> : <CheckCircle2 size={28} />}
          </div>
          <h2 className={`text-xl font-bold ${terminated ? "text-red-600" : "text-slate-900 dark:text-white"}`}>
            {terminated ? (termReason || "Terminated – Policy Violation") : "Virtual Interview Completed"}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {terminated
              ? "This interview session was terminated due to a violation of guidelines and permanently recorded. Re-entry is blocked."
              : "The interview session has ended and evaluation notes were saved. No audio or video was recorded."}
          </p>
          <button className="btn w-full" onClick={() => nav("/")}>Return to Dashboard</button>
        </div>
      </div>
    );
  }

  if (!iv) return <div className="grid min-h-screen place-items-center bg-[#0B1120]"><div className="h-9 w-9 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent" /></div>;

  if (!joined) {
    if (role === "candidate") {
      return (
        <MediaConsentCheck
          mode="interview"
          title={iv.title}
          requireCamera
          requireMic
          busy={joining}
          error={err}
          onConfirm={confirmCandidateJoin}
          onCancel={() => { stopEverything(); nav("/"); }}
        />
      );
    }

    return (
      <div className="grid min-h-screen place-items-center bg-[#0B1120] p-4">
        <div className="animate-scale-in card w-full max-w-lg space-y-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-2xl bg-indigo-600 text-white">
              <Video size={22} />
            </div>
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">Interviewer Green Room</span>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">{iv.title}</h2>
            </div>
          </div>
          <div className="space-y-1.5 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 text-sm dark:border-slate-800 dark:bg-slate-950/50">
            <div><span className="text-slate-500">Candidate:</span> <b>{iv.candidate?.name}</b> {iv.candidate?.rollNo ? `(${iv.candidate.rollNo})` : ""}</div>
            <div><span className="text-slate-500">Duration:</span> <b>{iv.durationMin} minutes</b></div>
            <div><span className="text-slate-500">Room Code:</span> <span className="font-mono font-semibold">{iv.roomCode}</span></div>
            <div className="pt-1 text-xs text-slate-500">Encrypted peer-to-peer WebRTC audio &amp; video. Zero audio, video, or screen recording.</div>
          </div>
          {err && <div className="rounded-xl bg-red-50 p-3 text-xs font-medium text-red-700">{err}</div>}
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => nav("/")}>Cancel</button>
            <button className="btn" disabled={joining} onClick={startAsInterviewer}>
              {joining ? "Connecting camera & mic…" : "Join Interview Studio"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const remaining = deadlineAt ? Math.max(0, Math.floor((deadlineAt - (now + offset)) / 1000)) : iv.durationMin * 60;
  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0B1120] text-white">
      {/* Top Studio Bar */}
      <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#111827] px-5 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-600/20 text-indigo-400">
            <Video size={18} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-semibold">
              <span className="truncate">{iv.title}</span>
              <StatusBadge label={peerConnected ? "Connected" : "Waiting for peer"} tone={peerConnected ? "success" : "warning"} />
              {iv.identityVerified && <StatusBadge label="ID Verified" tone="indigo" />}
            </div>
            <div className="truncate text-xs text-slate-400">
              User: {iv.candidate?.name} {iv.candidate?.rollNo ? `(${iv.candidate.rollNo})` : ""} · Interviewer: {iv.interviewer?.name} · No Recording
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <div className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-mono text-sm font-bold ${remaining < 180 ? "bg-red-950 text-red-300" : "bg-slate-800 text-slate-100"}`}>
            <Clock size={14} /> {mm}:{ss}
          </div>
          <button
            type="button"
            onClick={() => setPanelOpen(o => !o)}
            className="rounded-xl border border-slate-700 bg-slate-800/80 p-2 text-slate-200 hover:bg-slate-700"
            title="Toggle side panel"
          >
            {panelOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
          </button>
          <button
            type="button"
            onClick={() => { stopEverything(); nav("/"); }}
            className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Leave
          </button>
        </div>
      </header>

      {/* Main Video Stage + Collapsible Right Sidebar */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex flex-1 flex-col justify-between p-4 md:p-6">
          <div className="relative flex-1 min-h-0 grid gap-4 md:grid-cols-5">
            {/* Large Primary Remote Feed */}
            <div className="relative overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 md:col-span-3 lg:col-span-3">
              <video ref={remoteVideoRef} autoPlay playsInline className="h-full w-full object-cover" />
              {!peerConnected && (
                <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-slate-400">
                  <div className="space-y-2">
                    <Wifi size={32} className="mx-auto animate-pulse text-indigo-400 opacity-75" />
                    <div>Waiting for {role === "candidate" ? "interviewer" : "candidate"} to connect…</div>
                    <div className="text-xs text-slate-500">Share Room Code: <span className="font-mono text-slate-300">{iv.roomCode}</span></div>
                  </div>
                </div>
              )}
              <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-xl bg-black/70 px-3 py-1.5 text-xs backdrop-blur-sm">
                <span className="font-semibold">{role === "candidate" ? iv.interviewer?.name : iv.candidate?.name}</span>
                {!peerMedia.mic && <span className="text-red-400">Muted</span>}
                {!peerMedia.cam && <span className="text-amber-300">Camera off</span>}
              </div>
            </div>

            {/* Secondary Self Video + Candidate Info */}
            <div className="flex flex-col gap-4 md:col-span-2">
              <div className="relative flex-1 overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
                <video ref={localVideoRef} autoPlay muted playsInline className="h-full w-full object-cover" />
                <div className="absolute bottom-3 left-3 rounded-xl bg-black/70 px-3 py-1.5 text-xs backdrop-blur-sm">
                  You ({role === "candidate" ? "Candidate" : "Interviewer"}) {!camOn && "· Camera Off"}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 text-xs space-y-1.5">
                <div className="font-semibold text-slate-200">Session Info</div>
                <div className="text-slate-400">Candidate: <b className="text-slate-200">{iv.candidate?.name}</b> ({iv.candidate?.email})</div>
                <div className="text-slate-400">Room: <span className="font-mono text-slate-200">{iv.roomCode}</span> · Duration: {iv.durationMin}m</div>
              </div>
            </div>
          </div>

          {/* Floating Control Dock */}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <div className="inline-flex flex-wrap items-center gap-2.5 rounded-2xl border border-slate-800 bg-[#111827]/95 px-4 py-2.5 shadow-2xl backdrop-blur-md">
              <button
                type="button"
                onClick={toggleMic}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition ${micOn ? "bg-slate-800 text-white hover:bg-slate-700" : "bg-red-600 text-white hover:bg-red-700"}`}
              >
                {micOn ? <Mic size={15} /> : <MicOff size={15} />}
                {micOn ? "Mute" : "Unmute"}
              </button>
              <button
                type="button"
                onClick={toggleCam}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition ${camOn ? "bg-slate-800 text-white hover:bg-slate-700" : "bg-red-600 text-white hover:bg-red-700"}`}
              >
                {camOn ? <Camera size={15} /> : <CameraOff size={15} />}
                {camOn ? "Camera On" : "Camera Off"}
              </button>
              {role === "interviewer" && (
                <>
                  <button
                    type="button"
                    onClick={() => verifyIdentity(!iv.identityVerified)}
                    className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition ${iv.identityVerified ? "bg-emerald-600 text-white hover:bg-emerald-700" : "bg-indigo-600 text-white hover:bg-indigo-700"}`}
                  >
                    <UserCheck size={15} />
                    {iv.identityVerified ? "Identity Verified" : "Verify Identity"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmEnd(true)}
                    className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-700"
                  >
                    <PhoneOff size={15} /> End Interview
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Collapsible Right Panel */}
        {panelOpen && (
          <aside className="w-full max-w-sm shrink-0 border-l border-slate-800 bg-[#111827] flex flex-col">
            <div className="grid grid-cols-2 gap-1 border-b border-slate-800 p-2 text-xs">
              {([
                ["profile", "Profile & Qs"],
                ["eval", role === "interviewer" ? "Evaluate" : "Guidelines"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setPanelTab(k)}
                  className={`rounded-xl py-2 font-medium transition ${panelTab === k ? "bg-indigo-600 text-white" : "text-slate-400 hover:bg-slate-800 hover:text-white"}`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-4 text-sm space-y-4">
              {panelTab === "profile" && (
                <>
                  <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5 space-y-1.5 text-xs">
                    <div className="font-semibold text-white">Candidate Profile</div>
                    <div className="text-zinc-400">Name: <b className="text-zinc-200">{iv.candidate?.name}</b></div>
                    <div className="text-zinc-400">ID / Roll: <b className="text-zinc-200">{iv.candidate?.rollNo || "-"}</b></div>
                    <div className="text-zinc-400">Email: <b className="text-zinc-200">{iv.candidate?.email}</b></div>
                    {iv.description && <div className="pt-1 text-zinc-300">Notes: {iv.description}</div>}
                    {candProfile && (
                      <div className="mt-2 space-y-1 border-t border-zinc-800 pt-2">
                        <div className="font-medium text-indigo-400">Academic &amp; Resume Summary</div>
                        <div className="text-zinc-400">CGPA: <b className="text-zinc-200">{candProfile.cgpa ?? "-"}</b> · Backlogs: <b className="text-zinc-200">{candProfile.backlogs ?? 0}</b></div>
                        {candProfile.skills?.length > 0 && <div className="text-zinc-400">Skills: <span className="text-zinc-200">{candProfile.skills.join(", ")}</span></div>}
                        <div className="flex flex-wrap gap-2 pt-1">
                          {candProfile.github && <a href={candProfile.github} target="_blank" rel="noreferrer" className="text-indigo-400 underline">GitHub</a>}
                          {candProfile.linkedin && <a href={candProfile.linkedin} target="_blank" rel="noreferrer" className="text-indigo-400 underline">LinkedIn</a>}
                          {candProfile.resumeKey && <a href={candProfile.resumeKey} target="_blank" rel="noreferrer" className="text-indigo-400 underline">Resume</a>}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Interview Checklist</div>
                    {DEFAULT_QUESTIONS.map((qText, idx) => (
                      <label key={idx} className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-900/50 p-2.5 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          className="mt-0.5 accent-indigo-500"
                          checked={!!checkedQs[idx]}
                          onChange={e => setCheckedQs(p => ({ ...p, [idx]: e.target.checked }))}
                        />
                        <span className={checkedQs[idx] ? "line-through text-slate-500" : ""}>{qText}</span>
                      </label>
                    ))}
                  </div>
                </>
              )}

              {panelTab === "eval" && role === "interviewer" && (
                <div className="space-y-3 text-xs">
                  <div>
                    <label className="mb-1 block font-medium text-slate-300">Hiring Recommendation</label>
                    <select className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-white" value={recommendation} onChange={e => setRecommendation(e.target.value)}>
                      <option value="pending">Pending Decision</option>
                      <option value="strong_hire">Strong Hire</option>
                      <option value="hire">Hire</option>
                      <option value="hold">Hold</option>
                      <option value="no_hire">No Hire</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-slate-300">Score Rating ({rating} / 5)</label>
                    <input type="range" min={1} max={5} value={rating} onChange={e => setRating(Number(e.target.value))} className="w-full accent-indigo-500" />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-slate-300">Interviewer Feedback &amp; Criteria Notes</label>
                    <textarea
                      className="h-36 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-white"
                      placeholder="Technical depth, problem solving, communication…"
                      value={feedback}
                      onChange={e => setFeedback(e.target.value)}
                    />
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className="btn flex-1 text-xs" onClick={() => saveEvaluation(false)}>Save Notes</button>
                    <button type="button" className="btn flex-1 !bg-emerald-600 text-xs" onClick={() => setConfirmEnd(true)}>Complete</button>
                  </div>
                </div>
              )}

              {panelTab === "eval" && role === "candidate" && (
                <div className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 text-xs text-slate-300">
                  <div className="font-semibold text-white">Interview Session Info</div>
                  <ul className="list-disc pl-4 space-y-1.5">
                    <li>Keep your camera and microphone unmuted when speaking.</li>
                    <li>No video, audio, or screen recording is stored by the platform.</li>
                  </ul>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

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
