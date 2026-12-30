import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { io } from "socket.io-client";
import { Wifi, WifiOff, Flag, Camera, Mic, Maximize2, ShieldAlert, Clock, CheckCircle2 } from "lucide-react";
import { get, send } from "../lib/api";
import CodeQuestion from "../components/CodeQuestion";
import { MediaConsentCheck } from "../components/MediaConsentCheck";
import { ConfirmationDialog, StatusBadge } from "../components/ui";
import { useWebcamProctor } from "../lib/useWebcamProctor";
import { useLiveCamBroadcast } from "../lib/useLiveCamBroadcast";

type Ans = { value?: any; marked?: boolean; visited?: boolean };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

export default function ExamRoom() {
  const { attemptId } = useParams();
  const nav = useNavigate();
  const [st, setSt] = useState<any>(null);
  const [err, setErr] = useState("");
  const [answers, setAnswers] = useState<Record<string, Ans>>({});
  const [cur, setCur] = useState(0);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [online, setOnline] = useState(navigator.onLine);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "pending">("saved");
  const [warning, setWarning] = useState("");
  const [done, setDone] = useState<string>("");
  const [doneResult, setDoneResult] = useState<any>(null);
  const [termReason, setTermReason] = useState<string>("");
  const [mobileAlertOnce, setMobileAlertOnce] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [camOk, setCamOk] = useState(true);
  const [micOk, setMicOk] = useState(true);
  const [aiStatus, setAiStatus] = useState<"loading" | "active" | "fallback" | "error">("loading");
  const [mediaReady, setMediaReady] = useState(false);
  const [fsDone, setFsDone] = useState(false);
  const [fsOptedIn, setFsOptedIn] = useState(false);
  const [fsExited, setFsExited] = useState(false);
  const [focusLost, setFocusLost] = useState(false);
  const [mediaErr, setMediaErr] = useState("");
  const lastSwitch = useRef(0);
  const mobileHandled = useRef(false);
  const autoSubmittedRef = useRef(false);
  const seq = useRef<Record<string, number>>({});
  const dirty = useRef<Set<string>>(new Set());
  const timers = useRef<Record<string, any>>({});
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const videoRef = useRef<HTMLVideoElement>(null);
  const camStream = useRef<MediaStream | null>(null);
  const dark = document.documentElement.classList.contains("dark");

  const stopMedia = useCallback(() => {
    camStream.current?.getTracks().forEach(t => t.stop());
    camStream.current = null;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }, []);

  const load = useCallback(async () => {
    try {
      const s = await get(`/examinations/attempts/${attemptId}`);
      if (s.status !== "in_progress") {
        setTermReason(s.terminationReason || (s.mobileDetected ? "Terminated – Mobile Phone Detected" : ""));
        if (s.result) setDoneResult(s.result);
        setDone(s.status);
        return;
      }
      setSt(s);
      setOffset(s.serverNow - Date.now());
      const m: Record<string, Ans> = {};
      for (const a of s.answers) {
        m[a.question] = { value: a.value, marked: a.marked, visited: true };
        seq.current[a.question] = a.seq;
      }
      setAnswers(prev => ({ ...m, ...prev }));
    } catch (e: any) {
      setErr(e.message);
    }
  }, [attemptId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  // Listen for server-side auto-close / finalization at exact exam End Time
  useEffect(() => {
    if (done) return;
    const sock = io({ withCredentials: true, transports: ["websocket", "polling"] });
    sock.on("attempt:final", (d: any) => {
      if (String(d?.attemptId) === String(attemptId)) {
        stopMedia();
        setConfirmSubmit(false);
        if (d?.terminationReason) setTermReason(d.terminationReason);
        if (d?.result) setDoneResult(d.result);
        setDone(d?.status || "auto_submitted");
      }
    });
    return () => { sock.disconnect(); };
  }, [attemptId, done, stopMedia]);

  const effectiveDeadline = st
    ? Math.min(
        new Date(st.deadlineAt).getTime(),
        st.exam?.endTime ? new Date(st.exam.endTime).getTime() : Infinity
      )
    : 0;
  const remaining = st ? Math.max(0, Math.floor((effectiveDeadline - (now + offset)) / 1000)) : 0;

  const doSubmit = useCallback(async (fromTimeout = false) => {
    setSubmitting(true);
    try {
      await flushAll();
      const r = await send(`/examinations/attempts/${attemptId}/submit`);
      stopMedia();
      setConfirmSubmit(false);
      if (r.result) setDoneResult(r.result);
      setDone(r.status || (fromTimeout ? "auto_submitted" : "submitted"));
    } catch (e: any) {
      if (e.status === 409 || fromTimeout) {
        stopMedia();
        setConfirmSubmit(false);
        setDone("auto_submitted");
      } else {
        setErr(e.message);
      }
    } finally {
      setSubmitting(false);
    }
  }, [attemptId, stopMedia]); // eslint-disable-line

  useEffect(() => {
    if (st && remaining === 0 && !done && !mobileAlertOnce && !autoSubmittedRef.current) {
      autoSubmittedRef.current = true;
      void doSubmit(true);
    }
  }, [remaining, st, done, mobileAlertOnce, doSubmit]);
  useEffect(() => { if (!st || done) return; const t = setInterval(load, 60_000); return () => clearInterval(t); }, [st, done, load]);

  async function save(qid: string) {
    const a = answersRef.current[qid];
    if (!a) return;
    const s = (seq.current[qid] ?? 0) + 1;
    seq.current[qid] = s;
    setSaveState("saving");
    try {
      const r = await send(`/examinations/attempts/${attemptId}/answers/${qid}`, { value: a.value, marked: !!a.marked, seq: s }, "PUT");
      setOffset(r.serverNow - Date.now());
      dirty.current.delete(qid);
      setSaveState(dirty.current.size ? "pending" : "saved");
    } catch (e: any) {
      if (e.status === 409) { load(); setDone("submitted"); }
      else setSaveState("pending");
    }
  }

  async function flushAll() { for (const q of [...dirty.current]) await save(q); }

  const change = (qid: string, patch: Ans) => {
    setAnswers(p => ({ ...p, [qid]: { ...p[qid], ...patch, visited: true } }));
    dirty.current.add(qid);
    setSaveState("pending");
    clearTimeout(timers.current[qid]);
    timers.current[qid] = setTimeout(() => save(qid), 700);
  };

  useEffect(() => {
    const up = () => { setOnline(true); flushAll(); }, down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    const iv = setInterval(() => { if (dirty.current.size && navigator.onLine) flushAll(); }, 10_000);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); clearInterval(iv); };
  }, []); // eslint-disable-line

  const policy = st?.exam?.policy;
  const needCamera = !!policy?.requireCamera;
  const needMic = !!policy?.requireMic;
  const needMedia = needCamera || needMic;

  useEffect(() => {
    if (st && !needMedia && !mediaReady) setMediaReady(true);
  }, [st, needMedia, mediaReady]);

  const terminateForMobile = useCallback(async (meta?: any) => {
    if (mobileHandled.current) return;
    mobileHandled.current = true;
    setMobileAlertOnce(true);
    setTermReason("Terminated – Mobile Phone Detected");
    try { await flushAll(); } catch { /* best-effort */ }
    const normMeta = typeof meta === "number" ? { confidence: meta } : (meta ?? {});
    try {
      await send(`/proctoring/attempts/${attemptId}/events`, {
        eventId: uid(),
        type: "possible_phone",
        description: "Mobile phone detected via webcam analysis.",
        meta: { ...normMeta, source: "browser_camera" },
      });
    } catch { /* ignore */ }
    setTimeout(() => {
      stopMedia();
      setMobileAlertOnce(false);
      setDone("terminated");
    }, 2000);
  }, [attemptId, stopMedia]); // eslint-disable-line

  const report = useCallback(async (type: string, meta?: any) => {
    if (type === "possible_phone") {
      terminateForMobile(meta);
      return;
    }
    try {
      const r = await send(`/proctoring/attempts/${attemptId}/events`, { eventId: uid(), type, meta });
      if (r.action === "warning") setWarning(`Warning ${r.tabSwitches}: leaving the exam tab is recorded.`);
      if (r.action === "final_warning") setWarning("FINAL WARNING: one more tab switch will terminate your exam.");
      if (r.action === "terminated") {
        setTermReason(r.terminationReason || "Terminated due to policy violations");
        stopMedia();
        setDone("terminated");
      }
    } catch { /* offline */ }
  }, [attemptId, stopMedia, terminateForMobile]);

  const mediaLost = (needCamera && !camOk) || (needMic && !micOk);
  const mediaBlocked = needMedia && (!mediaReady || mediaLost);
  const activeExam = !!(st && mediaReady && fsDone && !mediaBlocked && !fsExited && !focusLost && !mobileAlertOnce && !done);
  const examOpen = !!(st && !done && !mobileAlertOnce);

  useEffect(() => {
    if (!examOpen) return;
    const block = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      try { (e as ClipboardEvent).clipboardData?.setData?.("text/plain", ""); } catch { /* ignore */ }
      if (e.type !== "dragstart") {
        setWarning("Copy, cut, and paste are disabled during the examination.");
        report("clipboard_attempt", { kind: e.type });
      }
    };
    const beforeInput = (e: Event) => {
      const it = (e as InputEvent).inputType;
      if (it === "insertFromPaste" || it === "insertFromPasteAsQuotation" || it === "insertFromDrop" || it === "deleteByCut") {
        e.preventDefault();
        e.stopPropagation();
        setWarning("Copy, cut, and paste are disabled during the examination.");
        report("clipboard_attempt", { kind: it });
      }
    };
    const ctx = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    const keys = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const c = e.code;
      if ((e.altKey && !e.ctrlKey) || e.key === "F12" || ((e.ctrlKey || e.metaKey) && e.shiftKey && ["i", "j", "c"].includes(k))) {
        e.preventDefault(); e.stopPropagation(); return;
      }
      const isClipboardShortcut =
        ((e.ctrlKey || e.metaKey) && (["c", "v", "x", "p", "s", "u"].includes(k) || ["KeyC", "KeyV", "KeyX", "Insert"].includes(c))) ||
        (e.shiftKey && (c === "Insert" || c === "Delete"));
      if (isClipboardShortcut) {
        e.preventDefault();
        e.stopPropagation();
        setWarning("Clipboard shortcuts (Ctrl+C, Ctrl+V, Ctrl+X) are disabled during the examination.");
        report("clipboard_attempt", { kind: c || k });
      }
    };
    ["copy", "cut", "paste", "dragstart", "drop"].forEach(n => document.addEventListener(n, block, true));
    document.addEventListener("beforeinput", beforeInput, true);
    document.addEventListener("contextmenu", ctx, true);
    document.addEventListener("keydown", keys, true);
    return () => {
      ["copy", "cut", "paste", "dragstart", "drop"].forEach(n => document.removeEventListener(n, block, true));
      document.removeEventListener("beforeinput", beforeInput, true);
      document.removeEventListener("contextmenu", ctx, true);
      document.removeEventListener("keydown", keys, true);
    };
  }, [examOpen, report]);

  useEffect(() => {
    if (!activeExam) return;
    const onLeave = () => {
      const t = Date.now();
      setFocusLost(true);
      if (t - lastSwitch.current > 1000) {
        lastSwitch.current = t;
        report("tab_switch", { reason: document.visibilityState === "hidden" ? "visibility" : "window_blur" });
      }
    };
    const vis = () => { if (document.visibilityState === "hidden") onLeave(); };
    const blur = () => onLeave();
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("blur", blur);
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", unload);
    return () => { document.removeEventListener("visibilitychange", vis); window.removeEventListener("blur", blur); window.removeEventListener("beforeunload", unload); };
  }, [activeExam, report]);

  const enterFullscreen = async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.();
      setFsOptedIn(true);
      setFsExited(false);
    } catch { setFsOptedIn(false); }
    setFsDone(true);
  };

  useEffect(() => {
    if (!fsOptedIn || !fsDone || done) return;
    const onFs = () => {
      if (!document.fullscreenElement) { setFsExited(true); if (!mediaBlocked) report("fullscreen_exit"); }
      else setFsExited(false);
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [fsOptedIn, fsDone, done, mediaBlocked, report]);

  const reconnectMedia = async () => {
    setMediaErr("");
    try {
      camStream.current?.getTracks().forEach(t => t.stop());
      const s = await navigator.mediaDevices.getUserMedia({
        video: needCamera ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" } : false,
        audio: needMic,
      });
      camStream.current = s;
      if (videoRef.current && needCamera) {
        videoRef.current.srcObject = s;
        videoRef.current.play().catch(() => {});
      }
      if (needCamera) { setCamOk(true); report("camera_restored"); }
      if (needMic) { setMicOk(true); report("mic_restored"); }
      setMediaReady(true);
    } catch (e: any) {
      setMediaErr(e?.message || "Camera/Microphone permission denied. Enable access in browser site settings.");
    }
  };

  useEffect(() => {
    if (videoRef.current && camStream.current) {
      if (videoRef.current.srcObject !== camStream.current) videoRef.current.srcObject = camStream.current;
      videoRef.current.play().catch(() => {});
    }
  }, [st, mediaReady, fsDone, camOk, micOk]);

  useWebcamProctor({
    enabled: !!(st && mediaReady && needMedia && !done && !mobileAlertOnce),
    requireCamera: needCamera,
    requireMic: needMic,
    detectMicNoise: true,
    videoRef,
    streamRef: camStream,
    onReportEvent: async (type, meta) => {
      if (type !== "possible_phone") return report(type, meta);
    },
    onCameraStatus: ok => setCamOk(ok),
    onMicStatus: ok => setMicOk(ok),
    onWarning: w => setWarning(w),
    onMobileDetected: confidence => terminateForMobile({ confidence }),
    onAiStatus: s => setAiStatus(s),
    onFallbackFrame: async image => {
      const r = await send(`/proctoring/attempts/${attemptId}/frame`, { image }).catch(() => null);
      if (r?.action === "terminated") terminateForMobile({ source: "ai_service" });
    },
  });

  useLiveCamBroadcast({
    enabled: !!(st && mediaReady && needCamera && camOk && !done && !mobileAlertOnce),
    kind: "exam",
    sessionId: attemptId,
    streamRef: camStream,
  });

  useEffect(() => { if (done) stopMedia(); }, [done, stopMedia]);
  useEffect(() => () => stopMedia(), [stopMedia]);

  if (err) {
    return (
      <div className="grid min-h-screen place-items-center bg-[#F8FAFC] p-4 dark:bg-slate-950">
        <div className="card max-w-md space-y-3 text-center">
          <p className="text-sm font-medium text-red-600">{err}</p>
          <button className="btn w-full" onClick={() => nav("/")}>Back to Dashboard</button>
        </div>
      </div>
    );
  }

  if (done) {
    const isTerminated = done === "terminated";
    return (
      <div className="grid min-h-screen place-items-center bg-[#F8FAFC] p-4 dark:bg-slate-950">
        <div className={`animate-scale-in card max-w-md space-y-4 text-center shadow-2xl ${isTerminated ? "border-2 border-red-500" : ""}`}>
          <div className={`mx-auto grid h-14 w-14 place-items-center rounded-2xl ${isTerminated ? "bg-red-100 text-red-600" : "bg-emerald-100 text-emerald-600"}`}>
            {isTerminated ? <ShieldAlert size={28} /> : <CheckCircle2 size={28} />}
          </div>
          <h2 className={`text-xl font-bold ${isTerminated ? "text-red-600" : "text-slate-900 dark:text-white"}`}>
            {isTerminated
              ? (termReason || "Terminated – Policy Violation")
              : done === "auto_submitted"
                ? "Time Up – Examination Closed Automatically"
                : "Examination Submitted"}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {isTerminated
              ? "Your examination has been permanently terminated due to a violation of examination guidelines. Re-entering this session is blocked."
              : doneResult?.published
                ? "Your examination is complete and your result is ready below."
                : "Your answers have been saved securely. Results will appear once published by your Admin or Super Admin."}
          </p>
          {!isTerminated && doneResult?.published && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 text-left space-y-2 dark:border-emerald-900/50 dark:bg-emerald-950/30">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Your Result</span>
                <StatusBadge label={doneResult.passed ? "Pass" : "Fail"} tone={doneResult.passed ? "success" : "danger"} />
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/60">
                  <div className="text-[11px] text-slate-500">Score</div>
                  <div className="text-base font-bold tabular-nums">{doneResult.score}/{doneResult.maxScore}</div>
                </div>
                <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/60">
                  <div className="text-[11px] text-slate-500">Percentage</div>
                  <div className="text-base font-bold tabular-nums">{doneResult.percent}%</div>
                </div>
                <div className="rounded-lg bg-white/80 p-2 dark:bg-slate-900/60">
                  <div className="text-[11px] text-slate-500">Grade</div>
                  <div className="text-base font-bold">{doneResult.grade}</div>
                </div>
              </div>
              <div className="flex gap-2 pt-1">
                <button type="button" className="btn flex-1 text-xs" onClick={() => nav("/results")}>View Results</button>
                <a className="btn-ghost flex-1 text-center text-xs" href={`/api/results/${doneResult._id}/report.pdf`}>Download PDF</a>
              </div>
            </div>
          )}
          <button className="btn w-full" onClick={() => nav("/")}>Return to Dashboard</button>
        </div>
      </div>
    );
  }

  if (!st) return <div className="grid min-h-screen place-items-center"><div className="h-9 w-9 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" /></div>;

  if (needMedia && !mediaReady) {
    return (
      <MediaConsentCheck
        mode="examination"
        title={st.exam.title}
        requireCamera={needCamera}
        requireMic={needMic}
        onCancel={() => { stopMedia(); nav("/"); }}
        onConfirm={(stream: MediaStream | null) => {
          camStream.current = stream;
          setCamOk(!needCamera || (stream?.getVideoTracks().some((t: MediaStreamTrack) => t.readyState === "live") ?? false));
          setMicOk(!needMic || (stream?.getAudioTracks().some((t: MediaStreamTrack) => t.readyState === "live") ?? false));
          setMediaReady(true);
        }}
      />
    );
  }

  const qs = st.questions as any[];
  const q = qs[cur];
  const A = answers[q.id] ?? {};
  const status = (id: string) => {
    const a = answers[id];
    const has = a?.value !== undefined && a.value !== "" && !(Array.isArray(a.value) && !a.value.length);
    return a?.marked ? (has ? "ans-mark" : "mark") : has ? "ans" : a?.visited ? "noans" : "new";
  };
  const paletteStyle: Record<string, string> = {
    new: "bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
    noans: "bg-amber-50 text-amber-800 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-300",
    ans: "bg-emerald-600 text-white",
    mark: "bg-indigo-600 text-white",
    "ans-mark": "bg-indigo-600 text-white ring-2 ring-emerald-400",
  };
  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");
  const counts = qs.reduce((a: any, x) => { const s = status(x.id); a[s] = (a[s] ?? 0) + 1; return a; }, {});
  const go = (i: number) => {
    if (i < 0 || i >= qs.length) return;
    if (!st.exam.allowBackNavigation && i < cur) return;
    setCur(i);
    setAnswers(p => ({ ...p, [qs[i].id]: { ...p[qs[i].id], visited: true } }));
  };

  const stopClip = (e: any) => { e.preventDefault(); e.stopPropagation(); };

  return (
    <div
      className="flex h-screen select-none flex-col overflow-hidden bg-[#F8FAFC] dark:bg-slate-950"
      onCopy={stopClip} onCut={stopClip} onPaste={stopClip} onDrop={stopClip} onDragStart={stopClip} onContextMenu={stopClip}
    >
      <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-5 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div>
          <div className="flex items-center gap-2 font-bold tracking-tight text-slate-900 dark:text-white">
            <span>{st.exam.title}</span>
            <StatusBadge label={needCamera ? "AI Proctored" : "Standard"} tone={needCamera ? "indigo" : "neutral"} />
          </div>
          <div className="text-xs text-slate-500">
            {st.student?.name}{st.student?.rollNo ? ` · ${st.student.rollNo}` : ""} · No Screen Recording
          </div>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
            {online ? <Wifi size={15} className="text-emerald-600" /> : <WifiOff size={15} className="text-red-600" />}
            {online ? "Online" : "Offline"}
          </span>
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Syncing…"}
          </span>
          {needCamera && (
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${camOk ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300" : "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"}`}>
              <Camera size={13} /> {camOk ? "Cam" : "Cam Lost"}
            </span>
          )}
          {needMic && (
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${micOk ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"}`}>
              <Mic size={13} /> {micOk ? "Mic" : "Mic Warning"}
            </span>
          )}
          <button type="button" className="btn-ghost !px-2.5 !py-1.5 text-xs" onClick={enterFullscreen} title="Full screen">
            <Maximize2 size={14} />
          </button>
          <div className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-mono text-base font-bold ${remaining < 300 ? "bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300" : "bg-slate-900 text-white dark:bg-slate-800"}`}>
            <Clock size={14} /> {mm}:{ss}
          </div>
        </div>
      </header>

      {warning && (
        <div className="shrink-0 flex items-center justify-between border-b border-amber-300 bg-amber-50 px-5 py-2 text-xs font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
          <span>{warning}</span>
          <button type="button" className="underline" onClick={() => setWarning("")}>Dismiss</button>
        </div>
      )}

      <div className={`flex flex-1 min-h-0 flex-col gap-4 p-4 lg:flex-row overflow-hidden transition ${(!fsDone || mediaBlocked || fsExited || focusLost || mobileAlertOnce) ? "blur-md pointer-events-none select-none" : ""}`}>
        {/* Left Panel: Question Navigation, Status Indicators & Live Webcam Guard */}
        <aside className="card w-full shrink-0 min-h-0 overflow-y-auto space-y-4 lg:w-72">
          {needCamera && (
            <div className="space-y-1.5">
              <div className="relative overflow-hidden rounded-lg bg-zinc-950 ring-1 ring-zinc-200 dark:ring-zinc-800">
                <video ref={videoRef} autoPlay muted playsInline className="aspect-video w-full object-cover" />
                <span className={`absolute top-2 left-2 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold text-white ${camOk ? "bg-emerald-600/90" : "bg-red-600"}`}>
                  <span className={`h-1.5 w-1.5 rounded-full bg-white ${camOk ? "animate-pulse" : ""}`} />
                  {camOk ? (aiStatus === "active" ? "AI Guard Active" : aiStatus === "fallback" ? "Server AI Guard" : "Initializing AI…") : "Camera Lost"}
                </span>
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Question Navigation</div>
            <div className="grid grid-cols-5 gap-1.5">
              {qs.map((x, i) => (
                <button
                  type="button"
                  key={x.id}
                  onClick={() => go(i)}
                  className={`h-8 rounded-lg text-xs font-semibold tabular-nums transition ${paletteStyle[status(x.id)]} ${i === cur ? "ring-2 ring-indigo-600 ring-offset-2 dark:ring-offset-[#111114]" : ""}`}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-900/50">
            <div>Answered: <b className="text-emerald-600 tabular-nums">{(counts.ans ?? 0) + (counts["ans-mark"] ?? 0)}</b></div>
            <div>Marked: <b className="text-indigo-600 tabular-nums">{(counts.mark ?? 0) + (counts["ans-mark"] ?? 0)}</b></div>
            <div>Unanswered: <b className="text-amber-600 tabular-nums">{counts.noans ?? 0}</b></div>
            <div>Not Visited: <b className="tabular-nums">{counts.new ?? 0}</b></div>
          </div>
        </aside>

        {/* Main Panel: Question Content, Options / Code Editor & Bottom Dock */}
        <section className="card flex flex-1 min-w-0 min-h-0 flex-col !p-6">
          <div className="shrink-0 flex items-center justify-between border-b border-zinc-100 pb-3 dark:border-zinc-800">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-500">
              <span>QUESTION {cur + 1} OF {qs.length}</span>
              <StatusBadge label={`${q.marks} Mark(s)`} tone="indigo" />
            </div>
            <span className="text-xs text-zinc-400 capitalize">{q.type}</span>
          </div>

          <div className="flex-1 min-h-0 space-y-4 overflow-y-auto py-4 pr-1">
            <p className="whitespace-pre-wrap text-[15px] font-medium leading-relaxed text-zinc-900 md:text-base dark:text-white">{q.text}</p>
            {q.imageUrl && <img src={q.imageUrl} alt="" className="max-h-64 rounded-lg border dark:border-zinc-800" />}

            {(q.type === "mcq" || q.type === "truefalse" || q.type === "image") && q.options.map((o: any) => (
              <label key={o.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm transition ${A.value === o.id ? "border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600/20 dark:border-indigo-500 dark:bg-indigo-950/40" : "border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900/50"}`}>
                <input type="radio" className="accent-indigo-600" checked={A.value === o.id} onChange={() => change(q.id, { value: o.id })} />
                <span>{o.text}</span>
              </label>
            ))}

            {q.type === "multi" && q.options.map((o: any) => {
              const v: string[] = A.value ?? [];
              const checked = v.includes(o.id);
              return (
                <label key={o.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm transition ${checked ? "border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600/20 dark:border-indigo-500 dark:bg-indigo-950/40" : "border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900/50"}`}>
                  <input type="checkbox" className="accent-indigo-600" checked={checked} onChange={() => change(q.id, { value: checked ? v.filter(x => x !== o.id) : [...v, o.id] })} />
                  <span>{o.text}</span>
                </label>
              );
            })}

            {(q.type === "fill" || q.type === "short") && (
              <input key={q.id} className="input" value={A.value ?? ""} onChange={e => change(q.id, { value: e.target.value })} placeholder="Enter your answer…" />
            )}

            {q.type === "descriptive" && (
              <textarea key={q.id} className="input h-52" value={A.value ?? ""} onChange={e => change(q.id, { value: e.target.value })} placeholder="Write your detailed response…" />
            )}

            {q.type === "programming" && <CodeQuestion key={q.id} attemptId={attemptId!} q={q} value={A.value} onChange={v => change(q.id, { value: v })} dark={dark} />}
          </div>

          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/80 pt-4 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-ghost" disabled={cur === 0 || !st.exam.allowBackNavigation} onClick={() => go(cur - 1)}>
                Previous
              </button>
              <button type="button" className={`btn-ghost ${A.marked ? "!border-indigo-500 !bg-indigo-50 !text-indigo-700 dark:!bg-indigo-950" : ""}`} onClick={() => change(q.id, { marked: !A.marked })}>
                <Flag size={13} /> {A.marked ? "Marked for Review" : "Mark for Review"}
              </button>
              <button type="button" className="btn-ghost" onClick={() => save(q.id)}>
                Save Answer
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {cur < qs.length - 1 && (
                <button type="button" className="btn" onClick={() => { save(q.id); go(cur + 1); }}>
                  Save &amp; Next
                </button>
              )}
              <button type="button" className="btn !bg-emerald-600 hover:!bg-emerald-700" onClick={() => setConfirmSubmit(true)}>
                Submit Examination
              </button>
            </div>
          </div>
        </section>
      </div>

      <ConfirmationDialog
        open={confirmSubmit}
        variant="confirm"
        title="Submit examination?"
        description={`You have ${(counts.noans ?? 0) + (counts.new ?? 0)} unanswered question(s). Answers cannot be changed once submitted.`}
        confirmLabel="Submit Answers"
        cancelLabel="Keep Working"
        busy={submitting}
        onConfirm={() => void doSubmit(false)}
        onCancel={() => setConfirmSubmit(false)}
      />

      {!fsDone && (
        <div className="animate-fade-in fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4 backdrop-blur-md">
          <div className="animate-scale-in card max-w-md space-y-4 shadow-2xl">
            <h3 className="text-lg font-semibold">Full-Screen Recommended</h3>
            <p className="text-sm text-slate-500">Enter full-screen mode to begin viewing questions. Leaving full screen or switching tabs is recorded by proctoring.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button className="btn-ghost" onClick={() => { setFsOptedIn(false); setFsDone(true); }}>Skip Full Screen</button>
              <button className="btn" onClick={enterFullscreen}>Enter Full Screen</button>
            </div>
          </div>
        </div>
      )}

      {fsDone && mediaBlocked && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/60 p-4 backdrop-blur-md">
          <div className="animate-scale-in card max-w-md space-y-3 border border-red-300 dark:border-red-900">
            <h3 className="font-semibold text-red-600">Camera / Microphone Disconnected</h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">Continuous webcam and microphone access is required to continue. No screen recording is performed.</p>
            {mediaErr && <p className="text-xs font-medium text-red-600">{mediaErr}</p>}
            <button className="btn w-full" onClick={reconnectMedia}>Reconnect Camera &amp; Microphone</button>
          </div>
        </div>
      )}

      {fsDone && !mediaBlocked && fsExited && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/70 p-4 backdrop-blur-md">
          <div className="animate-scale-in card max-w-md space-y-3">
            <h3 className="font-semibold">Full-Screen Mode Exited</h3>
            <p className="text-sm text-slate-500">Return to full screen to resume viewing examination questions.</p>
            <button className="btn w-full" onClick={enterFullscreen}>Return to Full Screen</button>
          </div>
        </div>
      )}

      {fsDone && !mediaBlocked && !fsExited && focusLost && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/70 p-4 backdrop-blur-md">
          <div className="animate-scale-in card max-w-md space-y-3">
            <h3 className="font-semibold text-amber-600">Window / Tab Switch Detected</h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">{warning || "Switching tabs or using Alt+Tab is prohibited during examinations."}</p>
            <button className="btn w-full" onClick={() => setFocusLost(false)}>Acknowledge &amp; Resume</button>
          </div>
        </div>
      )}

      {mobileAlertOnce && (
        <div className="animate-fade-in fixed inset-0 z-[95] grid place-items-center bg-red-950/90 p-4 backdrop-blur-md">
          <div className="animate-scale-in card max-w-lg space-y-4 border-2 border-red-500 text-center shadow-2xl">
            <div className="mx-auto grid h-16 w-16 animate-pulse place-items-center rounded-full bg-red-100 text-red-600">
              <ShieldAlert size={36} />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-2xl font-extrabold tracking-tight text-red-600">MOBILE PHONE DETECTED</h2>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                Your examination has been terminated due to a violation of examination guidelines.
              </p>
            </div>
            <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 dark:bg-red-950/60 dark:text-red-300">
              Status: Terminated – Mobile Phone Detected · Saving &amp; Locking Session…
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
