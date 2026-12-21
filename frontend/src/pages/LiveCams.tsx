import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { io, Socket } from "socket.io-client";
import { Camera, ExternalLink, Mic, RefreshCw, Search, ShieldAlert, Star, Video } from "lucide-react";
import { get, send } from "../lib/api";
import { isAdmin, isSuperAdmin, useAuth } from "../lib/auth";
import {
  DataTable, DropdownMenu, EmptyState, FormInput, Modal,
  Page, SelectField, StatusBadge, fmt, useConfirm, useToast,
} from "../components/ui";

type LiveCam = {
  socketId: string;
  userId: string;
  name: string;
  rollNo?: string;
  collegeId: string;
  departmentId?: string;
  kind: "exam" | "interview";
  sessionId: string;
  title: string;
  startedAt: string;
};

const eventTypes = [
  "tab_switch", "window_blur", "camera_lost", "camera_restored",
  "mic_revoked", "mic_muted", "mic_noise_detected", "mic_restored",
  "multiple_faces", "face_missing", "looking_away",
  "phone_warning", "possible_phone", "fullscreen_exit", "clipboard_attempt",
];

function formatPerformance(s: any): string {
  const p = s?.performance;
  if (!p) return "-";
  if (typeof p === "string") return p;
  if (s.mode === "interview") {
    const parts: string[] = [];
    if (p.rating != null) parts.push(`Rating ${p.rating}/10`);
    if (p.recommendation && p.recommendation !== "pending") parts.push(String(p.recommendation).replace(/_/g, " "));
    if (p.identityVerified) parts.push("ID Verified");
    return parts.join(" · ") || "Pending review";
  }
  if (p.score != null && p.maxScore != null) {
    return `${p.score}/${p.maxScore} (${p.percent ?? 0}% · ${p.grade ?? (p.passed ? "Pass" : "Fail")})`;
  }
  return "-";
}

function CamFeed({ cam, socket, meta }: { cam: LiveCam; socket: Socket | null; meta?: any }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const requestFeed = useCallback(() => {
    if (!socket || !socket.connected) return;
    setConnected(false);
    try { pcRef.current?.close(); } catch { /* ignore */ }
    pcRef.current = null;
    socket.emit("cam:request", { targetSocketId: cam.socketId });
  }, [socket, cam.socketId]);

  useEffect(() => {
    if (!socket) return;
    const onOffer = async ({ from, sdp }: { from: string; sdp: any }) => {
      if (from !== cam.socketId || !sdp) return;
      try {
        pcRef.current?.close();
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        pcRef.current = pc;
        pc.ontrack = ev => {
          if (videoRef.current && ev.streams[0]) {
            videoRef.current.srcObject = ev.streams[0];
            videoRef.current.play().catch(() => {});
          }
          setConnected(true);
        };
        pc.onicecandidate = ev => { if (ev.candidate) socket.emit("cam:ice", { to: cam.socketId, candidate: ev.candidate }); };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "connected") setConnected(true);
          if (["disconnected", "failed", "closed"].includes(pc.connectionState)) setConnected(false);
        };
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        socket.emit("cam:answer", { to: cam.socketId, sdp: ans });
      } catch { /* ignore */ }
    };
    const onIce = async ({ from, candidate }: { from: string; candidate: any }) => {
      if (from !== cam.socketId || !pcRef.current || !candidate) return;
      try { await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate)); } catch { /* ignore */ }
    };
    socket.on("cam:offer", onOffer);
    socket.on("cam:ice", onIce);
    requestFeed();
    return () => {
      socket.off("cam:offer", onOffer);
      socket.off("cam:ice", onIce);
      try { pcRef.current?.close(); } catch { /* ignore */ }
      pcRef.current = null;
    };
  }, [socket, cam.socketId, requestFeed]);

  const elapsedSec = Math.max(0, Math.floor((now - new Date(cam.startedAt).getTime()) / 1000));
  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const ss = String(elapsedSec % 60).padStart(2, "0");
  const flags = meta?.suspiciousCount ?? 0;

  return (
    <div className="card !p-3 space-y-2.5">
      <div className="relative aspect-video overflow-hidden rounded-lg bg-zinc-950">
        <video ref={videoRef} autoPlay muted playsInline className="h-full w-full object-cover" />
        {!connected && (
          <div className="absolute inset-0 grid place-items-center bg-zinc-900/90 text-xs text-zinc-400">
            <div className="text-center"><Camera size={20} className="mx-auto mb-1 opacity-60" />Connecting live feed…</div>
          </div>
        )}
        <span className={`absolute top-2 left-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-white ${connected ? "bg-emerald-600" : "bg-zinc-700"}`}>
          <span className={`h-1.5 w-1.5 rounded-full bg-white ${connected ? "animate-pulse" : ""}`} />
          {connected ? "LIVE" : "CONNECTING"}
        </span>
        <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-white tabular-nums">
          {mm}:{ss}
        </span>
      </div>
      <div className="flex items-start justify-between gap-2 text-xs">
        <div className="min-w-0">
          <div className="truncate font-semibold text-zinc-900 dark:text-white">{cam.name} {cam.rollNo && <span className="text-zinc-400">({cam.rollNo})</span>}</div>
          <div className="truncate text-zinc-500">{cam.title}</div>
        </div>
        <div className="flex items-center gap-1">
          {cam.kind === "interview" && (
            <Link to={`/interview/${cam.sessionId}`} className="btn !py-1 !px-2 text-[11px]">
              <Video size={11} /> Join
            </Link>
          )}
          <button type="button" className="btn-ghost !p-1" onClick={requestFeed} title="Reconnect feed"><RefreshCw size={12} /></button>
        </div>
      </div>
      <div className="flex items-center justify-between border-t border-zinc-100 pt-2 text-[11px] dark:border-zinc-800">
        <StatusBadge label={meta?.mobileDetected ? "MOBILE PHONE DETECTED" : flags > 0 ? `${flags} Warning(s)` : "Clear"} tone={meta?.mobileDetected ? "danger" : flags > 0 ? "warning" : "success"} />
        <span className="text-zinc-500 capitalize">{cam.kind === "interview" ? "Live Interview" : "Exam"}</span>
      </div>
    </div>
  );
}

export default function LiveCams({ initialTab }: { initialTab?: "streams" | "performance" | "events" }) {
  const { me } = useAuth();
  const [sp] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const admin = isAdmin(me?.role);
  const sa = isSuperAdmin(me?.role);

  const reqTab = (sp.get("tab") as any) || initialTab || (sp.get("mode") === "interview" && location.pathname === "/monitor" ? "performance" : "streams");
  const [tab, setTab] = useState<"streams" | "performance" | "events">(
    ["streams", "performance", "events"].includes(reqTab) ? reqTab : "streams"
  );
  const [collegeFilter, setCollegeFilter] = useState("");
  const [modeFilter, setModeFilter] = useState<"" | "exam" | "interview">(
    sp.get("mode") === "interview" ? "interview" : sp.get("mode") === "examination" || sp.get("mode") === "exam" ? "exam" : ""
  );
  const [sessionFilter, setSessionFilter] = useState<"all" | "active" | "completed" | "terminated">(
    (sp.get("filter") && ["all", "active", "completed", "terminated"].includes(sp.get("filter")!) ? sp.get("filter") : "all") as any
  );
  const [eventReviewFilter, setEventReviewFilter] = useState("");
  const [search, setSearch] = useState("");
  const [cams, setCams] = useState<LiveCam[]>([]);
  const [socket, setSocket] = useState<Socket | null>(null);

  const [evaluating, setEvaluating] = useState<any>(null);
  const [adding, setAdding] = useState<any>(null);
  const [resolving, setResolving] = useState<any>(null);

  const sessionModeApi = modeFilter === "exam" ? "examination" : modeFilter === "interview" ? "interview" : "";

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const sessions = useQuery({
    queryKey: ["live-proctor-sessions", collegeFilter, sessionModeApi, sessionFilter],
    queryFn: () => get("/proctoring/sessions", {
      ...(collegeFilter ? { collegeId: collegeFilter } : {}),
      ...(sessionModeApi ? { mode: sessionModeApi } : {}),
      filter: sessionFilter,
    }),
    refetchInterval: 8_000,
  });
  const events = useQuery({
    queryKey: ["live-proctor-events", collegeFilter, eventReviewFilter],
    queryFn: () => get("/proctoring/events", { pageSize: 60, review: eventReviewFilter, ...(collegeFilter ? { collegeId: collegeFilter } : {}) }),
    refetchInterval: 8_000,
  });
  const appeals = useQuery({ queryKey: ["appeals"], queryFn: () => get("/proctoring/appeals") });
  const exams = useQuery({ queryKey: ["exam-list"], queryFn: () => get("/examinations", { pageSize: 100 }), enabled: admin });
  const students = useQuery({ queryKey: ["students-list"], queryFn: () => get("/admin/users", { role: "student", pageSize: 100 }), enabled: admin });

  const refreshList = useCallback((sock?: Socket | null) => {
    const s = sock ?? socket;
    if (!s || !s.connected) return;
    s.emit("cams:list", collegeFilter ? { collegeId: collegeFilter } : {}, (list: LiveCam[]) => setCams(list ?? []));
  }, [socket, collegeFilter]);

  useEffect(() => {
    const s = io({ withCredentials: true });
    setSocket(s);
    const fetchCams = () => {
      if (s.connected) s.emit("cams:list", collegeFilter ? { collegeId: collegeFilter } : {}, (list: LiveCam[]) => setCams(list ?? []));
    };
    const refreshData = () => {
      fetchCams();
      qc.invalidateQueries({ queryKey: ["live-proctor-sessions"] });
      qc.invalidateQueries({ queryKey: ["live-proctor-events"] });
    };
    s.on("connect", fetchCams);
    s.on("cams:changed", refreshData);
    s.on("proctor:event", refreshData);
    s.on("attempt:final", refreshData);
    s.on("interview:event", refreshData);
    s.on("interview:terminated", refreshData);
    s.on("interview:completed", refreshData);
    const iv = setInterval(fetchCams, 8000);
    return () => { clearInterval(iv); s.disconnect(); setSocket(null); };
  }, [collegeFilter, qc]);

  const metaMap = useMemo(() => new Map((sessions.data ?? []).map((s: any) => [String(s._id), s])), [sessions.data]);
  const filteredCams = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cams.filter(c => (!modeFilter || c.kind === modeFilter) && (!q || `${c.name} ${c.rollNo ?? ""} ${c.title}`.toLowerCase().includes(q)));
  }, [cams, modeFilter, search]);

  const sessList = sessions.data ?? [];
  const phoneTerminated = sessList.filter((s: any) => s.mobileDetected);
  const micWarnings = (events.data ?? []).filter((e: any) => String(e.type).startsWith("mic_"));

  const saveEvaluation = async () => {
    if (!evaluating) return;
    try {
      await send(`/interviews/${evaluating._id}/evaluate`, {
        rating: Number(evaluating.rating),
        recommendation: evaluating.recommendation,
        feedback: evaluating.feedback,
      }, "PATCH");
      toast.success("Evaluation saved");
      setEvaluating(null);
      qc.invalidateQueries({ queryKey: ["live-proctor-sessions"] });
    } catch (e: any) { toast.error("Save failed", e.message); }
  };

  const reviewEvent = async (id: string, status: string) => {
    try {
      await send(`/proctoring/events/${id}/review`, { status }, "PATCH");
      toast.success("Review updated", `Marked as ${status.replace("_", " ")}.`);
      qc.invalidateQueries({ queryKey: ["live-proctor-events"] });
    } catch (e: any) { toast.error("Failed", e.message); }
  };

  const delEvent = async (id: string) => {
    const ok = await confirm({ variant: "delete", title: "Delete event record?", confirmLabel: "Delete" });
    if (!ok) return;
    await send(`/proctoring/events/${id}`, {}, "DELETE");
    toast.success("Event deleted");
    qc.invalidateQueries({ queryKey: ["live-proctor-events"] });
  };

  const addManual = async () => {
    try {
      await send("/proctoring/events/manual", adding);
      toast.success("Incident recorded");
      setAdding(null);
      qc.invalidateQueries({ queryKey: ["live-proctor-events"] });
      qc.invalidateQueries({ queryKey: ["live-proctor-sessions"] });
    } catch (e: any) { toast.error("Failed", e.message); }
  };

  const resolveAppeal = async () => {
    try {
      await send(`/proctoring/appeals/${resolving._id}`, { status: resolving.status, response: resolving.response }, "PATCH");
      toast.success("Appeal resolved");
      setResolving(null);
      qc.invalidateQueries({ queryKey: ["appeals"] });
    } catch (e: any) { toast.error("Failed", e.message); }
  };

  return (
    <Page
      title="Live Interview & Performance"
      subtitle="Unified live webcam streams, virtual interview joins, live exam/interview performance scores, and microphone/phone warnings"
      actions={
        <div className="flex flex-wrap gap-2">
          {admin && (
            <button
              type="button"
              className="btn-ghost text-xs"
              onClick={() => setAdding({ exam: exams.data?.[0]?._id ?? "", student: students.data?.[0]?._id ?? "", type: "mic_noise_detected", note: "" })}
            >
              + Log Incident
            </button>
          )}
          <button type="button" className="btn-ghost text-xs" onClick={() => refreshList()}><RefreshCw size={13} /> Refresh</button>
          <button type="button" className="btn text-xs" onClick={() => window.open("/cams", "_blank", "noopener")}><ExternalLink size={13} /> Pop-out</button>
        </div>
      }
    >
      {phoneTerminated.length > 0 && (
        <div className="flex items-center gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-800 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-300">
          <ShieldAlert size={18} className="shrink-0 text-red-600" />
          <div>
            <b>MOBILE PHONE DETECTED:</b> {phoneTerminated.length} session(s) terminated ({phoneTerminated.map((p: any) => `${p.candidateName} — ${p.title}`).slice(0, 3).join(", ")}).
          </div>
        </div>
      )}

      {/* Filter & Merged Tab Bar */}
      <div className="card flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-1 dark:border-zinc-800 dark:bg-zinc-950/60">
          {([
            ["streams", `Live Streams (${filteredCams.length})`],
            ["performance", `Live Performance & Evaluations (${sessList.length})`],
            ["events", `Warnings & Incidents (${events.data?.length ?? 0})`],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={tab === k ? "btn !py-1.5 !px-3 text-xs" : "btn-ghost !border-0 !bg-transparent !shadow-none !py-1.5 !px-3 text-xs"}
              onClick={() => setTab(k)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-52">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input className="input !pl-8 !py-1.5 text-xs" placeholder="Filter user or session…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          {sa && (
            <select className="input !w-40 !py-1.5 text-xs" value={collegeFilter} onChange={e => setCollegeFilter(e.target.value)}>
              <option value="">All Tutors</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </select>
          )}
          <select className="input !w-40 !py-1.5 text-xs" value={modeFilter} onChange={e => setModeFilter(e.target.value as any)}>
            <option value="">All Modes</option>
            <option value="interview">Virtual Interviews</option>
            <option value="exam">Online Exams</option>
          </select>
        </div>
      </div>

      {tab === "streams" && (
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="lg:col-span-8 space-y-4">
            {!filteredCams.length ? (
              <EmptyState text="No users currently streaming live webcams" icon={Camera} />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {filteredCams.map(cam => (
                  <CamFeed key={`${cam.socketId}-${cam.sessionId}`} cam={cam} socket={socket} meta={metaMap.get(cam.sessionId)} />
                ))}
              </div>
            )}
          </div>

          <aside className="card lg:col-span-4 space-y-3 h-fit">
            <div className="flex items-center justify-between border-b border-zinc-100 pb-2.5 dark:border-zinc-800">
              <h3 className="text-sm font-semibold">Recent Mic, Phone &amp; Proctoring Warnings</h3>
              <span className="text-xs text-zinc-400 tabular-nums">{events.data?.length ?? 0}</span>
            </div>
            {micWarnings.length > 0 && (
              <div className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                <Mic size={13} /> {micWarnings.length} microphone alert(s) logged recently
              </div>
            )}
            {!events.data?.length ? (
              <EmptyState text="No proctoring warnings recorded" />
            ) : (
              <div className="max-h-[34rem] divide-y divide-zinc-100 overflow-y-auto pr-1 dark:divide-zinc-800">
                {events.data.map((ev: any) => (
                  <div key={ev._id} className="py-2.5 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-zinc-900 dark:text-white">{ev.student?.name ?? "User"}</span>
                      <StatusBadge
                        label={ev.type === "possible_phone" ? "PHONE DETECTED" : ev.type.replace(/_/g, " ")}
                        tone={ev.type === "possible_phone" || ev.severity === "high" ? "danger" : ev.severity === "medium" ? "warning" : "neutral"}
                      />
                    </div>
                    <div className="text-zinc-500">{ev.description || "-"}</div>
                    <div className="text-[11px] text-zinc-400">{fmt(ev.createdAt)}</div>
                  </div>
                ))}
              </div>
            )}
          </aside>
        </div>
      )}

      {tab === "performance" && (
        <DataTable
          rows={sessList.filter((s: any) => !search.trim() || `${s.candidateName ?? ""} ${s.rollNo ?? ""} ${s.title ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))}
          rowKey={(s: any) => s._id}
          loading={sessions.isLoading}
          searchPlaceholder="Search user name, ID, or assessment…"
          searchValue={(s: any) => `${s.candidateName ?? ""} ${s.rollNo ?? ""} ${s.title ?? ""} ${s.terminationReason ?? ""}`}
          emptyText="No sessions match these filters"
          filters={
            <div className="flex flex-wrap gap-1 rounded-xl border border-slate-200/80 bg-slate-50/70 p-1 dark:border-slate-800 dark:bg-slate-950/60">
              {(["all", "active", "completed", "terminated"] as const).map(key => (
                <button
                  key={key}
                  type="button"
                  className={sessionFilter === key ? "btn !py-1 !px-2.5 text-xs capitalize" : "btn-ghost !border-0 !bg-transparent !shadow-none !py-1 !px-2.5 text-xs capitalize"}
                  onClick={() => setSessionFilter(key)}
                >
                  {key}
                </button>
              ))}
            </div>
          }
          columns={[
            {
              key: "candidate",
              label: "User",
              sortValue: (s: any) => s.candidateName ?? "",
              render: (s: any) => (
                <div>
                  <div className="font-semibold">{s.candidateName || "-"}</div>
                  <div className="text-xs text-slate-500">{s.rollNo || s.email || s.candidateId}</div>
                </div>
              ),
            },
            {
              key: "session",
              label: "Mode / Session",
              sortValue: (s: any) => s.title ?? "",
              render: (s: any) => (
                <div>
                  <StatusBadge label={s.mode === "interview" ? "Virtual Interview" : "Online Exam"} tone={s.mode === "interview" ? "indigo" : "info"} />
                  <div className="mt-1 text-xs font-medium">{s.title}</div>
                  {s.interviewerName && <div className="text-[11px] text-slate-500">Interviewer: {s.interviewerName}</div>}
                </div>
              ),
            },
            {
              key: "status",
              label: "Status",
              render: (s: any) => {
                const warn = s.status === "active" && (s.suspiciousCount ?? 0) > 0;
                return <StatusBadge label={warn ? "Warning" : s.status} tone={s.status === "terminated" ? "danger" : warn ? "warning" : s.status === "completed" ? "success" : "indigo"} />;
              },
            },
            {
              key: "media",
              label: "Cam / Mic",
              render: (s: any) => (
                <div className="text-[11px] space-y-0.5">
                  <div>Cam: <b className={s.cameraStatus === "disconnected" ? "text-red-600" : ""}>{s.cameraStatus || "-"}</b></div>
                  <div>Mic: <b className={["revoked", "muted", "noise_warning"].includes(s.micStatus) ? "text-amber-600" : ""}>{s.micStatus || "-"}</b></div>
                </div>
              ),
            },
            {
              key: "flags",
              label: "Warnings",
              sortValue: (s: any) => s.suspiciousCount ?? 0,
              render: (s: any) => <span className={`font-semibold ${(s.suspiciousCount ?? 0) > 0 ? "text-amber-600" : "text-slate-400"}`}>{s.suspiciousCount ?? 0}</span>,
            },
            {
              key: "mobile",
              label: "Phone",
              render: (s: any) => s.mobileDetected ? <StatusBadge label="Detected" tone="danger" /> : <span className="text-xs text-slate-400">Clear</span>,
            },
            {
              key: "perf",
              label: "Live Performance & Evaluation",
              render: (s: any) => (
                <div className="space-y-1 text-xs">
                  <div className="font-medium">{formatPerformance(s)}</div>
                  {s.terminationReason && <div className="text-[11px] text-red-600">{s.terminationReason}</div>}
                </div>
              ),
            },
            {
              key: "actions",
              label: "",
              className: "text-right w-28",
              render: (s: any) => s.mode === "interview" ? (
                <div className="flex justify-end gap-1">
                  {s.status === "active" && <Link to={`/interview/${s._id}`} className="btn-ghost !py-1 !px-2 text-xs">Room</Link>}
                  <button
                    type="button"
                    className="btn !py-1 !px-2 text-xs"
                    onClick={() => setEvaluating({
                      _id: s._id,
                      title: s.title,
                      user: s.candidateName,
                      rating: s.performance?.rating ?? 7,
                      recommendation: s.performance?.recommendation ?? "pending",
                      feedback: s.performance?.feedback ?? "",
                    })}
                  >
                    <Star size={12} /> Score
                  </button>
                </div>
              ) : null,
            },
          ]}
        />
      )}

      {tab === "events" && (
        <div className="space-y-6">
          <DataTable
            rows={events.data ?? []}
            rowKey={(e: any) => e._id}
            loading={events.isLoading}
            searchPlaceholder="Search user, event type, or description…"
            searchValue={(e: any) => `${e.student?.name ?? ""} ${e.type} ${e.description ?? ""}`}
            emptyText="No proctoring or microphone warnings logged"
            filters={
              <select className="input !w-44 !py-1.5 text-xs" value={eventReviewFilter} onChange={e => setEventReviewFilter(e.target.value)}>
                <option value="">All review states</option>
                <option value="pending">Pending review</option>
                <option value="confirmed">Confirmed</option>
                <option value="false_positive">False positives</option>
                <option value="dismissed">Dismissed</option>
              </select>
            }
            columns={[
              { key: "time", label: "Time", sortValue: (e: any) => e.createdAt, render: (e: any) => <span className="text-xs text-slate-500 whitespace-nowrap">{fmt(e.createdAt)}</span> },
              { key: "student", label: "User", sortValue: (e: any) => e.student?.name ?? "", render: (e: any) => <span>{e.student?.name} <span className="text-xs text-slate-400">{e.student?.rollNo}</span></span> },
              { key: "event", label: "Event & Description", render: (e: any) => <div><span className="font-mono text-xs font-semibold">{e.type}</span><div className="text-xs text-slate-500">{e.description || "-"}</div></div> },
              { key: "severity", label: "Severity", render: (e: any) => <StatusBadge label={e.severity} tone={e.severity === "high" ? "danger" : e.severity === "medium" ? "warning" : "info"} /> },
              { key: "review", label: "Review", render: (e: any) => <span className="text-xs capitalize">{e.review?.status?.replace("_", " ")}</span> },
              {
                key: "actions",
                label: "",
                className: "text-right w-12",
                render: (e: any) => (
                  <DropdownMenu
                    actions={[
                      { label: "Confirm Violation", onClick: () => reviewEvent(e._id, "confirmed") },
                      { label: "Mark False Positive", onClick: () => reviewEvent(e._id, "false_positive") },
                      { label: "Dismiss", onClick: () => reviewEvent(e._id, "dismissed") },
                      ...(admin ? [{ label: "Delete Event", danger: true, onClick: () => delEvent(e._id) }] : []),
                    ]}
                  />
                ),
              },
            ]}
          />

          <DataTable
            rows={appeals.data ?? []}
            rowKey={(a: any) => a._id}
            emptyText="No user appeals submitted"
            columns={[
              { key: "date", label: "Date", render: (a: any) => <span className="text-xs text-slate-500">{fmt(a.createdAt)}</span> },
              { key: "student", label: "User", render: (a: any) => <span>{a.student?.name} <span className="text-xs text-slate-400">{a.student?.rollNo}</span></span> },
              { key: "reason", label: "Appeal Reason", render: (a: any) => <span className="text-xs">{a.reason}</span> },
              { key: "status", label: "Status", render: (a: any) => <StatusBadge label={a.status} tone={a.status === "upheld" ? "success" : a.status === "rejected" ? "danger" : "warning"} /> },
              {
                key: "actions",
                label: "",
                className: "text-right w-12",
                render: (a: any) => admin ? (
                  <DropdownMenu actions={[{ label: "Resolve Appeal", onClick: () => setResolving({ ...a, status: "upheld", response: a.response ?? "" }) }]} />
                ) : null,
              },
            ]}
          />
        </div>
      )}

      {evaluating && (
        <Modal title={`Interview Performance — ${evaluating.user}`} subtitle={evaluating.title} onClose={() => setEvaluating(null)}>
          <div className="grid grid-cols-2 gap-3">
            <FormInput label="Rating (1-10)" type="number" min={1} max={10} value={evaluating.rating} onChange={e => setEvaluating({ ...evaluating, rating: e.target.value })} />
            <SelectField label="Recommendation" value={evaluating.recommendation} onChange={e => setEvaluating({ ...evaluating, recommendation: e.target.value })}>
              <option value="pending">Pending</option>
              <option value="strong_hire">Strong Hire</option>
              <option value="hire">Hire</option>
              <option value="hold">Hold</option>
              <option value="no_hire">No Hire</option>
            </SelectField>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Interviewer Evaluation Feedback</label>
            <textarea className="input h-24" placeholder="Communication, problem solving, live coding notes…" value={evaluating.feedback} onChange={e => setEvaluating({ ...evaluating, feedback: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setEvaluating(null)}>Cancel</button>
            <button type="button" className="btn" onClick={saveEvaluation}>Save Evaluation</button>
          </div>
        </Modal>
      )}

      {adding && (
        <Modal title="Log Proctoring / Microphone Incident" onClose={() => setAdding(null)}>
          <SelectField label="Examination" value={adding.exam} onChange={e => setAdding({ ...adding, exam: e.target.value })}>
            {exams.data?.map((ex: any) => <option key={ex._id} value={ex._id}>{ex.title}</option>)}
          </SelectField>
          <SelectField label="User" value={adding.student} onChange={e => setAdding({ ...adding, student: e.target.value })}>
            {students.data?.map((st: any) => <option key={st._id} value={st._id}>{st.name} ({st.rollNo || st.email})</option>)}
          </SelectField>
          <SelectField label="Event Type" value={adding.type} onChange={e => setAdding({ ...adding, type: e.target.value })}>
            {eventTypes.map(t => <option key={t} value={t}>{t}</option>)}
          </SelectField>
          <FormInput label="Note" placeholder="Incident details…" value={adding.note} onChange={e => setAdding({ ...adding, note: e.target.value })} />
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setAdding(null)}>Cancel</button><button className="btn" onClick={addManual}>Save Incident</button></div>
        </Modal>
      )}

      {resolving && (
        <Modal title="Resolve User Appeal" subtitle={resolving.reason} onClose={() => setResolving(null)}>
          <SelectField label="Decision" value={resolving.status} onChange={e => setResolving({ ...resolving, status: e.target.value })}>
            <option value="upheld">Uphold Appeal</option>
            <option value="rejected">Reject Appeal</option>
          </SelectField>
          <textarea className="input h-24" placeholder="Decision rationale…" value={resolving.response} onChange={e => setResolving({ ...resolving, response: e.target.value })} />
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setResolving(null)}>Cancel</button><button className="btn" onClick={resolveAppeal}>Save Decision</button></div>
        </Modal>
      )}
    </Page>
  );
}
