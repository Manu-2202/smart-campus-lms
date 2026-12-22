import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertCircle, Calendar, CheckCircle2, Clock, Copy, ExternalLink,
  Mail, Plus, ShieldAlert, Video,
} from "lucide-react";
import { get, send } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";
import {
  DataTable, DropdownMenu, FormInput, Modal, Page, SelectField,
  StatusBadge, useConfirm, useToast,
} from "../components/ui";

type InterviewTab = "all" | "upcoming" | "completed" | "cancelled";

const fmtDateOnly = (v?: string) =>
  v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const fmtTimeRange = (start?: string, end?: string) => {
  if (!start) return "—";
  const opts: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  const s = new Date(start).toLocaleTimeString("en-IN", opts);
  const e = end ? new Date(end).toLocaleTimeString("en-IN", opts) : "";
  return e ? `${s} – ${e}` : s;
};

const statusLabel = (st: string) => {
  if (st === "scheduled") return "Upcoming";
  if (st === "in_progress") return "In Progress";
  if (st === "completed") return "Completed";
  if (st === "cancelled") return "Cancelled";
  if (st === "terminated") return "Terminated";
  return st;
};

const statusTone = (st: string): "info" | "indigo" | "success" | "danger" | "neutral" => {
  if (st === "completed") return "success";
  if (st === "in_progress") return "indigo";
  if (st === "terminated" || st === "cancelled") return "danger";
  return "info";
};

const newIdempotencyKey = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export default function VirtualInterviews() {
  const { me } = useAuth();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const [collegeId, setCollegeId] = useState("");
  const activeCol = sa ? collegeId : (me?.collegeId ?? "");

  const { data: interviews = [], isLoading } = useQuery({
    queryKey: ["interviews", staff ? activeCol || "all" : "mine"],
    queryFn: () => get("/interviews", staff && activeCol ? { collegeId: activeCol } : {}),
  });

  const { data: students = [] } = useQuery({
    queryKey: ["iv-students", activeCol || "all"],
    queryFn: () => get("/admin/users", { ...(activeCol ? { collegeId: activeCol } : {}), role: "student", pageSize: 200 }),
    enabled: staff,
  });

  const googleStatus = useQuery({
    queryKey: ["google-meet-status"],
    queryFn: () => get("/interviews/google/status"),
    enabled: staff,
  });

  const [tab, setTab] = useState<InterviewTab>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [successMeeting, setSuccessMeeting] = useState<any>(null);
  const [viewMeeting, setViewMeeting] = useState<any>(null);
  const [formError, setFormError] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);

  const blankForm = {
    candidateId: "",
    title: "",
    candidateName: "",
    candidateEmail: "",
    date: "",
    startTime: "",
    endTime: "",
    description: "",
  };
  const [f, setF] = useState(blankForm);

  // Handle deep-link ?action=schedule or Google OAuth redirect result
  useEffect(() => {
    const action = sp.get("action");
    const gState = sp.get("google");
    if (action === "schedule" && staff) {
      setFormError("");
      setIdempotencyKey(newIdempotencyKey());
      setCreateOpen(true);
      sp.delete("action");
      setSp(sp, { replace: true });
    }
    if (gState === "connected") {
      toast.success("Google Calendar connected", "You can now create live Google Meet interview links.");
      qc.invalidateQueries({ queryKey: ["google-meet-status"] });
      sp.delete("google");
      setSp(sp, { replace: true });
    } else if (gState === "error") {
      toast.error("Google connection failed", sp.get("reason") || "Could not authorize Google Calendar.");
      sp.delete("google");
      sp.delete("reason");
      setSp(sp, { replace: true });
    }
  }, [sp, staff]);

  const openCreateModal = () => {
    setF(blankForm);
    setFormError("");
    setIdempotencyKey(newIdempotencyKey());
    setCreateOpen(true);
  };

  const counts = useMemo(() => {
    const list: any[] = interviews;
    return {
      all: list.length,
      upcoming: list.filter(i => i.status === "scheduled" || i.status === "in_progress").length,
      completed: list.filter(i => i.status === "completed").length,
      cancelled: list.filter(i => i.status === "cancelled" || i.status === "terminated").length,
    };
  }, [interviews]);

  const filteredRows = useMemo(() => {
    const list: any[] = interviews;
    if (tab === "upcoming") return list.filter(i => i.status === "scheduled" || i.status === "in_progress");
    if (tab === "completed") return list.filter(i => i.status === "completed");
    if (tab === "cancelled") return list.filter(i => i.status === "cancelled" || i.status === "terminated");
    return list;
  }, [interviews, tab]);

  const copyMeetUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Google Meet link copied", url);
    } catch {
      toast.info("Copy Google Meet link", url);
    }
  };

  const shareByEmail = async (iv: any) => {
    if (!iv?.googleMeetUrl) {
      toast.warning("No Meet link", "This interview has no Google Meet URL to share.");
      return;
    }
    setSharingId(iv._id);
    try {
      const res = await send(`/interviews/${iv._id}/share-email`, {});
      if (res?.status === "skipped") {
        toast.info("Email logged (SMTP/Resend not configured)", `Saved notice for ${res.recipient}. Configure RESEND_API_KEY in .env to deliver emails.`);
      } else {
        toast.success("Invitation sent", `Google Meet link emailed to ${res?.recipient}.`);
      }
    } catch (e: any) {
      toast.error("Email failed", e?.message || "Could not send invitation email");
    } finally {
      setSharingId(null);
    }
  };

  const createGoogleMeet = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setFormError("");

    if (!f.title.trim() || f.title.trim().length < 2) {
      setFormError("Please enter an interview title (at least 2 characters).");
      return;
    }
    if (!f.candidateName.trim()) {
      setFormError("Please enter the candidate's full name.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.candidateEmail.trim())) {
      setFormError("Please enter a valid candidate email address.");
      return;
    }
    if (!f.date || !f.startTime || !f.endTime) {
      setFormError("Please select the interview date, start time, and end time.");
      return;
    }

    const startDt = new Date(`${f.date}T${f.startTime}`);
    const endDt = new Date(`${f.date}T${f.endTime}`);
    if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
      setFormError("Invalid interview date or time.");
      return;
    }
    if (endDt <= startDt) {
      setFormError("End time must be after start time.");
      return;
    }

    const durationMin = Math.max(5, Math.round((endDt.getTime() - startDt.getTime()) / 60000));
    setBusy(true);
    try {
      const created = await send("/interviews", {
        ...(activeCol ? { collegeId: activeCol } : {}),
        createGoogleMeet: true,
        idempotencyKey,
        title: f.title.trim(),
        candidateId: f.candidateId || undefined,
        candidateName: f.candidateName.trim(),
        candidateEmail: f.candidateEmail.trim().toLowerCase(),
        scheduledAt: startDt.toISOString(),
        endTime: endDt.toISOString(),
        durationMin,
        description: f.description.trim() || undefined,
      });

      setCreateOpen(false);
      setF(blankForm);
      setSuccessMeeting(created);
      qc.invalidateQueries({ queryKey: ["interviews"] });
    } catch (err: any) {
      const msg = err?.message || "Could not create Google Meet meeting.";
      setFormError(msg);
    } finally {
      setBusy(false);
    }
  };

  const markCompleted = async (iv: any) => {
    try {
      await send(`/interviews/${iv._id}/complete`, {});
      toast.success("Interview completed", `"${iv.title}" marked as completed.`);
      if (viewMeeting?._id === iv._id) setViewMeeting((p: any) => p ? { ...p, status: "completed" } : p);
      qc.invalidateQueries({ queryKey: ["interviews"] });
    } catch (e: any) {
      toast.error("Update failed", e?.message || "Could not mark completed");
    }
  };

  const cancelInterview = async (iv: any) => {
    const ok = await confirm({
      variant: "warning",
      title: `Cancel "${iv.title}"?`,
      description: "The interview status will change to Cancelled and its calendar booking will be closed.",
      confirmLabel: "Cancel Interview",
    });
    if (!ok) return;
    try {
      await send(`/interviews/${iv._id}/cancel`, {}, "PATCH");
      toast.success("Interview cancelled");
      if (viewMeeting?._id === iv._id) setViewMeeting((p: any) => p ? { ...p, status: "cancelled" } : p);
      qc.invalidateQueries({ queryKey: ["interviews"] });
    } catch (e: any) {
      toast.error("Cancel failed", e?.message || "Could not cancel interview");
    }
  };

  const deleteInterview = async (iv: any) => {
    const ok = await confirm({
      variant: "delete",
      title: `Delete "${iv.title}"?`,
      description: "This removes the interview record permanently.",
      confirmLabel: "Delete Interview",
    });
    if (!ok) return;
    try {
      await send(`/interviews/${iv._id}`, {}, "DELETE");
      toast.success("Interview deleted");
      if (viewMeeting?._id === iv._id) setViewMeeting(null);
      qc.invalidateQueries({ queryKey: ["interviews"] });
    } catch (e: any) {
      toast.error("Delete failed", e?.message);
    }
  };

  const connectGoogleOAuth = async () => {
    try {
      const res = await get("/interviews/google/auth-url");
      if (res?.url) window.location.href = res.url;
    } catch (e: any) {
      toast.error("Google OAuth unavailable", e?.message || "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend .env");
    }
  };

  const gConf = googleStatus.data;

  return (
    <Page
      title="Interviews"
      subtitle="Schedule candidate interviews, generate Google Meet links, and track interview status"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {sa && (
            <select
              className="input !w-44 text-xs"
              value={collegeId}
              onChange={e => setCollegeId(e.target.value)}
            >
              <option value="">All Tutors</option>
              {colleges.data?.map((c: any) => (
                <option key={c._id} value={c._id}>{c.name}</option>
              ))}
            </select>
          )}
          {staff && (
            <button
              type="button"
              onClick={() => setSetupOpen(true)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                gConf?.configured
                  ? "border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100/70 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300"
                  : "border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100/70 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${gConf?.configured ? "bg-emerald-500" : "bg-amber-500"}`} />
              {gConf?.configured ? "Google Meet Connected" : "Google Setup"}
            </button>
          )}
          {staff && (
            <button type="button" className="btn text-xs" onClick={openCreateModal}>
              <Plus size={15} /> Create New Meeting
            </button>
          )}
        </div>
      }
    >
      {/* Status Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
        {(
          [
            { id: "all", label: "All Interviews", count: counts.all },
            { id: "upcoming", label: "Upcoming Interviews", count: counts.upcoming },
            { id: "completed", label: "Completed Interviews", count: counts.completed },
            { id: "cancelled", label: "Cancelled Interviews", count: counts.cancelled },
          ] as const
        ).map(t => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/80"
              }`}
            >
              <span>{t.label}</span>
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                active ? "bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900" : "bg-zinc-200/70 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
              }`}>
                {t.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Interviews Table */}
      <DataTable
        rows={filteredRows}
        rowKey={(iv: any) => iv._id}
        loading={isLoading}
        pageSize={10}
        searchPlaceholder="Search candidate name, email, interview title, or Meet link…"
        searchValue={(iv: any) =>
          `${iv.candidateName ?? iv.candidate?.name ?? ""} ${iv.candidateEmail ?? iv.candidate?.email ?? ""} ${iv.title ?? ""} ${iv.googleMeetUrl ?? ""}`
        }
        emptyText="No interviews match the selected view"
        columns={[
          {
            key: "candidateName",
            label: "Candidate Name",
            sortValue: (iv: any) => iv.candidateName || iv.candidate?.name || "",
            render: (iv: any) => (
              <div className="font-medium text-zinc-900 dark:text-white">
                {iv.candidateName || iv.candidate?.name || "—"}
              </div>
            ),
          },
          {
            key: "candidateEmail",
            label: "Candidate Email",
            sortValue: (iv: any) => iv.candidateEmail || iv.candidate?.email || "",
            render: (iv: any) => (
              <span className="text-xs text-zinc-600 dark:text-zinc-300">
                {iv.candidateEmail || iv.candidate?.email || "—"}
              </span>
            ),
          },
          {
            key: "title",
            label: "Interview Title",
            sortValue: (iv: any) => iv.title || "",
            render: (iv: any) => (
              <div className="max-w-xs">
                <div className="truncate font-semibold text-zinc-900 dark:text-white">{iv.title}</div>
                {iv.description && <div className="truncate text-[11px] text-zinc-500">{iv.description}</div>}
              </div>
            ),
          },
          {
            key: "date",
            label: "Interview Date",
            sortValue: (iv: any) => new Date(iv.scheduledAt).getTime(),
            render: (iv: any) => (
              <span className="whitespace-nowrap text-xs text-zinc-700 dark:text-zinc-300">
                {fmtDateOnly(iv.scheduledAt)}
              </span>
            ),
          },
          {
            key: "time",
            label: "Interview Time",
            render: (iv: any) => (
              <span className="whitespace-nowrap text-xs tabular-nums text-zinc-600 dark:text-zinc-400">
                {fmtTimeRange(iv.scheduledAt, iv.endTime)}
              </span>
            ),
          },
          {
            key: "meet",
            label: "Google Meet Link",
            render: (iv: any) =>
              iv.googleMeetUrl ? (
                <div className="flex items-center gap-1.5">
                  <a
                    href={iv.googleMeetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-[200px] items-center gap-1 truncate rounded-md border border-indigo-200 bg-indigo-50/70 px-2 py-1 text-[11px] font-medium text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300"
                  >
                    <Video size={12} className="shrink-0" />
                    <span className="truncate">{iv.googleMeetUrl.replace("https://", "")}</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => copyMeetUrl(iv.googleMeetUrl)}
                    className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                    title="Copy Google Meet link"
                  >
                    <Copy size={13} />
                  </button>
                </div>
              ) : (
                <span className="text-xs text-zinc-400">—</span>
              ),
          },
          {
            key: "status",
            label: "Interview Status",
            sortValue: (iv: any) => iv.status,
            render: (iv: any) => (
              <div className="space-y-0.5">
                <StatusBadge label={statusLabel(iv.status)} tone={statusTone(iv.status)} />
                {iv.status === "terminated" && iv.terminationReason && (
                  <div className="text-[10px] font-medium text-red-600">{iv.terminationReason}</div>
                )}
              </div>
            ),
          },
          {
            key: "actions",
            label: "Actions",
            className: "text-right",
            render: (iv: any) => {
              const closed = iv.status === "completed" || iv.status === "cancelled" || iv.status === "terminated";
              return (
                <div className="flex items-center justify-end gap-1.5">
                  {!closed && iv.googleMeetUrl && (
                    <a
                      href={iv.googleMeetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn !px-2.5 !py-1 text-xs"
                    >
                      <ExternalLink size={12} /> Join
                    </a>
                  )}
                  {!closed && !iv.googleMeetUrl && (
                    <button
                      type="button"
                      className="btn !px-2.5 !py-1 text-xs"
                      onClick={() => nav(`/interview/${iv._id}`)}
                    >
                      <ExternalLink size={12} /> Room
                    </button>
                  )}
                  <DropdownMenu
                    actions={[
                      { label: "View Details", onClick: () => setViewMeeting(iv) },
                      ...(iv.googleMeetUrl ? [{ label: "Copy Google Meet Link", onClick: () => copyMeetUrl(iv.googleMeetUrl) }] : []),
                      ...(staff && iv.googleMeetUrl && !closed ? [{
                        label: sharingId === iv._id ? "Sending Email…" : "Share via Email",
                        onClick: () => shareByEmail(iv),
                      }] : []),
                      ...(staff && !closed ? [
                        { label: "Mark Completed", onClick: () => markCompleted(iv) },
                        { label: "Cancel Interview", danger: true, onClick: () => cancelInterview(iv) },
                      ] : []),
                      ...(staff ? [{ label: "Delete", danger: true, onClick: () => deleteInterview(iv) }] : []),
                    ]}
                  />
                </div>
              );
            },
          },
        ]}
      />

      {/* Create New Meeting Modal */}
      {createOpen && (
      <Modal
        onClose={() => { if (!busy) setCreateOpen(false); }}
        title="Create New Meeting"
        subtitle="Creates a Google Calendar conference and generates an official Google Meet joining link."
        size="lg"
      >
        <form onSubmit={createGoogleMeet} className="space-y-4">
          {!gConf?.configured && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
              <div className="space-y-1">
                <div className="font-semibold">Google Calendar / Meet API is not configured yet</div>
                <p className="text-amber-800/90 dark:text-amber-300/90">
                  Real Google Meet links require backend OAuth 2.0 credentials (<code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>, and <code>GOOGLE_REFRESH_TOKEN</code> or connected account).{" "}
                  <button type="button" onClick={() => setSetupOpen(true)} className="font-semibold underline">
                    View setup instructions
                  </button>
                </p>
              </div>
            </div>
          )}

          {formError && (
            <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              <ShieldAlert size={15} className="mt-0.5 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {students.length > 0 && (
            <SelectField
              label="Select Registered Candidate (optional)"
              value={f.candidateId}
              onChange={e => {
                const u = students.find((s: any) => s._id === e.target.value);
                setF(prev => ({
                  ...prev,
                  candidateId: e.target.value,
                  ...(u ? { candidateName: u.name, candidateEmail: u.email } : {}),
                }));
              }}
            >
              <option value="">Enter candidate details manually below…</option>
              {students.map((s: any) => (
                <option key={s._id} value={s._id}>
                  {s.name} ({s.email})
                </option>
              ))}
            </SelectField>
          )}

          <FormInput
            label="Interview Title *"
            placeholder="e.g. Frontend Engineer Technical Interview"
            value={f.title}
            onChange={e => setF(p => ({ ...p, title: e.target.value }))}
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <FormInput
              label="Candidate Name *"
              placeholder="e.g. Priya Sharma"
              value={f.candidateName}
              onChange={e => setF(p => ({ ...p, candidateName: e.target.value }))}
            />
            <FormInput
              label="Candidate Email *"
              type="email"
              placeholder="e.g. priya@example.com"
              value={f.candidateEmail}
              onChange={e => setF(p => ({ ...p, candidateEmail: e.target.value }))}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <FormInput
              label="Interview Date *"
              type="date"
              value={f.date}
              onChange={e => setF(p => ({ ...p, date: e.target.value }))}
            />
            <FormInput
              label="Start Time *"
              type="time"
              value={f.startTime}
              onChange={e => setF(p => ({ ...p, startTime: e.target.value }))}
            />
            <FormInput
              label="End Time *"
              type="time"
              value={f.endTime}
              onChange={e => setF(p => ({ ...p, endTime: e.target.value }))}
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Interview Description (optional)
            </label>
            <textarea
              className="input h-20"
              placeholder="Interview agenda, topics, or panel notes…"
              value={f.description}
              onChange={e => setF(p => ({ ...p, description: e.target.value }))}
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
            <button type="button" className="btn-ghost text-xs" disabled={busy} onClick={() => setCreateOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn text-xs" disabled={busy}>
              <Video size={14} />
              {busy ? "Creating Google Meet…" : "Create Google Meet Meeting"}
            </button>
          </div>
        </form>
      </Modal>
      )}

      {/* Meeting Created Success Modal */}
      {successMeeting && (
      <Modal
        onClose={() => setSuccessMeeting(null)}
        title="Meeting successfully created"
        subtitle="Only the Google Meet joining link is generated and shared with candidates."
        size="md"
      >
        <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 dark:border-emerald-900/50 dark:bg-emerald-950/30">
              <CheckCircle2 size={22} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
              <div className="min-w-0 text-xs">
                <div className="font-semibold text-zinc-900 dark:text-white">{successMeeting.title}</div>
                <div className="text-zinc-600 dark:text-zinc-300">
                  Candidate: <b>{successMeeting.candidateName || successMeeting.candidate?.name}</b>
                </div>
                <div className="text-zinc-500 dark:text-zinc-400">
                  {fmtDateOnly(successMeeting.scheduledAt)} · {fmtTimeRange(successMeeting.scheduledAt, successMeeting.endTime)}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Google Meet Joining Link
              </label>
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                <a
                  href={successMeeting.googleMeetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 truncate font-mono text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  {successMeeting.googleMeetUrl}
                </a>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-3 pt-1">
              <button
                type="button"
                className="btn text-xs"
                onClick={() => copyMeetUrl(successMeeting.googleMeetUrl)}
              >
                <Copy size={13} /> Copy Google Meet Link
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={sharingId === successMeeting._id}
                onClick={() => shareByEmail(successMeeting)}
              >
                <Mail size={13} /> {sharingId === successMeeting._id ? "Sending…" : "Share via Email"}
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => {
                  const m = successMeeting;
                  setSuccessMeeting(null);
                  setViewMeeting(m);
                }}
              >
                View Interview
              </button>
            </div>
          </div>
      </Modal>
      )}

      {/* View Interview Modal */}
      {viewMeeting && (
      <Modal
        onClose={() => setViewMeeting(null)}
        title={viewMeeting?.title || "Interview Details"}
        size="md"
      >
        <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div>
                <div className="font-semibold text-zinc-900 dark:text-white">
                  {viewMeeting.candidateName || viewMeeting.candidate?.name || "—"}
                </div>
                <div className="text-zinc-500">{viewMeeting.candidateEmail || viewMeeting.candidate?.email || "—"}</div>
              </div>
              <StatusBadge label={statusLabel(viewMeeting.status)} tone={statusTone(viewMeeting.status)} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200/80 p-2.5 dark:border-zinc-800">
                <Calendar size={14} className="text-zinc-400" />
                <div>
                  <div className="text-[10px] uppercase text-zinc-400">Date</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-200">{fmtDateOnly(viewMeeting.scheduledAt)}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200/80 p-2.5 dark:border-zinc-800">
                <Clock size={14} className="text-zinc-400" />
                <div>
                  <div className="text-[10px] uppercase text-zinc-400">Time</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-200">{fmtTimeRange(viewMeeting.scheduledAt, viewMeeting.endTime)}</div>
                </div>
              </div>
            </div>

            {viewMeeting.description && (
              <div className="rounded-lg border border-zinc-200/80 p-3 text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
                {viewMeeting.description}
              </div>
            )}

            {viewMeeting.googleMeetUrl && (
              <div className="space-y-2 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
                <div className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">Google Meet Joining Link</div>
                <div className="truncate font-mono text-xs text-zinc-800 dark:text-zinc-200">{viewMeeting.googleMeetUrl}</div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <a href={viewMeeting.googleMeetUrl} target="_blank" rel="noopener noreferrer" className="btn !py-1.5 text-xs">
                    <ExternalLink size={12} /> Open Meet
                  </a>
                  <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => copyMeetUrl(viewMeeting.googleMeetUrl)}>
                    <Copy size={12} /> Copy Google Meet Link
                  </button>
                  {staff && (
                    <button
                      type="button"
                      className="btn-ghost !py-1.5 text-xs"
                      disabled={sharingId === viewMeeting._id}
                      onClick={() => shareByEmail(viewMeeting)}
                    >
                      <Mail size={12} /> Share via Email
                    </button>
                  )}
                </div>
              </div>
            )}

            {staff && viewMeeting.status !== "completed" && viewMeeting.status !== "cancelled" && viewMeeting.status !== "terminated" && (
              <div className="flex justify-end gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
                <button type="button" className="btn-ghost text-xs text-red-600" onClick={() => cancelInterview(viewMeeting)}>
                  Cancel Interview
                </button>
                <button type="button" className="btn text-xs" onClick={() => markCompleted(viewMeeting)}>
                  Mark Completed
                </button>
              </div>
            )}
          </div>
      </Modal>
      )}

      {/* Google Calendar / Meet Configuration Modal */}
      {setupOpen && (
      <Modal
        onClose={() => setSetupOpen(false)}
        title="Google Calendar & Meet Configuration"
        subtitle="Connect OAuth 2.0 credentials on the backend so administrators can generate genuine Google Meet links."
        size="md"
      >
        <div className="space-y-3.5 text-xs text-zinc-600 dark:text-zinc-300">
          <div className="rounded-xl border border-zinc-200/80 bg-zinc-50 p-3 space-y-1.5 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex justify-between">
              <span>OAuth Client Credentials</span>
              <StatusBadge label={gConf?.hasClientCreds ? "Configured" : "Missing"} tone={gConf?.hasClientCreds ? "success" : "warning"} />
            </div>
            <div className="flex justify-between">
              <span>Calendar Refresh Token</span>
              <StatusBadge label={gConf?.hasRefreshToken ? "Connected" : "Missing"} tone={gConf?.hasRefreshToken ? "success" : "warning"} />
            </div>
            {gConf?.accountEmail && (
              <div className="flex justify-between">
                <span>Authorized Google Account</span>
                <span className="font-medium text-zinc-900 dark:text-white">{gConf.accountEmail}</span>
              </div>
            )}
          </div>

          <ol className="list-decimal space-y-1.5 pl-4 leading-relaxed">
            <li>Open Google Cloud Console, enable <b>Google Calendar API</b>, and create an <b>OAuth 2.0 Web Client</b>.</li>
            <li>Add this Authorized Redirect URI in Google Cloud Console:
              <div className="mt-1 rounded border border-zinc-200 bg-zinc-50 px-2 py-1 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-900">
                {gConf?.redirectUri || "http://localhost:4000/api/interviews/google/callback"}
              </div>
            </li>
            <li>Set <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>, and optionally <code>GOOGLE_REFRESH_TOKEN</code> in backend <code>.env</code> and restart the API server.</li>
          </ol>

          {sa && gConf?.hasClientCreds && (
            <div className="flex justify-end pt-1">
              <button type="button" className="btn text-xs" onClick={connectGoogleOAuth}>
                <Video size={13} /> {gConf?.hasRefreshToken ? "Re-connect Google Account" : "Connect Google Account"}
              </button>
            </div>
          )}
        </div>
      </Modal>
      )}
    </Page>
  );
}
