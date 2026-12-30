import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Calendar, CheckCircle2, Clock, Copy, Mail, Plus, ShieldAlert, Video,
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
    queryKey: ["iv-students", sa ? "all" : activeCol || "all"],
    queryFn: () => get("/admin/users", { ...(!sa && activeCol ? { collegeId: activeCol } : {}), role: "student", pageSize: 500 }),
    enabled: staff,
  });

  const [tab, setTab] = useState<InterviewTab>("all");
  const [createOpen, setCreateOpen] = useState(false);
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

  // Handle deep-link ?action=schedule
  useEffect(() => {
    const action = sp.get("action");
    if (action === "schedule" && staff) {
      setFormError("");
      setIdempotencyKey(newIdempotencyKey());
      setCreateOpen(true);
      sp.delete("action");
      setSp(sp, { replace: true });
    }
  }, [sp, staff]);

  const lmsRoomUrlOf = (iv: any) => `${window.location.origin}/interview/${iv?._id}`;

  const filteredStudents = useMemo(() => {
    if (!sa || !activeCol) return students;
    return students.filter((s: any) => String(s.collegeId?._id ?? s.collegeId ?? "") === String(activeCol));
  }, [students, sa, activeCol]);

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

  const copyRoomUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Interview room link copied", url);
    } catch {
      toast.info("Copy interview room link", url);
    }
  };

  const shareByEmail = async (iv: any) => {
    setSharingId(iv._id);
    try {
      const res = await send(`/interviews/${iv._id}/share-email`, {});
      if (res?.status === "skipped") {
        toast.info("Invitation logged (SMTP/Resend not configured)", `Saved notice for ${res.recipient}.`);
      } else {
        toast.success("Invitation sent", `LMS Interview link emailed to ${res?.recipient}.`);
      }
    } catch (e: any) {
      toast.error("Email failed", e?.message || "Could not send invitation email");
    } finally {
      setSharingId(null);
    }
  };

  const createInterviewMeeting = async (e?: React.FormEvent) => {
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

    if (activeCol && f.candidateId) {
      const candObj = students.find((s: any) => String(s._id) === String(f.candidateId));
      const candColId = String(candObj?.collegeId?._id ?? candObj?.collegeId ?? "");
      if (candObj && candColId && candColId !== String(activeCol)) {
        const colName = (colleges.data ?? []).find((c: any) => String(c._id) === String(activeCol))?.name || "selected college";
        setFormError(`You selected college "${colName}", but candidate "${candObj.name}" belongs to "${candObj.collegeId?.name || "another college"}".`);
        return;
      }
    }

    const durationMin = Math.max(5, Math.round((endDt.getTime() - startDt.getTime()) / 60000));
    setBusy(true);
    try {
      const created = await send("/interviews", {
        ...(activeCol ? { collegeId: activeCol } : {}),
        createGoogleMeet: false,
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
      const msg = err?.message || "Could not create interview meeting.";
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

  return (
    <Page
      title="Virtual Interviews"
      subtitle="Conduct proctored live interviews inside Smart Campus LMS with exam-level AI & tab-switch protection"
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
            label: "LMS Interview Room",
            render: (iv: any) => {
              const closed = iv.status === "completed" || iv.status === "cancelled" || iv.status === "terminated";
              return (
                <div className="flex items-center gap-1.5">
                  <Link
                    to={`/interview/${iv._id}`}
                    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                      closed
                        ? "border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-700 dark:text-zinc-400"
                        : "border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300"
                    }`}
                  >
                    <Video size={12} className="shrink-0" />
                    <span>{closed ? "View Room" : staff ? "Launch Interview" : "Join Interview"}</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => copyRoomUrl(lmsRoomUrlOf(iv))}
                    className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                    title="Copy interview room link"
                  >
                    <Copy size={13} />
                  </button>
                </div>
              );
            },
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
                  {!closed && (
                    <button
                      type="button"
                      className="btn !px-2.5 !py-1 text-xs"
                      onClick={() => nav(`/interview/${iv._id}`)}
                    >
                      <Video size={12} /> {staff ? "Launch" : "Join"}
                    </button>
                  )}
                  <DropdownMenu
                    actions={[
                      { label: "View Details", onClick: () => setViewMeeting(iv) },
                      { label: "Copy Interview Link", onClick: () => copyRoomUrl(lmsRoomUrlOf(iv)) },
                      ...(staff && !closed ? [{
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
        title="Create Virtual Interview Meeting"
        subtitle="Creates a proctored LMS Interview Room with examination-grade monitoring (webcam AI phone guard, tab switch & fullscreen enforcement)."
        size="lg"
      >
        <form onSubmit={createInterviewMeeting} className="space-y-4">
          {formError && (
            <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              <ShieldAlert size={15} className="mt-0.5 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {filteredStudents.length > 0 && (
            <SelectField
              label="Select Registered Candidate (optional)"
              value={f.candidateId}
              onChange={e => {
                setFormError("");
                const u = filteredStudents.find((s: any) => s._id === e.target.value);
                setF(prev => ({
                  ...prev,
                  candidateId: e.target.value,
                  ...(u ? { candidateName: u.name, candidateEmail: u.email } : {}),
                }));
              }}
            >
              <option value="">Enter candidate details manually below…</option>
              {filteredStudents.map((s: any) => (
                <option key={s._id} value={s._id}>
                  {s.name} ({s.email}){sa && s.collegeId?.name ? ` — ${s.collegeId.name}` : ""}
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
              {busy ? "Creating Meeting…" : "Create Interview Meeting"}
            </button>
          </div>
        </form>
      </Modal>
      )}

      {/* Meeting Created Success Modal */}
      {successMeeting && (
      <Modal
        onClose={() => setSuccessMeeting(null)}
        title="Interview Room created"
        subtitle="Built-in Smart Campus Google Meet UI with exam-level candidate proctoring enabled."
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
                LMS Interview Room Link
              </label>
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                <Link
                  to={`/interview/${successMeeting._id}`}
                  className="flex-1 truncate font-mono text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  {lmsRoomUrlOf(successMeeting)}
                </Link>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-3 pt-1">
              <Link to={`/interview/${successMeeting._id}`} className="btn text-xs">
                <Video size={13} /> Launch Room
              </Link>
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => copyRoomUrl(lmsRoomUrlOf(successMeeting))}
              >
                <Copy size={13} /> Copy Room Link
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={sharingId === successMeeting._id}
                onClick={() => shareByEmail(successMeeting)}
              >
                <Mail size={13} /> {sharingId === successMeeting._id ? "Sending…" : "Share via Email"}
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

            <div className="space-y-2 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
              <div className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">LMS Virtual Interview Room</div>
              <div className="truncate font-mono text-xs text-zinc-800 dark:text-zinc-200">{lmsRoomUrlOf(viewMeeting)}</div>
              <div className="flex flex-wrap gap-2 pt-1">
                {viewMeeting.status !== "completed" && viewMeeting.status !== "cancelled" && viewMeeting.status !== "terminated" && (
                  <Link to={`/interview/${viewMeeting._id}`} className="btn !py-1.5 text-xs">
                    <Video size={12} /> {staff ? "Launch Room" : "Join Interview"}
                  </Link>
                )}
                <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => copyRoomUrl(lmsRoomUrlOf(viewMeeting))}>
                  <Copy size={12} /> Copy Room Link
                </button>
                {staff && viewMeeting.status !== "completed" && viewMeeting.status !== "cancelled" && viewMeeting.status !== "terminated" && (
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
    </Page>
  );
}
