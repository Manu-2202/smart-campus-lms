import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { io } from "socket.io-client";
import { get, send } from "../lib/api";
import { useAuth, isAdmin, isSuperAdmin } from "../lib/auth";
import {
  DataTable, DropdownMenu, FormInput, Modal, Page,
  SelectField, StatusBadge, fmt, useConfirm, useToast,
} from "../components/ui";

const eventTypes = [
  "tab_switch", "window_blur", "camera_lost", "camera_restored",
  "mic_revoked", "mic_restored", "multiple_faces", "face_missing",
  "looking_away", "possible_phone", "fullscreen_exit", "clipboard_attempt",
];

function formatPerformance(s: any): string {
  const p = s?.performance;
  if (!p) return "-";
  if (typeof p === "string") return p;
  if (s.mode === "interview") {
    const parts: string[] = [];
    if (p.rating != null) parts.push(`Rating ${p.rating}/5`);
    if (p.recommendation && p.recommendation !== "pending") parts.push(String(p.recommendation).replace("_", " "));
    if (p.identityVerified) parts.push("ID Verified");
    return parts.join(" · ") || "-";
  }
  if (p.score != null && p.maxScore != null) {
    return `${p.score}/${p.maxScore} (${p.percent ?? 0}% · ${p.grade ?? (p.passed ? "Pass" : "Fail")})`;
  }
  return "-";
}

export default function Monitor() {
  const { me } = useAuth();
  const [sp] = useSearchParams();
  const admin = isAdmin(me?.role);
  const sa = isSuperAdmin(me?.role);
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();

  const [live, setLive] = useState(0);
  const [sessionFilter, setSessionFilter] = useState<"all" | "active" | "completed" | "terminated">(
    (sp.get("filter") && ["all", "active", "completed", "terminated"].includes(sp.get("filter")!) ? sp.get("filter") : "all") as any
  );
  const [modeFilter, setModeFilter] = useState<"" | "examination" | "interview">((sp.get("mode") as any) || "");
  const [collegeFilter, setCollegeFilter] = useState("");
  const [eventReviewFilter, setEventReviewFilter] = useState("");
  const [adding, setAdding] = useState<any>(null);
  const [resolving, setResolving] = useState<any>(null);

  useEffect(() => {
    const f = sp.get("filter");
    if (f && ["all", "active", "completed", "terminated"].includes(f)) setSessionFilter(f as any);
    const m = sp.get("mode");
    if (m === "examination" || m === "interview") setModeFilter(m);
    else if (!m) setModeFilter("");
  }, [sp]);

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const sessions = useQuery({
    queryKey: ["monitor-sessions", collegeFilter, modeFilter, sessionFilter],
    queryFn: () => get("/proctoring/sessions", {
      ...(collegeFilter ? { collegeId: collegeFilter } : {}),
      ...(modeFilter ? { mode: modeFilter } : {}),
      filter: sessionFilter,
    }),
  });
  const events = useQuery({
    queryKey: ["events", eventReviewFilter, collegeFilter],
    queryFn: () => get("/proctoring/events", { pageSize: 100, review: eventReviewFilter, ...(collegeFilter ? { collegeId: collegeFilter } : {}) }),
  });
  const appeals = useQuery({ queryKey: ["appeals"], queryFn: () => get("/proctoring/appeals") });
  const exams = useQuery({ queryKey: ["exam-list"], queryFn: () => get("/examinations", { pageSize: 100 }), enabled: admin });
  const students = useQuery({ queryKey: ["students-list"], queryFn: () => get("/admin/users", { role: "student", pageSize: 100 }), enabled: admin });

  useEffect(() => {
    const s = io({ withCredentials: true });
    const refresh = () => {
      setLive(n => n + 1);
      qc.invalidateQueries({ queryKey: ["monitor-sessions"] });
      qc.invalidateQueries({ queryKey: ["events"] });
    };
    s.on("proctor:event", refresh);
    s.on("attempt:final", refresh);
    s.on("interview:event", refresh);
    s.on("interview:terminated", refresh);
    s.on("interview:completed", refresh);
    return () => { s.close(); };
  }, [qc]);

  const review = async (id: string, status: string) => {
    try {
      await send(`/proctoring/events/${id}/review`, { status }, "PATCH");
      toast.success("Review updated", `Marked as ${status.replace("_", " ")}.`);
      qc.invalidateQueries({ queryKey: ["events"] });
    } catch (e: any) { toast.error("Failed", e.message); }
  };

  const delEvent = async (id: string) => {
    const ok = await confirm({ variant: "delete", title: "Delete event record?", description: "This permanently removes the proctoring log item.", confirmLabel: "Delete" });
    if (!ok) return;
    await send(`/proctoring/events/${id}`, {}, "DELETE");
    toast.success("Event deleted");
    qc.invalidateQueries({ queryKey: ["events"] });
  };

  const addManual = async () => {
    try {
      await send("/proctoring/events/manual", adding);
      toast.success("Incident recorded");
      setAdding(null);
      qc.invalidateQueries({ queryKey: ["events"] });
      qc.invalidateQueries({ queryKey: ["monitor-sessions"] });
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

  const delAppeal = async (id: string) => {
    const ok = await confirm({ variant: "delete", title: "Delete appeal?", confirmLabel: "Delete" });
    if (!ok) return;
    await send(`/proctoring/appeals/${id}`, {}, "DELETE");
    toast.success("Appeal deleted");
    qc.invalidateQueries({ queryKey: ["appeals"] });
  };

  const sessList = sessions.data ?? [];

  return (
    <Page
      title="Proctoring & Session Monitor"
      subtitle={`Live updates: ${live} · Webcam & browser monitoring (No screen recording)`}
      actions={
        <div className="flex flex-wrap gap-2">
          {sa && (
            <select className="input !w-44 text-xs" value={collegeFilter} onChange={e => setCollegeFilter(e.target.value)}>
              <option value="">All Colleges</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </select>
          )}
          <select className="input !w-44 text-xs" value={modeFilter} onChange={e => setModeFilter(e.target.value as any)}>
            <option value="">All Modes</option>
            <option value="examination">Online Examination</option>
            <option value="interview">Virtual Interview</option>
          </select>
          {admin && (
            <button
              className="btn text-xs"
              onClick={() => setAdding({ exam: exams.data?.[0]?._id ?? "", student: students.data?.[0]?._id ?? "", type: "tab_switch", note: "" })}
            >
              + Log Incident
            </button>
          )}
        </div>
      }
    >
      {/* Sessions Table */}
      <DataTable
        rows={sessList}
        rowKey={(s: any) => s._id}
        loading={sessions.isLoading}
        searchPlaceholder="Search candidate name, ID, or assessment…"
        searchValue={(s: any) => `${s.candidateName ?? ""} ${s.rollNo ?? ""} ${s.title ?? ""} ${s.terminationReason ?? ""}`}
        emptyText="No sessions match the selected filters"
        filters={
          <div className="flex flex-wrap gap-1 rounded-xl border border-slate-200/80 bg-slate-50/70 p-1 dark:border-slate-800 dark:bg-slate-950/60">
            {([
              ["all", "All"],
              ["active", "Active"],
              ["completed", "Completed"],
              ["terminated", "Terminated"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={sessionFilter === key ? "btn !py-1 !px-2.5 text-xs" : "btn-ghost !border-0 !bg-transparent !shadow-none !py-1 !px-2.5 text-xs"}
                onClick={() => setSessionFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        }
        columns={[
          {
            key: "candidate",
            label: "Candidate",
            sortValue: (s: any) => s.candidateName ?? "",
            render: (s: any) => (
              <div>
                <div className="font-semibold text-slate-900 dark:text-white">{s.candidateName || "-"}</div>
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
            sortValue: (s: any) => s.status,
            render: (s: any) => {
              const warningState = s.status === "active" && (s.suspiciousCount ?? 0) > 0;
              return (
                <StatusBadge
                  label={warningState ? "Warning" : s.status}
                  tone={s.status === "terminated" ? "danger" : warningState ? "warning" : s.status === "completed" ? "success" : s.status === "active" ? "indigo" : "neutral"}
                />
              );
            },
          },
          {
            key: "camera",
            label: "Camera",
            render: (s: any) => (
              <span className={`text-xs capitalize ${s.cameraStatus === "lost" || s.cameraStatus === "revoked" ? "font-semibold text-red-600" : "text-slate-600 dark:text-slate-300"}`}>
                {s.cameraStatus || "unknown"}
              </span>
            ),
          },
          {
            key: "flags",
            label: "Flags",
            sortValue: (s: any) => s.suspiciousCount ?? 0,
            render: (s: any) => <span className={`font-semibold ${(s.suspiciousCount ?? 0) > 0 ? "text-amber-600" : "text-slate-500"}`}>{s.suspiciousCount ?? 0}</span>,
          },
          {
            key: "mobile",
            label: "Mobile Phone",
            render: (s: any) => s.mobileDetected ? <StatusBadge label="Detected" tone="danger" /> : <span className="text-xs text-slate-400">Clear</span>,
          },
          {
            key: "reason",
            label: "Termination Reason",
            render: (s: any) => s.terminationReason ? <span className="text-xs font-medium text-red-600">{s.terminationReason}</span> : <span className="text-xs text-slate-400">-</span>,
          },
          {
            key: "perf",
            label: "Performance / Outcome",
            render: (s: any) => <span className="text-xs">{formatPerformance(s)}</span>,
          },
        ]}
      />

      {/* Event Log Table */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300">Detailed Proctoring Events ({events.data?.length ?? 0})</h3>
        <DataTable
          rows={events.data ?? []}
          rowKey={(e: any) => e._id}
          loading={events.isLoading}
          searchPlaceholder="Search candidate, event type, or description…"
          searchValue={(e: any) => `${e.student?.name ?? ""} ${e.type} ${e.description ?? ""}`}
          emptyText="No suspicious activity events logged"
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
            { key: "candidate", label: "Candidate", sortValue: (e: any) => e.student?.name ?? "", render: (e: any) => <span>{e.student?.name} <span className="text-xs text-slate-400">{e.student?.rollNo}</span></span> },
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
                    { label: "Confirm Violation", onClick: () => review(e._id, "confirmed") },
                    { label: "Mark False Positive", onClick: () => review(e._id, "false_positive") },
                    { label: "Dismiss", onClick: () => review(e._id, "dismissed") },
                    ...(admin ? [{ label: "Delete Event", danger: true, onClick: () => delEvent(e._id) }] : []),
                  ]}
                />
              ),
            },
          ]}
        />
      </div>

      {/* Student Appeals */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300">Candidate Appeals ({appeals.data?.length ?? 0})</h3>
        <DataTable
          rows={appeals.data ?? []}
          rowKey={(a: any) => a._id}
          emptyText="No candidate appeals submitted"
          columns={[
            { key: "date", label: "Date", render: (a: any) => <span className="text-xs text-slate-500">{fmt(a.createdAt)}</span> },
            { key: "student", label: "Candidate", render: (a: any) => <span>{a.student?.name} <span className="text-xs text-slate-400">{a.student?.rollNo}</span></span> },
            { key: "reason", label: "Reason", render: (a: any) => <span className="text-xs">{a.reason}</span> },
            { key: "status", label: "Status", render: (a: any) => <StatusBadge label={a.status} tone={a.status === "upheld" ? "success" : a.status === "rejected" ? "danger" : "warning"} /> },
            {
              key: "actions",
              label: "",
              className: "text-right w-12",
              render: (a: any) => admin ? (
                <DropdownMenu
                  actions={[
                    { label: "Resolve Appeal", onClick: () => setResolving({ ...a, status: "upheld", response: a.response ?? "" }) },
                    { label: "Delete Appeal", danger: true, onClick: () => delAppeal(a._id) },
                  ]}
                />
              ) : null,
            },
          ]}
        />
      </div>

      {adding && (
        <Modal title="Log Proctoring Incident" onClose={() => setAdding(null)}>
          <SelectField label="Examination" value={adding.exam} onChange={e => setAdding({ ...adding, exam: e.target.value })}>
            {exams.data?.map((ex: any) => <option key={ex._id} value={ex._id}>{ex.title}</option>)}
          </SelectField>
          <SelectField label="Candidate" value={adding.student} onChange={e => setAdding({ ...adding, student: e.target.value })}>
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
        <Modal title="Resolve Candidate Appeal" subtitle={resolving.reason} onClose={() => setResolving(null)}>
          <SelectField label="Decision" value={resolving.status} onChange={e => setResolving({ ...resolving, status: e.target.value })}>
            <option value="upheld">Uphold Appeal</option>
            <option value="rejected">Reject Appeal</option>
          </SelectField>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Response to Candidate</label>
            <textarea className="input h-24" placeholder="Decision rationale…" value={resolving.response} onChange={e => setResolving({ ...resolving, response: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setResolving(null)}>Cancel</button><button className="btn" onClick={resolveAppeal}>Save Decision</button></div>
        </Modal>
      )}
    </Page>
  );
}
