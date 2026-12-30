import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertCircle, Calendar as CalendarIcon, CheckCircle2, ChevronLeft, ChevronRight,
  Clock, Copy, Edit3, ExternalLink, Film, Globe2, List, Mail, MonitorPlay,
  Play, Plus, Radio, Share2, ShieldAlert, Trash2, Upload, Users, Video,
} from "lucide-react";
import { get, send, uploadRaw } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";
import {
  DataTable, DropdownMenu, EmptyState, FormInput, Modal,
  Page, SelectField, StatusBadge, ToggleSwitch,
  useConfirm, useToast,
} from "../components/ui";
import { StudentAssigner } from "../components/StudentAssigner";

type ClassTab = "all" | "create" | "publish" | "recordings";

function fmtDurSec(sec?: number) {
  const s = Math.max(0, Math.floor(sec ?? 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

const fmtDate = (v?: string) =>
  v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const fmtTime = (v?: string) =>
  v ? new Date(v).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "—";

const toDateInput = (v?: string) => {
  if (!v) return "";
  const d = new Date(v);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

const toTimeInput = (v?: string) => {
  if (!v) return "";
  const d = new Date(v);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(11, 16);
};

const STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled",
  live: "Live",
  completed: "Completed",
  cancelled: "Cancelled",
};

const STATUS_TONE: Record<string, "info" | "success" | "neutral" | "danger"> = {
  scheduled: "info",
  live: "success",
  completed: "neutral",
  cancelled: "danger",
};

const newIdempotencyKey = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export default function OnlineClasses() {
  const { me } = useAuth();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const validTabs: ClassTab[] = staff ? ["all", "create", "publish"] : ["all", "recordings"];
  const urlTab = sp.get("tab") as ClassTab | null;
  const activeTab: ClassTab = urlTab && validTabs.includes(urlTab) ? urlTab : "all";
  const setTab = (next: ClassTab) => setSp({ tab: next }, { replace: true });

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const [collegeId, setCollegeId] = useState("");
  const activeCol = sa ? collegeId : (me?.collegeId ?? "");

  const classes = useQuery({
    queryKey: ["online-classes", staff ? activeCol || "all" : "mine"],
    queryFn: () => get("/online-classes", staff && activeCol ? { collegeId: activeCol } : {}),
    refetchInterval: 10_000,
    refetchOnMount: "always",
  });

  const dashboard = useQuery({
    queryKey: ["online-classes-dashboard", activeCol || "all"],
    queryFn: () => get("/online-classes/dashboard", activeCol ? { collegeId: activeCol } : {}),
    enabled: staff,
  });

  const googleStatus = useQuery({
    queryKey: ["google-meet-status"],
    queryFn: () => get("/interviews/google/status"),
    enabled: staff,
  });

  const staffRecordings = useQuery({
    queryKey: ["online-classes-recordings", activeCol || "all"],
    queryFn: () => get("/online-classes/recordings/list", activeCol ? { collegeId: activeCol } : {}),
    enabled: staff,
    refetchInterval: 10_000,
    refetchOnMount: "always",
  });

  const publishedRecordings = useQuery({
    queryKey: ["online-classes-published-recordings", activeCol || "all"],
    queryFn: () => get("/online-classes/recordings/published", staff && activeCol ? { collegeId: activeCol } : {}),
    enabled: !!me,
    refetchInterval: 10_000,
    refetchOnMount: "always",
  });

  const studentsQuery = useQuery({
    queryKey: ["oc-students", sa ? "all" : activeCol || "all"],
    queryFn: () => get("/admin/users", { ...(!sa && activeCol ? { collegeId: activeCol } : {}), role: "student", pageSize: 500 }),
    enabled: staff,
  });

  const blankForm = () => ({
    title: "",
    subject: "",
    instructorName: me?.name ?? "",
    instructorEmail: me?.email ?? "",
    description: "",
    date: "",
    startTime: "",
    endTime: "",
    assignedUsers: [] as string[],
    instructions: "",
    notifyUsers: true,
    createGoogleMeet: false,
  });

  const [f, setF] = useState<any>(blankForm);
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);

  const [viewMode, setViewMode] = useState<"table" | "calendar">("table");
  const [statusFilter, setStatusFilter] = useState<"all" | "live" | "upcoming" | "completed" | "published" | "cancelled">("all");
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [successClass, setSuccessClass] = useState<any>(null);
  const [viewClass, setViewClass] = useState<any>(null);
  const [editClass, setEditClass] = useState<any>(null);
  const [enrollClass, setEnrollClass] = useState<any>(null);
  const [enrollSelection, setEnrollSelection] = useState<string[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [savingEnroll, setSavingEnroll] = useState(false);
  const [enrollError, setEnrollError] = useState("");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [targetMap, setTargetMap] = useState<Record<string, string[]>>({});
  const [pubBusyId, setPubBusyId] = useState<string | null>(null);
  const [uploadingForId, setUploadingForId] = useState<string | null>(null);
  const [publishModalClass, setPublishModalClass] = useState<any>(null);
  const [publishUsersSelection, setPublishUsersSelection] = useState<string[]>([]);
  const [publishModalError, setPublishModalError] = useState("");
  const [watchRec, setWatchRec] = useState<{ title: string; subtitle?: string; url: string } | null>(null);

  useEffect(() => {
    if (me && !f.instructorName && !f.instructorEmail) {
      setF((p: any) => ({ ...p, instructorName: me.name ?? "", instructorEmail: me.email ?? "" }));
    }
  }, [me]);

  const rows: any[] = classes.data ?? [];

  const counts = useMemo(() => ({
    all: rows.length,
    upcoming: rows.filter(r => r.status === "scheduled").length,
    live: rows.filter(r => r.status === "live").length,
    completed: rows.filter(r => r.status === "completed").length,
    published: rows.filter(r => !!r.recordingPublished).length,
    cancelled: rows.filter(r => r.status === "cancelled").length,
  }), [rows]);

  const filteredRows = useMemo(() => {
    if (statusFilter === "upcoming") return rows.filter(r => r.status === "scheduled");
    if (statusFilter === "live") return rows.filter(r => r.status === "live");
    if (statusFilter === "completed") return rows.filter(r => r.status === "completed");
    if (statusFilter === "published") return rows.filter(r => !!r.recordingPublished);
    if (statusFilter === "cancelled") return rows.filter(r => r.status === "cancelled");
    return rows;
  }, [rows, statusFilter]);

  const meetUrlOf = (c: any) => c?.googleMeetUrl || c?.meetUrl || "";
  const lmsClassUrlOf = (c: any) => `${window.location.origin}/class/${c?._id}`;

  const getSelectedCollegesForClass = (c: any): string[] => {
    const homeId = String(c.collegeId?._id ?? c.collegeId ?? "");
    const stored = targetMap[c._id] ?? (c.publishedCollegeIds ?? []).map((x: any) => String(x?._id ?? x)).filter(Boolean);
    return [...new Set([homeId, ...stored].filter(Boolean))];
  };

  const toggleExtraCollege = (classObj: any, colId: string) => {
    const homeId = String(classObj.collegeId?._id ?? classObj.collegeId ?? "");
    if (colId === homeId) return; // Home created college stays default
    const cur = getSelectedCollegesForClass(classObj);
    const next = cur.includes(colId) ? cur.filter(x => x !== colId) : [...cur, colId];
    setTargetMap(prev => ({ ...prev, [classObj._id]: [...new Set([homeId, ...next])] }));
  };

  const openPublishModal = (c: any) => {
    const existingUsers = (c.publishedUserIds ?? []).map((x: any) => String(x?._id ?? x)).filter(Boolean);
    const enrolledUsers = (c.assignedUsers ?? []).map((x: any) => String(x?._id ?? x)).filter(Boolean);
    setPublishUsersSelection(existingUsers.length ? existingUsers : enrolledUsers);
    setPublishModalError("");
    setPublishModalClass(c);
  };

  const publishRecording = async (c: any, published: boolean, targetUserIdsOverride?: string[]) => {
    setPublishModalError("");
    const targetCollegeIds = sa ? getSelectedCollegesForClass(c) : [String(c.collegeId?._id ?? c.collegeId)];
    if (published && targetUserIdsOverride && targetUserIdsOverride.length > 0) {
      const stuList: any[] = studentsQuery.data ?? [];
      const stuMap = new Map(stuList.map((s: any) => [String(s._id), s]));
      const colSet = new Set(targetCollegeIds.map(String));
      const mismatched = targetUserIdsOverride
        .map(id => stuMap.get(String(id)))
        .filter((s: any) => {
          if (!s) return false;
          const scid = String(s.collegeId?._id ?? s.collegeId ?? "");
          return !scid || !colSet.has(scid);
        });
      if (mismatched.length > 0) {
        const selectedColNames = targetCollegeIds
          .map(cid => {
            if (String(c.collegeId?._id ?? c.collegeId) === cid) return c.collegeId?.name;
            return (colleges.data ?? []).find((col: any) => String(col._id) === cid)?.name;
          })
          .filter(Boolean)
          .join(", ") || "selected college";
        const stuSummary = mismatched
          .slice(0, 3)
          .map((s: any) => `${s.name} (${s.collegeId?.name || "other college"})`)
          .join(", ");
        setPublishModalError(
          `You selected college (${selectedColNames}), but selected student(s) belong to another college: ${stuSummary}${mismatched.length > 3 ? ` +${mismatched.length - 3} more` : ""}. Check their college above or pick students from ${selectedColNames}.`
        );
        return;
      }
    }
    setPubBusyId(c._id);
    try {
      await send(`/online-classes/${c._id}/publish-recording`, {
        published,
        targetCollegeIds,
        ...(targetUserIdsOverride !== undefined ? { targetUserIds: targetUserIdsOverride } : {}),
      }, "PATCH");
      const targetCount = targetUserIdsOverride?.length ?? 0;
      toast.success(
        published ? "Class recording published" : "Class recording unpublished",
        published
          ? targetCount > 0
            ? `Published to ${targetCount} selected student(s).`
            : "Visible in user Recorded Classes tab for selected tutor(s)."
          : "Hidden from user Recorded Classes."
      );
      setPublishModalClass(null);
      qc.invalidateQueries({ queryKey: ["online-classes-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes-published-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes"] });
    } catch (e: any) {
      const msg = e?.message || "Could not update publish settings";
      if (publishModalClass) setPublishModalError(msg);
      else toast.error("Publish failed", msg);
    } finally {
      setPubBusyId(null);
    }
  };

  const deleteRecording = async (c: any, recId: string) => {
    const ok = await confirm({ variant: "delete", title: "Delete class recording?", confirmLabel: "Delete Recording" });
    if (!ok) return;
    try {
      await send(`/online-classes/${c._id}/recording/${recId}`, {}, "DELETE");
      toast.success("Recording deleted");
      qc.invalidateQueries({ queryKey: ["online-classes-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes-published-recordings"] });
    } catch (e: any) {
      toast.error("Delete failed", e?.message || "Could not delete recording");
    }
  };

  const uploadRecordingFile = async (c: any, file: File) => {
    if (!file || uploadingForId) return;
    setUploadingForId(c._id);
    try {
      await uploadRaw(`/online-classes/${c._id}/recording?filename=${encodeURIComponent(file.name)}`, file);
      toast.success("Recording uploaded", `"${c.title}" is now ready to publish.`);
      qc.invalidateQueries({ queryKey: ["online-classes-recordings"] });
      qc.invalidateQueries({ queryKey: ["online-classes"] });
    } catch (e: any) {
      toast.error("Upload failed", e?.message || "Could not upload class recording");
    } finally {
      setUploadingForId(null);
    }
  };

  const copyClassLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Class link copied", url);
    } catch {
      toast.info("Copy Class link", url);
    }
  };

  const shareInviteText = async (c: any) => {
    const url = lmsClassUrlOf(c);
    const text = [
      `Online Class: ${c.title}`,
      c.subject ? `Subject: ${c.subject}` : "",
      c.instructorName ? `Instructor: ${c.instructorName}` : "",
      `Date: ${fmtDate(c.scheduledAt)}`,
      `Time: ${fmtTime(c.scheduledAt)}${c.endTime ? ` – ${fmtTime(c.endTime)}` : ""}`,
      `Join Live Class: ${url}`,
    ].filter(Boolean).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Class invitation copied", "Share it directly with enrolled students.");
    } catch {
      toast.info("Class invitation", text);
    }
  };

  const sendEmailInvites = async (c: any) => {
    setSendingId(c._id);
    try {
      const res = await send(`/online-classes/${c._id}/share-email`, {});
      if (res?.emailSent > 0) {
        toast.success("Email invitations sent", `Delivered to ${res.emailSent} student(s).`);
      } else if (res?.emailSkipped > 0) {
        toast.info("In-app invitations sent", `Queued for ${res.recipients} student(s). Configure RESEND_API_KEY in .env for email delivery.`);
      } else {
        toast.info("Invitations processed", `${res?.recipients ?? 0} recipient(s) notified.`);
      }
    } catch (e: any) {
      toast.error("Invitation failed", e?.message || "Could not send email invitations");
    } finally {
      setSendingId(null);
    }
  };

  const openNewClassModal = () => {
    setF(blankForm());
    setFormError("");
    setIdempotencyKey(newIdempotencyKey());
    setCreateModalOpen(true);
  };

  const submitCreateClass = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setFormError("");

    if (!f.title.trim() || f.title.trim().length < 2) { setFormError("Please enter a class title (at least 2 characters)."); return; }
    if (!f.subject.trim()) { setFormError("Please enter the subject."); return; }
    if (!f.instructorName.trim()) { setFormError("Please enter the instructor name."); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.instructorEmail.trim())) { setFormError("Please enter a valid instructor email address."); return; }
    if (!f.date || !f.startTime || !f.endTime) { setFormError("Please choose the class date, start time, and end time."); return; }

    const startDt = new Date(`${f.date}T${f.startTime}`);
    const endDt = new Date(`${f.date}T${f.endTime}`);
    if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) { setFormError("Invalid class date or time."); return; }
    if (endDt <= startDt) { setFormError("End time must be after start time."); return; }

    if (activeCol && f.assignedUsers?.length) {
      const stuList: any[] = studentsQuery.data ?? [];
      const stuMap = new Map(stuList.map((s: any) => [String(s._id), s]));
      const mismatched = (f.assignedUsers as string[])
        .map(id => stuMap.get(String(id)))
        .filter((s: any) => s && String(s.collegeId?._id ?? s.collegeId ?? "") !== String(activeCol));
      if (mismatched.length > 0) {
        const colName = (colleges.data ?? []).find((c: any) => String(c._id) === String(activeCol))?.name || me?.college?.name || "selected college";
        const stuSummary = mismatched.slice(0, 3).map((s: any) => `${s.name} (${s.collegeId?.name || "other college"})`).join(", ");
        setFormError(`You selected college "${colName}", but selected student(s) belong to another college: ${stuSummary}.`);
        return;
      }
    }

    setBusy(true);
    try {
      const res = await send("/online-classes", {
        ...(activeCol ? { collegeId: activeCol } : {}),
        createGoogleMeet: false,
        idempotencyKey,
        title: f.title.trim(),
        subject: f.subject.trim(),
        instructorName: f.instructorName.trim(),
        instructorEmail: f.instructorEmail.trim().toLowerCase(),
        description: f.description.trim() || undefined,
        instructions: f.instructions.trim() || undefined,
        scheduledAt: startDt.toISOString(),
        endTime: endDt.toISOString(),
        assignedUsers: f.assignedUsers,
        notifyUsers: !!f.notifyUsers,
      });

      setCreateModalOpen(false);
      setF(blankForm());
      setIdempotencyKey(newIdempotencyKey());
      setSuccessClass(res.item);
      if (activeTab === "create") setTab("all");
      qc.invalidateQueries({ queryKey: ["online-classes"] });
      qc.invalidateQueries({ queryKey: ["online-classes-dashboard"] });
    } catch (err: any) {
      setFormError(err?.message || "Could not create online class.");
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (c: any, status: string) => {
    try {
      if (status === "cancelled") {
        const ok = await confirm({
          variant: "warning",
          title: `Cancel "${c.title}"?`,
          description: "Class status will become Cancelled and its Google Calendar conference will be cancelled.",
          confirmLabel: "Cancel Class",
        });
        if (!ok) return;
        await send(`/online-classes/${c._id}/cancel`, {}, "PATCH");
      } else {
        await send(`/online-classes/${c._id}`, { status }, "PATCH");
      }
      toast.success("Class status updated", `Marked as ${STATUS_LABEL[status] ?? status}.`);
      qc.invalidateQueries({ queryKey: ["online-classes"] });
      qc.invalidateQueries({ queryKey: ["online-classes-dashboard"] });
    } catch (e: any) {
      toast.error("Status update failed", e?.message);
    }
  };

  const openEditModal = (c: any) => {
    const endFallback = c.endTime || new Date(new Date(c.scheduledAt).getTime() + (c.durationMin || 60) * 60000).toISOString();
    setEditClass({
      _id: c._id,
      title: c.title ?? "",
      subject: c.subject ?? "",
      instructorName: c.instructorName ?? c.instructor?.name ?? "",
      instructorEmail: c.instructorEmail ?? c.instructor?.email ?? "",
      description: c.description ?? "",
      instructions: c.instructions ?? "",
      date: toDateInput(c.scheduledAt),
      startTime: toTimeInput(c.scheduledAt),
      endTime: toTimeInput(endFallback),
      status: c.status ?? "scheduled",
    });
  };

  const saveEdit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!editClass || savingEdit) return;
    const startDt = new Date(`${editClass.date}T${editClass.startTime}`);
    const endDt = new Date(`${editClass.date}T${editClass.endTime}`);
    if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime()) || endDt <= startDt) {
      toast.warning("Invalid schedule", "End time must be after start time.");
      return;
    }
    setSavingEdit(true);
    try {
      await send(`/online-classes/${editClass._id}`, {
        title: editClass.title.trim(),
        subject: editClass.subject.trim() || undefined,
        instructorName: editClass.instructorName.trim() || undefined,
        instructorEmail: editClass.instructorEmail.trim() || undefined,
        description: editClass.description.trim() || undefined,
        instructions: editClass.instructions.trim() || undefined,
        scheduledAt: startDt.toISOString(),
        endTime: endDt.toISOString(),
        status: editClass.status,
      }, "PATCH");
      toast.success("Class updated", "Changes saved and synced.");
      setEditClass(null);
      qc.invalidateQueries({ queryKey: ["online-classes"] });
      qc.invalidateQueries({ queryKey: ["online-classes-dashboard"] });
    } catch (err: any) {
      toast.error("Update failed", err?.message || "Could not update online class");
    } finally {
      setSavingEdit(false);
    }
  };

  const openEnrollModal = (c: any) => {
    setEnrollError("");
    setEnrollClass(c);
    setEnrollSelection((c.assignedUsers ?? []).map((u: any) => typeof u === "string" ? u : u._id));
  };

  const saveEnrollments = async () => {
    if (!enrollClass || savingEnroll) return;
    setEnrollError("");
    const homeColId = String(enrollClass.collegeId?._id ?? enrollClass.collegeId ?? "");
    const homeColName = enrollClass.collegeId?.name || "class college";
    if (homeColId && enrollSelection.length > 0) {
      const stuList: any[] = studentsQuery.data ?? [];
      const stuMap = new Map(stuList.map((s: any) => [String(s._id), s]));
      const mismatched = enrollSelection
        .map(id => stuMap.get(String(id)))
        .filter((s: any) => s && String(s.collegeId?._id ?? s.collegeId ?? "") !== homeColId);
      if (mismatched.length > 0) {
        const stuSummary = mismatched.slice(0, 3).map((s: any) => `${s.name} (${s.collegeId?.name || "other college"})`).join(", ");
        setEnrollError(`This class belongs to "${homeColName}", but selected student(s) belong to another college: ${stuSummary}.`);
        return;
      }
    }
    setSavingEnroll(true);
    try {
      const updated = await send(`/online-classes/${enrollClass._id}/enroll`, { studentIds: enrollSelection, mode: "replace" });
      toast.success("Enrollments updated", `${enrollSelection.length} student(s) assigned to "${enrollClass.title}".`);
      setEnrollClass(updated);
      qc.invalidateQueries({ queryKey: ["online-classes"] });
      qc.invalidateQueries({ queryKey: ["online-classes-dashboard"] });
      setEnrollClass(null);
    } catch (e: any) {
      setEnrollError(e?.message || "Enrollment update failed");
    } finally {
      setSavingEnroll(false);
    }
  };

  const delClass = async (c: any) => {
    const ok = await confirm({
      variant: "delete",
      title: `Delete "${c.title}"?`,
      description: "This removes the online class and cancels its Google Calendar event.",
      confirmLabel: "Delete Class",
    });
    if (!ok) return;
    try {
      await send(`/online-classes/${c._id}`, {}, "DELETE");
      toast.success("Online class deleted");
      if (viewClass?._id === c._id) setViewClass(null);
      qc.invalidateQueries({ queryKey: ["online-classes"] });
      qc.invalidateQueries({ queryKey: ["online-classes-dashboard"] });
    } catch (e: any) {
      toast.error("Delete failed", e?.message);
    }
  };

  const connectGoogleOAuth = async () => {
    try {
      const res = await get("/interviews/google/auth-url");
      if (res?.url) window.location.href = res.url;
    } catch (e: any) {
      toast.error("Google OAuth unavailable", e?.message || "Configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend .env");
    }
  };

  const calendarDays = useMemo(() => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ day: number | null; items: any[] }> = [];
    for (let i = 0; i < firstDay; i++) cells.push({ day: null, items: [] });
    for (let d = 1; d <= daysInMonth; d++) {
      const items = filteredRows.filter(c => {
        const dt = new Date(c.scheduledAt);
        return dt.getFullYear() === year && dt.getMonth() === month && dt.getDate() === d;
      });
      cells.push({ day: d, items });
    }
    return cells;
  }, [calMonth, filteredRows]);

  const gConf = googleStatus.data;
  const dash = dashboard.data;

  const renderCreateForm = (insideModal: boolean) => (
    <form onSubmit={submitCreateClass} className="space-y-4">
      <div className="flex items-start gap-2.5 rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-3 text-xs text-zinc-700 dark:border-indigo-900/60 dark:bg-indigo-950/30 dark:text-zinc-200">
        <Video size={16} className="mt-0.5 shrink-0 text-indigo-600" />
        <div>
          <div className="font-semibold text-zinc-900 dark:text-white">Launches Inside Smart Campus LMS With Auto-Recording</div>
          <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
            Classes run directly inside your LMS classroom (HD video, audio, screen share, live chat, participants) and automatically record into <b>Publish Class</b>.
          </p>
        </div>
      </div>

      {formError && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          <ShieldAlert size={15} className="mt-0.5 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <FormInput
          label="Class Title *"
          placeholder="e.g. Dynamic Programming Live Workshop"
          value={f.title}
          onChange={e => setF((p: any) => ({ ...p, title: e.target.value }))}
        />
        <FormInput
          label="Subject *"
          placeholder="e.g. Data Structures & Algorithms"
          value={f.subject}
          onChange={e => setF((p: any) => ({ ...p, subject: e.target.value }))}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <FormInput
          label="Instructor Name *"
          placeholder="e.g. Dr. Ramesh Kumar"
          value={f.instructorName}
          onChange={e => setF((p: any) => ({ ...p, instructorName: e.target.value }))}
        />
        <FormInput
          label="Instructor Email *"
          type="email"
          placeholder="e.g. instructor@college.edu"
          value={f.instructorEmail}
          onChange={e => setF((p: any) => ({ ...p, instructorEmail: e.target.value }))}
        />
      </div>

      <div>
        <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Class Description</label>
        <textarea
          className="input h-16"
          placeholder="Topics covered, learning objectives, and session agenda…"
          value={f.description}
          onChange={e => setF((p: any) => ({ ...p, description: e.target.value }))}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <FormInput
          label="Class Date *"
          type="date"
          value={f.date}
          onChange={e => setF((p: any) => ({ ...p, date: e.target.value }))}
        />
        <FormInput
          label="Start Time *"
          type="time"
          value={f.startTime}
          onChange={e => setF((p: any) => ({ ...p, startTime: e.target.value }))}
        />
        <FormInput
          label="End Time *"
          type="time"
          value={f.endTime}
          onChange={e => setF((p: any) => ({ ...p, endTime: e.target.value }))}
        />
      </div>

      <div className="space-y-2">
        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
          Select Students ({f.assignedUsers.length} selected · leave empty for all tutor students)
        </label>
        <StudentAssigner
          selected={f.assignedUsers}
          onChange={ids => setF((p: any) => ({ ...p, assignedUsers: ids }))}
          collegeId={activeCol || undefined}
          maxHeight="max-h-36"
        />
      </div>

      <div>
        <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
          Additional Instructions (optional)
        </label>
        <textarea
          className="input h-14"
          placeholder="Join 5 minutes early, keep microphone muted during lecture…"
          value={f.instructions}
          onChange={e => setF((p: any) => ({ ...p, instructions: e.target.value }))}
        />
      </div>

      <ToggleSwitch
        label="Send Student Invitations & Notifications"
        description="Automatically notify enrolled students with the live LMS classroom link."
        checked={!!f.notifyUsers}
        onChange={v => setF((p: any) => ({ ...p, notifyUsers: v }))}
      />

      <div className="flex items-center justify-end gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
        {insideModal && (
          <button type="button" className="btn-ghost text-xs" disabled={busy} onClick={() => setCreateModalOpen(false)}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn text-xs" disabled={busy}>
          <Video size={14} />
          {busy ? "Creating Online Class…" : "Create Live Class"}
        </button>
      </div>
    </form>
  );

  return (
    <Page
      title="Online Classes"
      subtitle={
        staff
          ? "Schedule live LMS classes, manage student enrollments, auto-record lectures, and monitor class status"
          : "View your enrolled online classes, join live LMS classrooms, and watch recorded lectures"
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {sa && (
            <select
              className="input !w-44 text-xs"
              value={collegeId}
              onChange={e => { setCollegeId(e.target.value); setF((p: any) => ({ ...p, assignedUsers: [] })); }}
            >
              <option value="">All Tutors</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </select>
          )}
          {staff && (activeTab === "all") && (
            <div className="flex rounded-lg border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-[#111114]">
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${viewMode === "table" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
              >
                <List size={12} /> Table
              </button>
              <button
                type="button"
                onClick={() => setViewMode("calendar")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${viewMode === "calendar" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
              >
                <CalendarIcon size={12} /> Calendar
              </button>
            </div>
          )}
          {staff && (
            <button type="button" className="btn text-xs" onClick={openNewClassModal}>
              <Plus size={15} /> Create New Class
            </button>
          )}
        </div>
      }
    >
      {/* Navigation Tabs */}
      {staff ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
          {[
            { id: "all", label: "All Classes", count: counts.all },
            { id: "create", label: "Create New Class" },
            { id: "publish", label: "Publish Class", count: (staffRecordings.data ?? []).length },
          ].map((t: any) => {
            const active = activeTab === t.id;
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
                {typeof t.count === "number" && (
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                    active ? "bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900" : "bg-zinc-200/70 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                  }`}>
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
          {[
            { id: "all", label: "Enrolled Classes", count: counts.all },
            { id: "recordings", label: "Recorded Classes", count: (publishedRecordings.data ?? []).length },
          ].map((t: any) => {
            const active = activeTab === t.id;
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
      )}

      {/* Staff View */}
      {staff ? (
        activeTab === "publish" ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">Publish Recorded Classes</h2>
                  <p className="text-xs text-zinc-500">
                    {sa
                      ? "Classes automatically record into this tab. By default each class publishes to its created college; you can also select remaining colleges below."
                      : "All auto-recorded classes for your tutor appear here. Publish to make recordings visible in the user Recorded Classes tab."}
                  </p>
                </div>
                <StatusBadge label={`${(staffRecordings.data ?? []).length} Recorded Class(es)`} tone="indigo" />
              </div>
            </div>

            {!(staffRecordings.data ?? []).length && !rows.some(r => r.status !== "cancelled") ? (
              <EmptyState
                text="No class recordings yet. Launch a class inside the LMS — recording starts automatically and appears here when you end the class."
                icon={Film}
              />
            ) : !(staffRecordings.data ?? []).length ? null : (
              <div className="grid gap-4 lg:grid-cols-2">
                {(staffRecordings.data ?? []).map((c: any) => {
                  const recs: any[] = [...(c.recordings ?? [])].sort(
                    (a, b) => new Date(b?.recordedAt || 0).getTime() - new Date(a?.recordedAt || 0).getTime()
                  );
                  const latest = recs[0];
                  const homeColId = String(c.collegeId?._id ?? c.collegeId ?? "");
                  const homeColName = c.collegeId?.name ?? "Created College";
                  const selectedCols = getSelectedCollegesForClass(c);
                  const remainingCols = (colleges.data ?? []).filter((col: any) => String(col._id) !== homeColId);
                  const selectedStuCount = (c.publishedUserIds ?? []).length;
                  const busyPub = pubBusyId === c._id;

                  return (
                    <div key={c._id} className="card space-y-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate font-semibold text-base text-zinc-900 dark:text-white">{c.title}</h3>
                            <StatusBadge label={c.recordingPublished ? "Published" : "Unpublished"} tone={c.recordingPublished ? "success" : "warning"} />
                            {(c.status === "completed" || Date.now() >= new Date(c.endTime || (new Date(c.scheduledAt).getTime() + (c.durationMin || 60) * 60000)).getTime()) && (
                              <StatusBadge label="End Time Completed" tone="neutral" />
                            )}
                            {selectedStuCount > 0 && (
                              <StatusBadge label={`${selectedStuCount} Selected Student(s)`} tone="indigo" />
                            )}
                          </div>
                          <div className="mt-0.5 text-xs text-zinc-500">
                            {c.subject ? `${c.subject} · ` : ""}{c.instructorName || c.instructor?.name || "Instructor"} · Home: <b>{homeColName}</b>
                          </div>
                        </div>
                        {latest?._id && (
                          <button
                            type="button"
                            onClick={() => deleteRecording(c, latest._id)}
                            className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                            title="Delete latest recording"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>

                      {latest?.url && (
                        <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-black dark:border-zinc-800">
                          <video src={latest.url} controls preload="metadata" className="aspect-video w-full" />
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
                        <span>Latest: {fmtDate(latest?.recordedAt || c.scheduledAt)} · {fmtTime(latest?.recordedAt || c.scheduledAt)} · {fmtDurSec(latest?.durationSec)}</span>
                        <span>{recs.length} clip(s) · {((latest?.sizeBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB</span>
                      </div>

                      {recs.length > 1 && (
                        <div className="space-y-1.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">All Recordings (Newest First)</div>
                          <div className="max-h-32 space-y-1 overflow-y-auto">
                            {recs.map((rec: any, idx: number) => (
                              <div key={rec._id || idx} className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 dark:bg-zinc-900">
                                <div className="min-w-0 truncate text-zinc-700 dark:text-zinc-200">
                                  <span className="font-medium">{idx === 0 ? "Latest Clip" : `Clip #${recs.length - idx}`}</span>
                                  {" · "}{fmtDate(rec.recordedAt)} {fmtTime(rec.recordedAt)} · {fmtDurSec(rec.durationSec)}
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  {rec.url && (
                                    <button
                                      type="button"
                                      onClick={() => setWatchRec({ title: `${c.title} (${idx === 0 ? "Latest" : `Clip #${recs.length - idx}`})`, subtitle: fmtDate(rec.recordedAt), url: rec.url })}
                                      className="rounded px-2 py-0.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                                    >
                                      Play
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => deleteRecording(c, rec._id)}
                                    className="rounded p-1 text-zinc-400 hover:text-red-600"
                                    title="Delete clip"
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Target Colleges Selection */}
                      <div className="space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
                        <div className="flex items-center gap-1.5 font-semibold text-zinc-700 dark:text-zinc-200">
                          <Globe2 size={13} className="text-indigo-500" />
                          <span>Publish Target Tutor / College Scope</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <label className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-xs font-medium text-indigo-800 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-200">
                            <input type="checkbox" checked readOnly className="h-3.5 w-3.5 accent-indigo-600" />
                            <span>{homeColName}</span>
                            <span className="text-[10px] opacity-75">(Default)</span>
                          </label>
                          {sa && remainingCols.map((col: any) => {
                            const checked = selectedCols.includes(String(col._id));
                            return (
                              <label
                                key={col._id}
                                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                                  checked
                                    ? "border-indigo-400 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-200"
                                    : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  className="h-3.5 w-3.5 accent-indigo-600"
                                  checked={checked}
                                  onChange={() => toggleExtraCollege(c, String(col._id))}
                                />
                                <span>{col.name}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                        {c.recordingPublished && (
                          <button
                            type="button"
                            disabled={busyPub}
                            onClick={() => publishRecording(c, false)}
                            className="btn-ghost text-xs text-red-600"
                          >
                            Unpublish
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyPub}
                          onClick={() => openPublishModal(c)}
                          className="btn text-xs"
                        >
                          <CheckCircle2 size={14} />
                          {busyPub ? "Saving…" : c.recordingPublished ? "Update Publish & Students" : "Publish Class Recording"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Also show existing non-cancelled classes that do not yet have a recording so staff can launch or upload one */}
            {(() => {
              const recordedIds = new Set((staffRecordings.data ?? []).map((x: any) => String(x._id)));
              const unrecorded = rows.filter(r => !recordedIds.has(String(r._id)) && r.status !== "cancelled");
              if (!unrecorded.length) return null;
              return (
                <div className="rounded-xl border border-zinc-200/80 bg-white p-4 space-y-3 dark:border-zinc-800 dark:bg-[#111114]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">Classes Awaiting Recording ({unrecorded.length})</h3>
                      <p className="text-xs text-zinc-500">Launch a class in the LMS to auto-record, or upload a recorded video file directly to publish it.</p>
                    </div>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {unrecorded.map((c: any) => (
                      <div key={c._id} className="rounded-xl border border-zinc-200/70 bg-zinc-50/70 p-3 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-900/40">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-sm text-zinc-900 dark:text-white">{c.title}</div>
                            <div className="truncate text-[11px] text-zinc-500">
                              {c.subject ? `${c.subject} · ` : ""}{c.instructorName || "Instructor"} · {c.collegeId?.name || ""}
                            </div>
                          </div>
                          <StatusBadge label={STATUS_LABEL[c.status] ?? c.status} tone={STATUS_TONE[c.status] ?? "info"} />
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          Scheduled: {fmtDate(c.scheduledAt)} · {fmtTime(c.scheduledAt)}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <Link to={`/class/${c._id}`} className="btn flex-1 justify-center !py-1.5 text-xs">
                            <Video size={13} /> Launch & Record
                          </Link>
                          <label className="btn-ghost cursor-pointer !py-1.5 text-xs">
                            <Upload size={13} />
                            {uploadingForId === c._id ? "Uploading…" : "Upload"}
                            <input
                              type="file"
                              accept="video/webm,video/mp4,video/*"
                              className="hidden"
                              disabled={!!uploadingForId}
                              onChange={e => {
                                const file = e.target.files?.[0];
                                if (file) void uploadRecordingFile(c, file);
                                e.target.value = "";
                              }}
                            />
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        ) : activeTab === "create" ? (
          <div className="mx-auto max-w-3xl card">
            <div className="mb-4 flex items-center gap-2.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
                <MonitorPlay size={18} />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">Create New Online Class</h2>
                <p className="text-xs text-zinc-500">Creates a live LMS classroom with automatic lecture recording and sends invitations to enrolled students.</p>
              </div>
            </div>
            {renderCreateForm(false)}
          </div>
        ) : (
          <div className="space-y-5">
            {/* Real-Backend Dashboard Strip */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: "Total Classes", value: dash?.total ?? counts.all },
                { label: "Upcoming Classes", value: dash?.upcoming ?? counts.upcoming },
                { label: "Live Classes", value: dash?.live ?? counts.live },
                { label: "Completed Classes", value: dash?.completed ?? counts.completed },
                { label: "Cancelled Classes", value: dash?.cancelled ?? counts.cancelled },
                { label: "Enrolled Students", value: dash?.totalEnrolledStudents ?? 0 },
              ].map(m => (
                <div key={m.label} className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-3 dark:border-zinc-800 dark:bg-[#111114]">
                  <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">{m.label}</div>
                  <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-white">{m.value}</div>
                </div>
              ))}
            </div>

            {activeTab === "all" && ((dash?.upcomingSchedule?.length ?? 0) > 0 || (dash?.recentActivity?.length ?? 0) > 0) && (
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
                  <div className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-zinc-500">Upcoming Schedule</div>
                  <div className="space-y-2">
                    {(dash?.upcomingSchedule ?? []).slice(0, 4).map((c: any) => (
                      <button
                        key={c._id}
                        type="button"
                        onClick={() => setViewClass(c)}
                        className="flex w-full items-center justify-between rounded-lg border border-zinc-100 bg-zinc-50/70 px-3 py-2 text-left text-xs transition hover:border-zinc-200 dark:border-zinc-800/80 dark:bg-zinc-900/50"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-zinc-900 dark:text-white">{c.title}</div>
                          <div className="text-[11px] text-zinc-500">
                            {c.instructorName || "Instructor"} · {fmtDate(c.scheduledAt)} · {fmtTime(c.scheduledAt)}
                          </div>
                        </div>
                        <StatusBadge label={STATUS_LABEL[c.status] ?? c.status} tone={STATUS_TONE[c.status] ?? "info"} />
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
                  <div className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-zinc-500">Recent Class Activity</div>
                  <div className="space-y-2">
                    {(dash?.recentActivity ?? []).slice(0, 4).map((c: any) => (
                      <div
                        key={c._id}
                        className="flex items-center justify-between rounded-lg border border-zinc-100 bg-zinc-50/70 px-3 py-2 text-xs dark:border-zinc-800/80 dark:bg-zinc-900/50"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-zinc-900 dark:text-white">{c.title}</div>
                          <div className="text-[11px] text-zinc-500">
                            {c.subject ? `${c.subject} · ` : ""}{c.assignedUsers?.length ? `${c.assignedUsers.length} enrolled` : "Open to tutor"}
                          </div>
                        </div>
                        <StatusBadge label={STATUS_LABEL[c.status] ?? c.status} tone={STATUS_TONE[c.status] ?? "info"} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Horizontal Status Filter Tabs inside All Classes */}
            <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
              {([
                { id: "all", label: "All Classes", count: counts.all },
                { id: "live", label: "Live Classes", count: counts.live },
                { id: "upcoming", label: "Upcoming Classes", count: counts.upcoming },
                { id: "completed", label: "Completed Classes", count: counts.completed },
                { id: "published", label: "Published", count: counts.published },
                { id: "cancelled", label: "Cancelled Classes", count: counts.cancelled },
              ] as const).map(st => {
                const active = statusFilter === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setStatusFilter(st.id)}
                    className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? "bg-indigo-600 text-white shadow-xs"
                        : "bg-zinc-100/80 text-zinc-600 hover:bg-zinc-200/70 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                    }`}
                  >
                    <span>{st.label}</span>
                    <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                      active ? "bg-white/20 text-white" : "bg-white text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                    }`}>
                      {st.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {viewMode === "table" ? (
              <DataTable
                rows={filteredRows}
                rowKey={(c: any) => c._id}
                loading={classes.isLoading}
                pageSize={10}
                searchPlaceholder="Search class title, subject, instructor, or Meet link…"
                searchValue={(c: any) =>
                  `${c.title ?? ""} ${c.subject ?? ""} ${c.instructorName ?? c.instructor?.name ?? ""} ${c.instructorEmail ?? ""} ${meetUrlOf(c)}`
                }
                emptyText="No online classes match this view"
                columns={[
                  {
                    key: "title",
                    label: "Class Title",
                    sortValue: (c: any) => c.title ?? "",
                    render: (c: any) => (
                      <div className="max-w-xs">
                        <div className="truncate font-semibold text-zinc-900 dark:text-white">{c.title}</div>
                        {c.collegeId?.name && <div className="text-[11px] text-zinc-400">{c.collegeId.name}</div>}
                      </div>
                    ),
                  },
                  {
                    key: "subject",
                    label: "Subject",
                    sortValue: (c: any) => c.subject ?? "",
                    render: (c: any) => <span className="text-xs text-zinc-700 dark:text-zinc-300">{c.subject || "—"}</span>,
                  },
                  {
                    key: "instructor",
                    label: "Instructor",
                    render: (c: any) => (
                      <div className="text-xs">
                        <div className="font-medium text-zinc-900 dark:text-white">{c.instructorName || c.instructor?.name || "—"}</div>
                        <div className="text-[11px] text-zinc-500">{c.instructorEmail || c.instructor?.email || ""}</div>
                      </div>
                    ),
                  },
                  {
                    key: "date",
                    label: "Date",
                    sortValue: (c: any) => new Date(c.scheduledAt).getTime(),
                    render: (c: any) => <span className="whitespace-nowrap text-xs">{fmtDate(c.scheduledAt)}</span>,
                  },
                  {
                    key: "start",
                    label: "Start",
                    render: (c: any) => <span className="whitespace-nowrap text-xs tabular-nums">{fmtTime(c.scheduledAt)}</span>,
                  },
                  {
                    key: "end",
                    label: "End",
                    render: (c: any) => {
                      const end = c.endTime || new Date(new Date(c.scheduledAt).getTime() + (c.durationMin || 60) * 60000).toISOString();
                      return <span className="whitespace-nowrap text-xs tabular-nums">{fmtTime(end)}</span>;
                    },
                  },
                  {
                    key: "enrolled",
                    label: "Enrolled",
                    sortValue: (c: any) => c.assignedUsers?.length ?? 0,
                    render: (c: any) => (
                      <button
                        type="button"
                        onClick={() => openEnrollModal(c)}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2 py-0.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300"
                      >
                        <Users size={12} className="text-indigo-500" />
                        {c.assignedUsers?.length ? c.assignedUsers.length : "All"}
                      </button>
                    ),
                  },
                  {
                    key: "meet",
                    label: "LMS Classroom",
                    render: (c: any) => {
                      const extUrl = meetUrlOf(c);
                      const closed = c.status === "completed" || c.status === "cancelled";
                      return (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            to={`/class/${c._id}`}
                            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                              closed
                                ? "border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-700 dark:text-zinc-400"
                                : "border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300"
                            }`}
                          >
                            <Video size={11} className="shrink-0" />
                            <span>{closed ? "Open Room" : "Launch LMS Class"}</span>
                          </Link>
                          <button
                            type="button"
                            onClick={() => copyClassLink(lmsClassUrlOf(c))}
                            className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800"
                            title="Copy Classroom Link"
                          >
                            <Copy size={12} />
                          </button>
                          {(c.recordings?.length ?? 0) > 0 && (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                              <Film size={10} /> {c.recordings.length}
                            </span>
                          )}
                        </div>
                      );
                    },
                  },
                  {
                    key: "status",
                    label: "Status & Publish",
                    sortValue: (c: any) => `${c.status}-${c.recordingPublished ? "1" : "0"}`,
                    render: (c: any) => {
                      const hasRec = (c.recordings?.length ?? 0) > 0;
                      const pubCols = (c.publishedCollegeIds?.length ?? 0);
                      return (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge label={STATUS_LABEL[c.status] ?? c.status} tone={STATUS_TONE[c.status] ?? "info"} />
                          {c.recordingPublished ? (
                            <StatusBadge label={pubCols > 1 ? `Published (${pubCols})` : "Published"} tone="success" />
                          ) : hasRec ? (
                            <button
                              type="button"
                              onClick={() => setTab("publish")}
                              className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-amber-600/20 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300"
                              title="Open Publish Class tab"
                            >
                              Ready to Publish
                            </button>
                          ) : null}
                        </div>
                      );
                    },
                  },
                  {
                    key: "actions",
                    label: "Actions",
                    className: "text-right",
                    render: (c: any) => {
                      const closed = c.status === "completed" || c.status === "cancelled";
                      const hasRec = (c.recordings?.length ?? 0) > 0;
                      const url = meetUrlOf(c);
                      return (
                        <div className="flex items-center justify-end gap-1">
                          {!closed && (
                            <Link to={`/class/${c._id}`} className="btn !px-2.5 !py-1 text-xs">
                              <Video size={12} /> Launch
                            </Link>
                          )}
                          {hasRec && !c.recordingPublished && (
                            <button
                              type="button"
                              disabled={pubBusyId === c._id}
                              onClick={() => publishRecording(c, true)}
                              className="btn-ghost !px-2.5 !py-1 text-xs text-emerald-700 dark:text-emerald-300"
                              title="Publish class recording to default college"
                            >
                              {pubBusyId === c._id ? "…" : "Publish"}
                            </button>
                          )}
                          <DropdownMenu
                            actions={[
                              { label: "View Details", onClick: () => setViewClass(c) },
                              ...(hasRec ? [{
                                label: c.recordingPublished ? "Manage Publish Targets" : "Publish Class Recording",
                                onClick: () => setTab("publish"),
                              }] : []),
                              { label: "Edit Class", onClick: () => openEditModal(c) },
                              { label: "Manage Students", onClick: () => openEnrollModal(c) },
                              { label: "Copy Class Link", onClick: () => copyClassLink(lmsClassUrlOf(c)) },
                              { label: "Share Class", onClick: () => shareInviteText(c) },
                              ...(!closed ? [{
                                label: sendingId === c._id ? "Sending…" : "Send Email Invitation",
                                onClick: () => sendEmailInvites(c),
                              }] : []),
                              ...(c.status === "scheduled" ? [{ label: "Mark Live", onClick: () => setStatus(c, "live") }] : []),
                              ...(!closed ? [
                                { label: "Mark Completed", onClick: () => setStatus(c, "completed") },
                                { label: "Cancel Class", danger: true, onClick: () => setStatus(c, "cancelled") },
                              ] : []),
                              { label: "Delete", danger: true, onClick: () => delClass(c) },
                            ]}
                          />
                        </div>
                      );
                    },
                  },
                ]}
              />
            ) : (
              /* Calendar Schedule View */
              <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
                <div className="mb-4 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
                    {calMonth.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}
                  </h3>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="btn-ghost !p-1.5"
                      onClick={() => setCalMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn-ghost !py-1 !px-2 text-xs"
                      onClick={() => setCalMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      className="btn-ghost !p-1.5"
                      onClick={() => setCalMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-zinc-400 pb-2">
                  {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(d => <div key={d}>{d}</div>)}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {calendarDays.map((cell, i) => (
                    <div
                      key={i}
                      className={`min-h-24 rounded-lg border p-1.5 text-left ${
                        cell.day
                          ? "border-zinc-200/70 bg-zinc-50/40 dark:border-zinc-800 dark:bg-zinc-900/30"
                          : "border-transparent"
                      }`}
                    >
                      {cell.day && (
                        <>
                          <div className="mb-1 text-[11px] font-semibold text-zinc-500">{cell.day}</div>
                          <div className="space-y-1">
                            {cell.items.map((c: any) => (
                              <button
                                key={c._id}
                                type="button"
                                onClick={() => setViewClass(c)}
                                className="block w-full truncate rounded bg-indigo-50 px-1.5 py-0.5 text-left text-[10px] font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:text-indigo-300"
                                title={`${fmtTime(c.scheduledAt)} · ${c.title}`}
                              >
                                {fmtTime(c.scheduledAt)} {c.title}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )
      ) : (
        /* Student-Facing Enrolled Online Classes & Published Recordings Interface */
        activeTab === "recordings" ? (
          !(publishedRecordings.data ?? []).length ? (
            <EmptyState text="No recorded classes published for your tutor yet" icon={Film} />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {(publishedRecordings.data ?? []).map((c: any) => {
                const recs: any[] = [...(c.recordings ?? [])].sort(
                  (a, b) => new Date(b?.recordedAt || 0).getTime() - new Date(a?.recordedAt || 0).getTime()
                );
                const latest = recs[0];
                return (
                  <div key={c._id} className="card flex flex-col justify-between space-y-3">
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate font-semibold text-base text-zinc-900 dark:text-white">{c.title}</h3>
                          <div className="text-xs text-zinc-500">
                            {c.subject || "Recorded Lecture"} · {c.collegeId?.name || ""}
                          </div>
                        </div>
                        <StatusBadge label="Recorded" tone="success" />
                      </div>
                      {latest?.url && (
                        <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-black dark:border-zinc-800">
                          <video src={latest.url} controls preload="metadata" className="aspect-video w-full" />
                        </div>
                      )}
                      <div className="text-xs text-zinc-500 space-y-0.5">
                        <div><b>Instructor:</b> {c.instructorName || c.instructor?.name || "Faculty"}</div>
                        <div><b>Duration:</b> {fmtDurSec(latest?.durationSec)} · <b>Recorded:</b> {fmtDate(latest?.recordedAt || c.publishedAt)}</div>
                      </div>
                      {recs.length > 1 && (
                        <div className="space-y-1 rounded-lg border border-zinc-200/70 bg-zinc-50 p-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">More Clips (Newest First)</div>
                          {recs.slice(1).map((rec: any, idx: number) => (
                            <div key={rec._id || idx} className="flex items-center justify-between gap-2">
                              <span className="truncate text-zinc-600 dark:text-zinc-300">Clip #{recs.length - 1 - idx} · {fmtDurSec(rec.durationSec)}</span>
                              {rec.url && (
                                <button
                                  type="button"
                                  className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                                  onClick={() => setWatchRec({
                                    title: `${c.title} — Clip #${recs.length - 1 - idx}`,
                                    subtitle: `${c.subject ? `${c.subject} · ` : ""}${c.instructorName || "Instructor"}`,
                                    url: rec.url,
                                  })}
                                >
                                  Watch
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    {latest?.url && (
                      <button
                        type="button"
                        className="btn w-full text-xs"
                        onClick={() => setWatchRec({
                          title: c.title,
                          subtitle: `${c.subject ? `${c.subject} · ` : ""}${c.instructorName || "Instructor"}`,
                          url: latest.url,
                        })}
                      >
                        <Play size={13} /> Watch Fullscreen Player
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
            {([
              { id: "all", label: "All Classes", count: counts.all },
              { id: "live", label: "Live Classes", count: counts.live },
              { id: "upcoming", label: "Upcoming Classes", count: counts.upcoming },
              { id: "completed", label: "Completed Classes", count: counts.completed },
            ] as const).map(st => {
              const active = statusFilter === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStatusFilter(st.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "bg-zinc-100/80 text-zinc-600 hover:bg-zinc-200/70 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  }`}
                >
                  <span>{st.label}</span>
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                    active ? "bg-white/20 text-white" : "bg-white text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                  }`}>
                    {st.count}
                  </span>
                </button>
              );
            })}
          </div>
          {!filteredRows.length ? (
            <EmptyState text="No online classes available in this view" icon={MonitorPlay} />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {filteredRows.map((c: any) => {
              const end = c.endTime || new Date(new Date(c.scheduledAt).getTime() + (c.durationMin || 60) * 60000).toISOString();
              return (
                <div key={c._id} className="card flex flex-col justify-between space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate font-semibold text-base text-zinc-900 dark:text-white">{c.title}</h3>
                        <div className="text-xs text-zinc-500">{c.subject || c.collegeId?.name || "Online Class"}</div>
                      </div>
                      <StatusBadge label={STATUS_LABEL[c.status] ?? c.status} tone={STATUS_TONE[c.status] ?? "info"} />
                    </div>

                    <div className="rounded-lg bg-zinc-50 px-3 py-2 text-xs space-y-1 dark:bg-zinc-900/60">
                      <div className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-200">
                        <Users size={12} className="text-zinc-400" />
                        <span><b>Instructor:</b> {c.instructorName || c.instructor?.name || "Faculty"}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
                        <CalendarIcon size={12} className="text-zinc-400" />
                        <span>{fmtDate(c.scheduledAt)} · {fmtTime(c.scheduledAt)} – {fmtTime(end)}</span>
                      </div>
                    </div>

                    {c.description && <p className="line-clamp-2 text-xs text-zinc-600 dark:text-zinc-300">{c.description}</p>}
                  </div>

                  <div className="flex items-center gap-2 border-t border-zinc-100 pt-2.5 dark:border-zinc-800">
                    {c.status !== "completed" && c.status !== "cancelled" ? (
                      <Link to={`/class/${c._id}`} className="btn flex-1 text-xs">
                        <Video size={13} /> Join Class in LMS
                      </Link>
                    ) : c.recordingPublished && c.recordings?.[0]?.url ? (
                      <button
                        type="button"
                        className="btn flex-1 text-xs"
                        onClick={() => {
                          const latest = [...(c.recordings ?? [])].sort(
                            (a: any, b: any) => new Date(b?.recordedAt || 0).getTime() - new Date(a?.recordedAt || 0).getTime()
                          )[0];
                          setWatchRec({
                            title: c.title,
                            subtitle: `${c.subject ? `${c.subject} · ` : ""}${c.instructorName || "Instructor"}`,
                            url: latest.url,
                          });
                        }}
                      >
                        <Play size={13} /> Watch Recording
                      </button>
                    ) : (
                      <button type="button" className="btn-ghost flex-1 text-xs" onClick={() => setViewClass(c)}>
                        View Details
                      </button>
                    )}
                    <button type="button" className="btn-ghost text-xs" onClick={() => setViewClass(c)}>
                      Details
                    </button>
                  </div>
                </div>
              );
            })}
            </div>
          )}
        </div>
        )
      )}

      {/* Create New Class Modal */}
      {createModalOpen && (
        <Modal
          onClose={() => { if (!busy) setCreateModalOpen(false); }}
          title="Create New Class"
          subtitle="Create a live class directly inside Smart Campus LMS with automatic recording."
          size="lg"
        >
          {renderCreateForm(true)}
        </Modal>
      )}

      {/* Class Created Success Modal */}
      {successClass && (
        <Modal
          onClose={() => setSuccessClass(null)}
          title="Class successfully created"
          subtitle="Launch directly inside Smart Campus LMS with auto-recording enabled."
          size="md"
        >
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 dark:border-emerald-900/50 dark:bg-emerald-950/30">
              <CheckCircle2 size={22} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
              <div className="min-w-0 text-xs">
                <div className="font-semibold text-zinc-900 dark:text-white">{successClass.title}</div>
                <div className="text-zinc-600 dark:text-zinc-300">
                  Instructor: <b>{successClass.instructorName || "Instructor"}</b>
                </div>
                <div className="text-zinc-500 dark:text-zinc-400">
                  {fmtDate(successClass.scheduledAt)} · {fmtTime(successClass.scheduledAt)} – {fmtTime(successClass.endTime)}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                LMS Live Classroom Link
              </label>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-xs text-indigo-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-indigo-400 truncate">
                {lmsClassUrlOf(successClass)}
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Link to={`/class/${successClass._id}`} className="btn text-xs">
                <Video size={13} /> Launch LMS Class
              </Link>
              <button type="button" className="btn-ghost text-xs" onClick={() => copyClassLink(lmsClassUrlOf(successClass))}>
                <Copy size={13} /> Copy Class Link
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={sendingId === successClass._id}
                onClick={() => sendEmailInvites(successClass)}
              >
                <Mail size={13} /> {sendingId === successClass._id ? "Sending…" : "Send Email Invitation"}
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => {
                  const c = successClass;
                  setSuccessClass(null);
                  setViewClass(c);
                }}
              >
                View Class Details
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* View Class Details Modal */}
      {viewClass && (
        <Modal onClose={() => setViewClass(null)} title={viewClass.title || "Class Details"} size="md">
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div>
                <div className="font-semibold text-zinc-900 dark:text-white">
                  {viewClass.subject || "Online Class"}
                </div>
                <div className="text-zinc-500">
                  Instructor: {viewClass.instructorName || viewClass.instructor?.name || "—"} {viewClass.instructorEmail ? `(${viewClass.instructorEmail})` : ""}
                </div>
              </div>
              <StatusBadge label={STATUS_LABEL[viewClass.status] ?? viewClass.status} tone={STATUS_TONE[viewClass.status] ?? "info"} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200/80 p-2.5 dark:border-zinc-800">
                <CalendarIcon size={14} className="text-zinc-400" />
                <div>
                  <div className="text-[10px] uppercase text-zinc-400">Date</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-200">{fmtDate(viewClass.scheduledAt)}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-zinc-200/80 p-2.5 dark:border-zinc-800">
                <Clock size={14} className="text-zinc-400" />
                <div>
                  <div className="text-[10px] uppercase text-zinc-400">Time</div>
                  <div className="font-medium text-zinc-800 dark:text-zinc-200">
                    {fmtTime(viewClass.scheduledAt)} – {fmtTime(viewClass.endTime || new Date(new Date(viewClass.scheduledAt).getTime() + (viewClass.durationMin || 60) * 60000).toISOString())}
                  </div>
                </div>
              </div>
            </div>

            {viewClass.description && (
              <div className="rounded-lg border border-zinc-200/80 p-3 text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
                <div className="mb-1 text-[10px] font-semibold uppercase text-zinc-400">Description</div>
                {viewClass.description}
              </div>
            )}

            {viewClass.instructions && (
              <div className="rounded-lg border border-zinc-200/80 p-3 text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
                <div className="mb-1 text-[10px] font-semibold uppercase text-zinc-400">Instructions</div>
                {viewClass.instructions}
              </div>
            )}

            <div className="space-y-2 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/20">
              <div className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">LMS Live Classroom Link</div>
              <div className="truncate font-mono text-xs text-zinc-800 dark:text-zinc-200">{lmsClassUrlOf(viewClass)}</div>
              <div className="flex flex-wrap gap-2 pt-1">
                {viewClass.status !== "cancelled" && viewClass.status !== "completed" && (
                  <Link to={`/class/${viewClass._id}`} className="btn !py-1.5 text-xs">
                    <Video size={12} /> {staff ? "Launch Class in LMS" : "Join Class in LMS"}
                  </Link>
                )}
                {viewClass.recordingPublished && viewClass.recordings?.[0]?.url && (
                  <button
                    type="button"
                    className="btn !py-1.5 text-xs"
                    onClick={() => {
                      const c = viewClass;
                      const latest = [...(c.recordings ?? [])].sort(
                        (a: any, b: any) => new Date(b?.recordedAt || 0).getTime() - new Date(a?.recordedAt || 0).getTime()
                      )[0];
                      setViewClass(null);
                      setWatchRec({
                        title: c.title,
                        subtitle: `${c.subject ? `${c.subject} · ` : ""}${c.instructorName || "Instructor"}`,
                        url: latest.url,
                      });
                    }}
                  >
                    <Play size={12} /> Watch Recording
                  </button>
                )}
                <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => copyClassLink(lmsClassUrlOf(viewClass))}>
                  <Copy size={12} /> Copy Link
                </button>
                {staff && (
                  <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => sendEmailInvites(viewClass)}>
                    <Mail size={12} /> Send Email Invitation
                  </button>
                )}
              </div>
            </div>

            {staff && (
              <div className="space-y-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                    Enrolled Students ({viewClass.assignedUsers?.length ? viewClass.assignedUsers.length : "All Tutor Students"})
                  </span>
                  <button
                    type="button"
                    className="text-indigo-600 hover:underline dark:text-indigo-400"
                    onClick={() => {
                      const c = viewClass;
                      setViewClass(null);
                      openEnrollModal(c);
                    }}
                  >
                    Manage Students
                  </button>
                </div>
                {viewClass.assignedUsers?.length > 0 && (
                  <div className="max-h-24 overflow-y-auto flex flex-wrap gap-1.5">
                    {viewClass.assignedUsers.map((u: any) => (
                      <span key={u._id} className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] dark:bg-zinc-800">
                        {u.name}
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" className="btn-ghost text-xs" onClick={() => { const c = viewClass; setViewClass(null); openEditModal(c); }}>
                    <Edit3 size={12} /> Edit Class
                  </button>
                  {viewClass.status !== "completed" && viewClass.status !== "cancelled" && (
                    <button type="button" className="btn-ghost text-xs text-red-600" onClick={() => { const c = viewClass; setViewClass(null); setStatus(c, "cancelled"); }}>
                      Cancel Class
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Edit Class Modal */}
      {editClass && (
        <Modal onClose={() => { if (!savingEdit) setEditClass(null); }} title="Edit Online Class" subtitle="Updates class details and syncs the existing Google Calendar Meet event." size="lg">
          <form onSubmit={saveEdit} className="space-y-3.5">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormInput label="Class Title *" value={editClass.title} onChange={e => setEditClass((p: any) => ({ ...p, title: e.target.value }))} />
              <FormInput label="Subject" value={editClass.subject} onChange={e => setEditClass((p: any) => ({ ...p, subject: e.target.value }))} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormInput label="Instructor Name" value={editClass.instructorName} onChange={e => setEditClass((p: any) => ({ ...p, instructorName: e.target.value }))} />
              <FormInput label="Instructor Email" type="email" value={editClass.instructorEmail} onChange={e => setEditClass((p: any) => ({ ...p, instructorEmail: e.target.value }))} />
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <FormInput label="Date *" type="date" value={editClass.date} onChange={e => setEditClass((p: any) => ({ ...p, date: e.target.value }))} />
              <FormInput label="Start *" type="time" value={editClass.startTime} onChange={e => setEditClass((p: any) => ({ ...p, startTime: e.target.value }))} />
              <FormInput label="End *" type="time" value={editClass.endTime} onChange={e => setEditClass((p: any) => ({ ...p, endTime: e.target.value }))} />
              <SelectField label="Status" value={editClass.status} onChange={e => setEditClass((p: any) => ({ ...p, status: e.target.value }))}>
                <option value="scheduled">Scheduled</option>
                <option value="live">Live</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </SelectField>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Description</label>
              <textarea className="input h-16" value={editClass.description} onChange={e => setEditClass((p: any) => ({ ...p, description: e.target.value }))} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Additional Instructions</label>
              <textarea className="input h-14" value={editClass.instructions} onChange={e => setEditClass((p: any) => ({ ...p, instructions: e.target.value }))} />
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
              <button type="button" className="btn-ghost text-xs" disabled={savingEdit} onClick={() => setEditClass(null)}>Cancel</button>
              <button type="submit" className="btn text-xs" disabled={savingEdit}>{savingEdit ? "Saving…" : "Save Changes"}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* Manage Enrolled Students Modal */}
      {enrollClass && (
        <Modal
          onClose={() => { if (!savingEnroll) setEnrollClass(null); }}
          title={`Manage Students — ${enrollClass.title}`}
          subtitle="Add or remove enrolled students and sync attendees."
          size="md"
        >
          <div className="space-y-3.5">
            <StudentAssigner
              selected={enrollSelection}
              onChange={ids => { setEnrollError(""); setEnrollSelection(ids); }}
              collegeId={sa ? undefined : (enrollClass.collegeId?._id ?? enrollClass.collegeId ?? (activeCol || undefined))}
              maxHeight="max-h-56"
            />
            {enrollError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span>{enrollError}</span>
              </div>
            )}
            <div className="flex justify-between gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => sendEmailInvites(enrollClass)}
              >
                <Mail size={13} /> Email Enrolled Students
              </button>
              <div className="flex gap-2">
                <button type="button" className="btn-ghost text-xs" disabled={savingEnroll} onClick={() => setEnrollClass(null)}>Cancel</button>
                <button type="button" className="btn text-xs" disabled={savingEnroll} onClick={saveEnrollments}>
                  {savingEnroll ? "Saving…" : `Save Enrollment (${enrollSelection.length})`}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Shared Google Meet Setup Modal */}
      {setupOpen && (
        <Modal
          onClose={() => setSetupOpen(false)}
          title="Google Calendar & Meet Configuration"
          subtitle="Shared by both Virtual Interviews and Online Classes."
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
            <p className="leading-relaxed">
              Authorize once using Google OAuth 2.0 so both <b>Virtual Interviews</b> and <b>Online Classes</b> automatically generate real Google Meet links.
            </p>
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
      {/* Publish Class Recording Modal (with Universal Student Search) */}
      {publishModalClass && (
        <Modal
          onClose={() => { if (!pubBusyId) setPublishModalClass(null); }}
          title={`Publish Recording — ${publishModalClass.title}`}
          subtitle="Select target colleges/tutors and optionally search & pick specific students."
          size="md"
        >
          <div className="space-y-4">
            <div className="space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="flex items-center gap-1.5 font-semibold text-zinc-700 dark:text-zinc-200">
                <Globe2 size={13} className="text-indigo-500" />
                <span>Tutor / College Scope</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {(() => {
                  const homeColId = String(publishModalClass.collegeId?._id ?? publishModalClass.collegeId ?? "");
                  const homeColName = publishModalClass.collegeId?.name ?? "Created College";
                  const selectedCols = getSelectedCollegesForClass(publishModalClass);
                  const remainingCols = (colleges.data ?? []).filter((col: any) => String(col._id) !== homeColId);
                  return (
                    <>
                      <label className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-xs font-medium text-indigo-800 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-200">
                        <input type="checkbox" checked readOnly className="h-3.5 w-3.5 accent-indigo-600" />
                        <span>{homeColName}</span>
                        <span className="text-[10px] opacity-75">(Default)</span>
                      </label>
                      {sa && remainingCols.map((col: any) => {
                        const checked = selectedCols.includes(String(col._id));
                        return (
                          <label
                            key={col._id}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                              checked
                                ? "border-indigo-400 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-200"
                                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="h-3.5 w-3.5 accent-indigo-600"
                              checked={checked}
                              onChange={() => toggleExtraCollege(publishModalClass, String(col._id))}
                            />
                            <span>{col.name}</span>
                          </label>
                        );
                      })}
                    </>
                  );
                })()}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Universal Student Search ({publishUsersSelection.length > 0 ? `${publishUsersSelection.length} selected` : "All eligible students"})
                </label>
                {publishUsersSelection.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPublishUsersSelection([])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    Reset to all students
                  </button>
                )}
              </div>
              <p className="text-[11px] text-zinc-500">
                Search by student name, email, roll no, or tutor. Leave unselected to publish to everyone in the selected college(s).
              </p>
              <StudentAssigner
                selected={publishUsersSelection}
                onChange={ids => { setPublishModalError(""); setPublishUsersSelection(ids); }}
                collegeId={sa ? undefined : (publishModalClass.collegeId?._id ?? publishModalClass.collegeId ?? undefined)}
                maxHeight="max-h-56"
              />
            </div>

            {publishModalError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span>{publishModalError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={pubBusyId === publishModalClass._id}
                onClick={() => setPublishModalClass(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn text-xs"
                disabled={pubBusyId === publishModalClass._id}
                onClick={() => publishRecording(publishModalClass, true, publishUsersSelection)}
              >
                <CheckCircle2 size={14} />
                {pubBusyId === publishModalClass._id
                  ? "Publishing…"
                  : publishUsersSelection.length > 0
                    ? `Publish to ${publishUsersSelection.length} Student(s)`
                    : "Publish to College(s)"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Watch Recording Fullscreen Modal */}
      {watchRec && (
        <Modal onClose={() => setWatchRec(null)} title={watchRec.title} subtitle={watchRec.subtitle} size="xl">
          <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-black dark:border-zinc-800">
            <video src={watchRec.url} controls autoPlay className="max-h-[70vh] w-full" />
          </div>
        </Modal>
      )}
    </Page>
  );
}
