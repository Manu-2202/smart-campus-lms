import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  AlertTriangle, Briefcase, CheckCircle2, ExternalLink, Mail, Paperclip,
  Send, Trash2, Upload, Users,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { get, send, uploadRaw } from "../lib/api";
import { useAuth, isAdmin, isSuperAdmin } from "../lib/auth";
import {
  DashboardCard, DataTable, DropdownMenu, EmptyState, FormInput,
  Modal, Page, SelectField, StatusBadge, ToggleSwitch, fmt,
  useConfirm, useToast,
} from "../components/ui";
import { StudentAssigner } from "../components/StudentAssigner";

type AttachmentItem = { name: string; key: string; url: string };

const normalizeApplyUrl = (raw?: string) => {
  const v = String(raw || "").trim();
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
};

const FILE_ACCEPT = ".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.csv,.txt,.png,.jpg,.jpeg,.zip";

const APP_TONE: Record<string, "info" | "indigo" | "warning" | "success" | "danger"> = {
  applied: "info",
  shortlisted: "indigo",
  interview: "warning",
  offered: "success",
  rejected: "danger",
};

export default function Placements() {
  const { me } = useAuth();
  const admin = isAdmin(me?.role);
  const superAdmin = isSuperAdmin(me?.role);
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();

  const [staffTab, setStaffTab] = useState<"applications" | "drives" | "profiles">("applications");
  const [driveTab, setDriveTab] = useState<"placement" | "mail">("placement");
  const [userTab, setUserTab] = useState<"open" | "mine">("open");
  const [collegeId, setCollegeId] = useState("");
  const [appStatusFilter, setAppStatusFilter] = useState("");
  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: superAdmin });

  const effCol = superAdmin ? collegeId : (me?.collegeId ?? "");
  const activeTutorName = superAdmin
    ? (effCol ? (colleges.data?.find((c: any) => c._id === effCol)?.name ?? "Selected Tutor") : "All Tutors")
    : (me?.college?.name ?? "Your Tutor");

  const scopeEnabled = !!me && (superAdmin || !!effCol);
  const ann = useQuery({ queryKey: ["ann", effCol || "all"], queryFn: () => get("/placements/announcements", effCol ? { collegeId: effCol } : {}), enabled: scopeEnabled });
  const apps = useQuery({
    queryKey: ["job-apps", effCol || "all", appStatusFilter],
    queryFn: () => get("/placements/applications", { ...(effCol ? { collegeId: effCol } : {}), ...(appStatusFilter ? { status: appStatusFilter } : {}) }),
    enabled: admin && scopeEnabled,
  });
  const myApps = useQuery({
    queryKey: ["my-job-apps"],
    queryFn: () => get("/placements/applications/me"),
    enabled: !admin && !!me,
  });
  const stats = useQuery({ queryKey: ["pstats", effCol || "all"], queryFn: () => get("/placements/stats", effCol ? { collegeId: effCol } : {}), enabled: admin && scopeEnabled });
  const profiles = useQuery({ queryKey: ["pprofiles", effCol || "all"], queryFn: () => get("/placements/profiles", effCol ? { collegeId: effCol } : {}), enabled: admin && scopeEnabled });
  const students = useQuery({ queryKey: ["students-list", effCol || "all"], queryFn: () => get("/admin/users", { role: "student", ...(effCol ? { collegeId: effCol } : {}), pageSize: 200 }), enabled: admin && scopeEnabled });
  const mailCfg = useQuery({ queryKey: ["mail-config"], queryFn: () => get("/placements/mail/config"), enabled: admin });
  const mailLogs = useQuery({ queryKey: ["mail-logs", effCol || "all"], queryFn: () => get("/placements/mail/logs", effCol ? { collegeId: effCol } : {}), enabled: admin && scopeEnabled });

  // Apply modal state (for users)
  const [applying, setApplying] = useState<any>(null);
  const [applyBusy, setApplyBusy] = useState(false);

  // Staff application review modal
  const [reviewApp, setReviewApp] = useState<any>(null);

  // Direct mail state
  const [mail, setMail] = useState({
    subject: "",
    message: "",
    eligibleOnly: false,
    studentIds: [] as string[],
    attachments: [] as AttachmentItem[],
  });
  const [mailUploading, setMailUploading] = useState(false);
  const [mailSending, setMailSending] = useState(false);

  // Job drive announcement state
  const [a, setA] = useState<any>({ eligibleOnly: false, studentIds: [] as string[], attachments: [] as AttachmentItem[] });
  const [annUploading, setAnnUploading] = useState(false);
  const [prev, setPrev] = useState<any>(null);
  const [editAnn, setEditAnn] = useState<any>(null);
  const [editProf, setEditProf] = useState<any>(null);

  const body = () => ({
    ...(effCol ? { collegeId: effCol } : {}),
    company: a.company,
    role: a.role,
    description: a.description,
    salary: a.salary || undefined,
    location: a.location || undefined,
    minCgpa: a.minCgpa ? Number(a.minCgpa) : undefined,
    deadline: a.deadline || undefined,
    link: normalizeApplyUrl(a.link) || undefined,
    eligibleOnly: !!a.eligibleOnly,
    studentIds: a.studentIds ?? [],
    attachments: a.attachments ?? [],
    departments: [],
    years: [],
    skills: [],
  });
  const sa = (k: string) => (e: any) => setA((p: any) => ({ ...p, [k]: e.target.value }));
  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["ann"] });
    qc.invalidateQueries({ queryKey: ["job-apps"] });
    qc.invalidateQueries({ queryKey: ["my-job-apps"] });
    qc.invalidateQueries({ queryKey: ["pstats"] });
    qc.invalidateQueries({ queryKey: ["pprofiles"] });
    qc.invalidateQueries({ queryKey: ["mail-logs"] });
  };

  const uploadFiles = async (files: FileList | null, target: "mail" | "ann") => {
    if (!files?.length) return;
    target === "mail" ? setMailUploading(true) : setAnnUploading(true);
    try {
      const uploaded: AttachmentItem[] = [];
      for (const f of Array.from(files)) {
        const res = await uploadRaw<AttachmentItem>(
          `/videos/materials/upload?module=placement&filename=${encodeURIComponent(f.name)}${effCol ? `&collegeId=${effCol}` : ""}`,
          f
        );
        uploaded.push(res);
      }
      if (target === "mail") {
        setMail(p => ({ ...p, attachments: [...p.attachments, ...uploaded] }));
      } else {
        setA((p: any) => ({ ...p, attachments: [...(p.attachments ?? []), ...uploaded] }));
      }
      toast.success("Attached", `${uploaded.length} file(s) ready.`);
    } catch (e: any) {
      toast.error("Upload failed", e.message);
    } finally {
      target === "mail" ? setMailUploading(false) : setAnnUploading(false);
    }
  };

  const uploadResume = async (file?: File) => {
    if (!file || !applying) return;
    setApplyBusy(true);
    try {
      const res = await uploadRaw<AttachmentItem>(
        `/videos/materials/upload?module=placement&filename=${encodeURIComponent(file.name)}${me?.collegeId ? `&collegeId=${me.collegeId}` : ""}`,
        file
      );
      setApplying((p: any) => ({ ...p, resumeName: res.name, resumeKey: res.key, resumeUrl: res.url }));
      toast.success("Resume attached", res.name);
    } catch (e: any) {
      toast.error("Resume upload failed", e.message);
    } finally {
      setApplyBusy(false);
    }
  };

  const submitJobApplication = async () => {
    if (!applying) return;
    setApplyBusy(true);
    try {
      await send("/placements/applications", {
        announcementId: applying._id,
        phone: applying.phone || undefined,
        cgpa: applying.cgpa !== "" && applying.cgpa != null ? Number(applying.cgpa) : undefined,
        skills: String(applying.skillsText || "").split(",").map((x: string) => x.trim()).filter(Boolean),
        coverLetter: applying.coverLetter || undefined,
        resumeName: applying.resumeName || undefined,
        resumeKey: applying.resumeKey || undefined,
        resumeUrl: applying.resumeUrl || undefined,
      });
      toast.success("Application submitted", `Applied to ${applying.company} — ${applying.role}.`);
      setApplying(null);
      refreshAll();
    } catch (e: any) {
      toast.error("Application failed", e.message);
    } finally {
      setApplyBusy(false);
    }
  };

  const saveAppReview = async () => {
    if (!reviewApp) return;
    try {
      await send(`/placements/applications/${reviewApp._id}`, { status: reviewApp.status, tutorNote: reviewApp.tutorNote }, "PATCH");
      toast.success("Application updated", `Status set to ${reviewApp.status}.`);
      setReviewApp(null);
      refreshAll();
    } catch (e: any) { toast.error("Update failed", e.message); }
  };

  const delApp = async (id: string) => {
    if (await confirm({ variant: "delete", title: "Remove job application?", confirmLabel: "Remove" })) {
      await send(`/placements/applications/${id}`, {}, "DELETE");
      toast.success("Application removed");
      refreshAll();
    }
  };

  const reportDelivery = (res: { recipients: number; sent?: number; queued?: number; skipped?: number; failed?: number }, label: string) => {
    const sent = res.sent ?? 0;
    const queued = res.queued ?? 0;
    const skipped = res.skipped ?? 0;
    const failed = res.failed ?? 0;
    if (sent > 0 && failed === 0 && skipped === 0) {
      toast.success(`${label} delivered`, `Sent to ${sent} user inbox(es).`);
    } else if (queued > 0 && failed === 0 && skipped === 0) {
      toast.success(`${label} queued`, `Queued for ${queued} recipient(s).`);
    } else if (skipped > 0 && sent === 0 && queued === 0) {
      toast.warning(
        "Logged in-app only — External email not configured",
        `Saved in-app notification for ${res.recipients} user(s), but ${skipped} inbox email(s) were skipped.`
      );
    } else if (failed > 0) {
      toast.error(`${label}: ${failed} email(s) failed`, `Sent: ${sent}, Skipped: ${skipped}, Failed: ${failed}. Check Email Delivery Logs.`);
    } else {
      toast.info(`${label} processed`, `Sent: ${sent}, Queued: ${queued}, Skipped: ${skipped}, Failed: ${failed}.`);
    }
  };

  const sendTutorMail = async () => {
    if (!mail.subject.trim() || !mail.message.trim()) {
      toast.warning("Missing details", "Enter both email subject and message.");
      return;
    }
    try {
      const payload = { ...(effCol ? { collegeId: effCol } : {}), ...mail };
      const check = await send("/placements/mail/preview", payload);
      if (!check.recipients) {
        toast.warning("No recipients found", `There are 0 matching active users in ${activeTutorName}.`);
        return;
      }
      const ok = await confirm({
        variant: "confirm",
        title: `Send mail to ${activeTutorName}?`,
        description: `This will send "${mail.subject}" with ${mail.attachments.length} attachment(s) to ${check.recipients} user(s).`,
        confirmLabel: "Send Mail",
      });
      if (!ok) return;
      setMailSending(true);
      const res = await send("/placements/mail/send", payload);
      reportDelivery(res, "Mail");
      setMail({ subject: "", message: "", eligibleOnly: false, studentIds: [], attachments: [] });
      refreshAll();
    } catch (e: any) {
      toast.error("Mail send failed", e.message);
    } finally {
      setMailSending(false);
    }
  };

  const saveAnnEdit = async () => {
    if (!editAnn.link?.trim()) {
      toast.warning("Apply Link required", "Enter a valid application URL.");
      return;
    }
    try {
      await send(`/placements/announcements/${editAnn._id}`, {
        company: editAnn.company,
        role: editAnn.role,
        description: editAnn.description,
        salary: editAnn.salary || undefined,
        location: editAnn.location || undefined,
        deadline: editAnn.deadline || undefined,
        link: normalizeApplyUrl(editAnn.link),
      }, "PATCH");
      setEditAnn(null);
      toast.success("Job drive updated");
      refreshAll();
    } catch (e: any) { toast.error("Update failed", e.message); }
  };

  const delAnn = async (id: string) => {
    if (await confirm({ variant: "delete", title: "Delete job drive?", confirmLabel: "Delete" })) {
      await send(`/placements/announcements/${id}`, {}, "DELETE");
      toast.success("Job drive deleted");
      refreshAll();
    }
  };

  const saveProf = async () => {
    try {
      const p = {
        ...(effCol ? { collegeId: effCol } : {}),
        student: editProf.studentId,
        cgpa: Number(editProf.cgpa),
        backlogs: Number(editProf.backlogs || 0),
        phone: editProf.phone || undefined,
        skills: String(editProf.skillsText || "").split(",").map((x: string) => x.trim()).filter(Boolean),
        eligible: !!editProf.eligible,
      };
      await (editProf._id ? send(`/placements/profiles/${editProf._id}`, p, "PATCH") : send("/placements/profiles", p));
      setEditProf(null);
      toast.success("User profile saved");
      refreshAll();
    } catch (e: any) { toast.error("Save failed", e.message); }
  };

  const delProf = async (id: string) => {
    if (await confirm({ variant: "delete", title: "Delete user profile?", confirmLabel: "Delete" })) {
      await send(`/placements/profiles/${id}`, {}, "DELETE");
      toast.success("Profile deleted");
      refreshAll();
    }
  };

  const myAppByAnn = new Map<string, any>((myApps.data ?? []).map((x: any) => [String(x.announcement?._id ?? x.announcement), x]));

  return (
    <Page
      title="Job Applications & Drives"
      subtitle={`Manage job applications, open job drives, file attachments, and tutor mail for ${activeTutorName}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {superAdmin && (
            <select
              className="input !w-52 text-xs"
              value={collegeId}
              onChange={e => {
                setCollegeId(e.target.value);
                setMail(m => ({ ...m, studentIds: [] }));
                setA((p: any) => ({ ...p, studentIds: [] }));
              }}
            >
              <option value="">All Tutors</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
            </select>
          )}
          {admin ? (
            <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-200/80 bg-white p-1 dark:border-zinc-800 dark:bg-[#111114]">
              {([
                ["applications", `Applications (${apps.data?.length ?? 0})`],
                ["drives", "Post Job Drive & Mail"],
                ["profiles", `User Profiles (${profiles.data?.length ?? 0})`],
              ] as const).map(([k, label]) => (
                <button key={k} type="button" className={staffTab === k ? "btn !py-1.5 !px-3 text-xs" : "btn-ghost !border-0 !shadow-none !py-1.5 !px-3 text-xs"} onClick={() => setStaffTab(k)}>
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-200/80 bg-white p-1 dark:border-zinc-800 dark:bg-[#111114]">
              <button type="button" className={userTab === "open" ? "btn !py-1.5 !px-3 text-xs" : "btn-ghost !border-0 !shadow-none !py-1.5 !px-3 text-xs"} onClick={() => setUserTab("open")}>Open Jobs ({ann.data?.length ?? 0})</button>
              <button type="button" className={userTab === "mine" ? "btn !py-1.5 !px-3 text-xs" : "btn-ghost !border-0 !shadow-none !py-1.5 !px-3 text-xs"} onClick={() => setUserTab("mine")}>My Applications ({myApps.data?.length ?? 0})</button>
            </div>
          )}
        </div>
      }
    >
      {/* USER VIEW */}
      {!admin && userTab === "open" && (
        <div className="space-y-4">
          {!ann.data?.length ? (
            <EmptyState text="No open job drives posted yet" icon={Briefcase} />
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {ann.data.map((x: any) => {
                const applied = myAppByAnn.get(String(x._id));
                return (
                  <div key={x._id} className="card space-y-3 flex flex-col justify-between">
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="font-semibold text-base">{x.company} — {x.role}</h3>
                          <div className="text-xs text-slate-500">
                            {x.collegeId?.name && <span>{x.collegeId.name} · </span>}
                            {x.salary || "Compensation TBD"} {x.location && `· ${x.location}`}
                          </div>
                        </div>
                        {applied ? (
                          <StatusBadge label={`Applied · ${applied.status}`} tone={APP_TONE[applied.status] ?? "info"} />
                        ) : (
                          <StatusBadge label="Open" tone="success" />
                        )}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">{x.description}</p>
                      <div className="flex flex-wrap gap-3 text-[11px] text-slate-500">
                        {x.minCgpa != null && <span>Min CGPA: <b>{x.minCgpa}</b></span>}
                        {x.deadline && <span>Apply by: <b>{fmt(x.deadline)}</b></span>}
                      </div>
                      {x.attachments?.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {x.attachments.map((att: any, idx: number) => (
                            <a key={att.key + idx} href={att.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50/60 px-2 py-0.5 text-xs text-indigo-700 hover:underline dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-300">
                              <Paperclip size={11} /> {att.name}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      {x.link ? (
                        <a
                          href={normalizeApplyUrl(x.link)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn text-xs"
                        >
                          <Briefcase size={13} /> Apply Now <ExternalLink size={12} />
                        </a>
                      ) : !applied ? (
                        <button
                          type="button"
                          className="btn text-xs"
                          onClick={() => setApplying({ _id: x._id, company: x.company, role: x.role, phone: me?.phone ?? "", cgpa: "", skillsText: "", coverLetter: "", resumeName: "", resumeKey: "", resumeUrl: "" })}
                        >
                          <Briefcase size={13} /> Apply Now
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!admin && userTab === "mine" && (
        <DataTable
          rows={myApps.data ?? []}
          rowKey={(r: any) => r._id}
          emptyText="You have not submitted any job applications yet"
          columns={[
            { key: "company", label: "Company & Role", render: (r: any) => <div><div className="font-semibold">{r.company}</div><div className="text-xs text-slate-500">{r.role}</div></div> },
            { key: "date", label: "Applied On", render: (r: any) => <span className="text-xs text-slate-500">{fmt(r.appliedAt)}</span> },
            { key: "resume", label: "Resume", render: (r: any) => r.resumeUrl ? <a href={r.resumeUrl} target="_blank" rel="noreferrer" className="text-xs text-indigo-600 underline">{r.resumeName || "View Resume"}</a> : <span className="text-xs text-slate-400">-</span> },
            { key: "status", label: "Status", render: (r: any) => <StatusBadge label={r.status} tone={APP_TONE[r.status] ?? "info"} /> },
            { key: "note", label: "Tutor Note", render: (r: any) => <span className="text-xs text-slate-500">{r.tutorNote || "-"}</span> },
            { key: "actions", label: "", className: "text-right w-12", render: (r: any) => <DropdownMenu actions={[{ label: "Withdraw Application", danger: true, onClick: () => delApp(r._id) }]} /> },
          ]}
        />
      )}

      {/* STAFF / TUTOR ADMIN VIEW */}
      {admin && staffTab === "applications" && (
        <div className="space-y-4">
          {stats.data && (
            <div className="grid gap-4 sm:grid-cols-3">
              <DashboardCard label="Total Applications" value={apps.data?.length ?? 0} hint={activeTutorName} icon={Briefcase} accent="indigo" />
              <DashboardCard label="Users in Scope" value={students.data?.length ?? 0} hint="Active candidate users" icon={Users} accent="sky" />
              <DashboardCard label="Eligible Profiles" value={stats.data.eligible} hint="Marked eligible for drives" accent="emerald" />
            </div>
          )}

          <DataTable
            rows={apps.data ?? []}
            rowKey={(r: any) => r._id}
            loading={apps.isLoading}
            searchPlaceholder="Search user, email, company, or role…"
            searchValue={(r: any) => `${r.fullName ?? ""} ${r.email ?? ""} ${r.company ?? ""} ${r.role ?? ""} ${r.collegeId?.name ?? ""}`}
            emptyText="No job applications submitted yet"
            filters={
              <select className="input !w-44 !py-1.5 text-xs" value={appStatusFilter} onChange={e => setAppStatusFilter(e.target.value)}>
                <option value="">All Statuses</option>
                <option value="applied">Applied</option>
                <option value="shortlisted">Shortlisted</option>
                <option value="interview">Interview</option>
                <option value="offered">Offered</option>
                <option value="rejected">Rejected</option>
              </select>
            }
            columns={[
              { key: "user", label: "Applicant User", render: (r: any) => <div><div className="font-semibold">{r.student?.name ?? r.fullName}</div><div className="text-xs text-slate-500">{r.email}</div></div> },
              { key: "job", label: "Job Drive", render: (r: any) => <div><div className="font-medium text-xs">{r.company} — {r.role}</div><div className="text-[11px] text-slate-400">{r.collegeId?.name ?? "-"}</div></div> },
              { key: "details", label: "CGPA & Skills", render: (r: any) => <div className="text-xs"><div>CGPA: <b>{r.cgpa ?? "-"}</b></div><div className="text-slate-500 truncate max-w-44">{(r.skills ?? []).join(", ") || "-"}</div></div> },
              { key: "resume", label: "Resume", render: (r: any) => r.resumeUrl ? <a href={r.resumeUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-indigo-600 underline"><Paperclip size={11} /> {r.resumeName || "Resume"}</a> : <span className="text-xs text-slate-400">-</span> },
              { key: "status", label: "Status", render: (r: any) => <StatusBadge label={r.status} tone={APP_TONE[r.status] ?? "info"} /> },
              {
                key: "actions",
                label: "",
                className: "text-right w-12",
                render: (r: any) => (
                  <DropdownMenu
                    actions={[
                      { label: "Review / Update Status", onClick: () => setReviewApp({ ...r, tutorNote: r.tutorNote ?? "" }) },
                      { label: "Delete", danger: true, onClick: () => delApp(r._id) },
                    ]}
                  />
                ),
              },
            ]}
          />
        </div>
      )}

      {admin && staffTab === "drives" && (
        <div className="space-y-5">
          {/* Horizontal Sub-Tabs: Login Placement Notification | Mail Notification */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setDriveTab("placement")}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
                driveTab === "placement"
                  ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/80"
              }`}
            >
              <Briefcase size={14} /> Login Placement Notification
            </button>
            <button
              type="button"
              onClick={() => setDriveTab("mail")}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
                driveTab === "mail"
                  ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/80"
              }`}
            >
              <Mail size={14} /> Mail Notification
            </button>
          </div>

          {driveTab === "mail" && (
            <div className="space-y-5">
              {mailCfg.data && (
                mailCfg.data.configured ? (
                  <div className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300">
                    <CheckCircle2 size={16} className="shrink-0" />
                    <span>External email provider active: <b className="uppercase">{mailCfg.data.provider}</b>. Emails and attachments will be sent via {mailCfg.data.provider}.</span>
                  </div>
                ) : (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
                    <div>
                      <div className="font-semibold">External Email Provider Not Configured</div>
                      <p className="mt-0.5 opacity-90">Add <code>RESEND_API_KEY</code> or <code>SMTP_*</code> settings in <code>.env</code> and restart the backend.</p>
                    </div>
                  </div>
                )
              )}

              <div className="card max-w-3xl space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60"><Mail size={18} /></div>
                    <div>
                      <h3 className="font-semibold">Send Mail Notification to Tutors / Users</h3>
                      <p className="text-xs text-slate-500">Scope: <b>{activeTutorName}</b></p>
                    </div>
                  </div>
                  <StatusBadge label={activeTutorName} tone="indigo" />
                </div>

                <FormInput label="Email Subject *" placeholder="e.g. Interview & Job Drive Instructions" value={mail.subject} onChange={e => setMail(p => ({ ...p, subject: e.target.value }))} />
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Message *</label>
                  <textarea className="input h-24" placeholder="Write email content for users…" value={mail.message} onChange={e => setMail(p => ({ ...p, message: e.target.value }))} />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-300">Attach Files</label>
                    <label className="btn-ghost !py-1 !px-2.5 text-xs cursor-pointer">
                      <Upload size={13} /> {mailUploading ? "Uploading…" : "Attach File"}
                      <input type="file" multiple accept={FILE_ACCEPT} className="hidden" disabled={mailUploading} onChange={e => { uploadFiles(e.target.files, "mail"); e.target.value = ""; }} />
                    </label>
                  </div>
                  {mail.attachments.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {mail.attachments.map((f, idx) => (
                        <span key={f.key + idx} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800">
                          <Paperclip size={12} /> {f.name}
                          <button type="button" className="text-slate-400 hover:text-red-500" onClick={() => setMail(p => ({ ...p, attachments: p.attachments.filter((_, i) => i !== idx) }))}><Trash2 size={12} /></button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <ToggleSwitch label="Eligible User Profiles Only" checked={mail.eligibleOnly} onChange={v => setMail(p => ({ ...p, eligibleOnly: v }))} />
                <div>
                  <div className="mb-1 text-xs font-medium text-slate-500">Select specific users in {activeTutorName} (optional)</div>
                  <StudentAssigner selected={mail.studentIds} onChange={ids => setMail(p => ({ ...p, studentIds: ids }))} collegeId={effCol || undefined} maxHeight="max-h-32" />
                </div>
                <button type="button" className="btn w-full" disabled={mailSending || mailUploading} onClick={sendTutorMail}>
                  <Send size={15} /> {mailSending ? "Sending Mail…" : `Send Mail (${mail.studentIds.length ? `${mail.studentIds.length} Selected` : activeTutorName})`}
                </button>
              </div>

              <div className="space-y-3">
                <h3 className="font-semibold">Email Delivery Logs ({mailLogs.data?.length ?? 0})</h3>
                <DataTable
                  rows={mailLogs.data ?? []}
                  rowKey={(l: any) => l._id}
                  searchPlaceholder="Search email, user, tutor, or subject…"
                  searchValue={(l: any) => `${l.to ?? ""} ${l.subject ?? ""} ${l.user?.name ?? ""} ${l.collegeId?.name ?? ""}`}
                  emptyText="No email logs recorded yet"
                  columns={[
                    { key: "to", label: "Recipient", render: (l: any) => <div><div className="font-medium text-xs">{l.user?.name ?? l.to}</div><div className="text-xs text-slate-500">{l.to}</div></div> },
                    { key: "college", label: "Tutor", render: (l: any) => <span className="text-xs">{l.collegeId?.name ?? "-"}</span> },
                    { key: "subject", label: "Subject", render: (l: any) => <span className="text-xs">{l.subject}</span> },
                    { key: "status", label: "Status", render: (l: any) => <StatusBadge label={l.status} tone={l.status === "sent" ? "success" : l.status === "failed" ? "danger" : l.status === "skipped" ? "warning" : "info"} /> },
                    { key: "note", label: "Delivery Note", render: (l: any) => <span className="text-xs text-slate-500">{l.sentAt ? `Sent ${fmt(l.sentAt)}` : (l.error || "Queued")}</span> },
                  ]}
                />
              </div>
            </div>
          )}

          {driveTab === "placement" && (
            <div className="space-y-5">
              <div className="card max-w-3xl space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="grid h-9 w-9 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60"><Briefcase size={18} /></div>
                    <div>
                      <h3 className="font-semibold">Post Job Drive (Login Placement Notification)</h3>
                      <p className="text-xs text-slate-500">Publishes the job post to user logins with an external Apply Link</p>
                    </div>
                  </div>
                  <StatusBadge label={activeTutorName} tone="indigo" />
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <FormInput placeholder="Company *" value={a.company ?? ""} onChange={sa("company")} />
                  <FormInput placeholder="Job Role *" value={a.role ?? ""} onChange={sa("role")} />
                </div>
                <textarea className="input h-20" placeholder="Job description & requirements *" value={a.description ?? ""} onChange={sa("description")} />
                <div className="grid grid-cols-2 gap-2.5">
                  <FormInput placeholder="Package (e.g. 12 LPA)" value={a.salary ?? ""} onChange={sa("salary")} />
                  <FormInput placeholder="Location" value={a.location ?? ""} onChange={sa("location")} />
                  <FormInput type="number" step="0.1" placeholder="Min CGPA" value={a.minCgpa ?? ""} onChange={sa("minCgpa")} />
                  <FormInput type="date" value={a.deadline ?? ""} onChange={sa("deadline")} />
                </div>
                <FormInput label="Apply Link *" type="url" placeholder="https://company.com/careers/apply" value={a.link ?? ""} onChange={sa("link")} />
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-300">Attach Job Brochure / JD Files</label>
                    <label className="btn-ghost !py-1 !px-2.5 text-xs cursor-pointer">
                      <Upload size={13} /> {annUploading ? "Uploading…" : "Attach File"}
                      <input type="file" multiple accept={FILE_ACCEPT} className="hidden" disabled={annUploading} onChange={e => { uploadFiles(e.target.files, "ann"); e.target.value = ""; }} />
                    </label>
                  </div>
                  {a.attachments?.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {a.attachments.map((f: AttachmentItem, idx: number) => (
                        <span key={f.key + idx} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800">
                          <Paperclip size={12} /> {f.name}
                          <button type="button" className="text-slate-400 hover:text-red-500" onClick={() => setA((p: any) => ({ ...p, attachments: p.attachments.filter((_: any, i: number) => i !== idx) }))}><Trash2 size={12} /></button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <ToggleSwitch label="Eligible User Profiles Only" checked={!!a.eligibleOnly} onChange={v => setA((p: any) => ({ ...p, eligibleOnly: v }))} />
                <div>
                  <div className="mb-1 text-xs font-medium text-slate-500">Target specific users (optional)</div>
                  <StudentAssigner selected={a.studentIds ?? []} onChange={ids => setA((p: any) => ({ ...p, studentIds: ids }))} collegeId={effCol || undefined} maxHeight="max-h-28" />
                </div>
                <button
                  className="btn-ghost w-full"
                  disabled={annUploading}
                  onClick={async () => {
                    if (!a.company?.trim() || !a.role?.trim() || !a.description?.trim()) {
                      toast.warning("Required fields", "Enter company, job role, and description.");
                      return;
                    }
                    if (!a.link?.trim()) {
                      toast.warning("Apply Link required", "Enter the job application URL before publishing.");
                      return;
                    }
                    try { setPrev(await send("/placements/announcements/preview", body())); } catch (e: any) { toast.error("Preview error", e.message); }
                  }}
                >
                  Preview Job Drive &amp; Recipient Count
                </button>
                {prev && (
                  <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/40 p-3.5 text-sm dark:border-indigo-900/50 dark:bg-indigo-950/30">
                    <div className="mb-2 text-xs font-medium text-indigo-700 dark:text-indigo-300">{prev.recipients} recipient(s) in {activeTutorName}</div>
                    <div className="prose-sm text-xs" dangerouslySetInnerHTML={{ __html: prev.html }} />
                    <button
                      className="btn mt-3 w-full"
                      onClick={async () => {
                        const ok = await confirm({ title: "Publish job drive & notify users?", description: `Will notify ${prev.recipients} user(s) in ${activeTutorName}.`, confirmLabel: "Confirm & Publish" });
                        if (!ok) return;
                        try {
                          const r = await send("/placements/announcements/send", { ...body(), confirm: true });
                          reportDelivery(r, "Job drive");
                          setPrev(null);
                          setA({ eligibleOnly: false, studentIds: [], attachments: [] });
                          refreshAll();
                        } catch (e: any) { toast.error("Publish failed", e.message); }
                      }}
                    >
                      Confirm &amp; Publish Drive
                    </button>
                  </div>
                )}
              </div>

              <div className="card space-y-3">
                <h3 className="font-semibold">Posted Job Drives ({ann.data?.length ?? 0})</h3>
                {!ann.data?.length ? (
                  <EmptyState text="No job drives published yet" />
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {ann.data.map((x: any) => (
                      <div key={x._id} className="flex items-start justify-between gap-3 py-3 text-sm">
                        <div className="space-y-1">
                          <div className="font-semibold">
                            {x.company} — {x.role}
                            {x.collegeId?.name && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">{x.collegeId.name}</span>}
                            <span className="ml-2 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">{x.applicationsCount ?? 0} Applicant(s)</span>
                          </div>
                          <div className="text-xs text-slate-500">{x.salary || "-"} {x.location && `· ${x.location}`} {x.deadline && `· apply by ${fmt(x.deadline)}`}</div>
                          {x.link && (
                            <a href={normalizeApplyUrl(x.link)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline dark:text-indigo-400">
                              <ExternalLink size={11} /> {x.link}
                            </a>
                          )}
                        </div>
                        <DropdownMenu actions={[{ label: "Edit", onClick: () => setEditAnn({ ...x, deadline: x.deadline ? String(x.deadline).slice(0, 10) : "" }) }, { label: "Delete", danger: true, onClick: () => delAnn(x._id) }]} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {admin && staffTab === "profiles" && (
        <div className="space-y-4">
          {stats.data?.byDept?.length > 0 && (
            <div className="card">
              <h3 className="mb-3 text-sm font-semibold">User Profiles by Department</h3>
              <div style={{ height: 210 }}>
                <ResponsiveContainer>
                  <BarChart data={stats.data.byDept}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                    <XAxis dataKey="name" fontSize={12} />
                    <YAxis allowDecimals={false} fontSize={12} />
                    <Tooltip />
                    <Bar dataKey="n" fill="#4F46E5" radius={[6, 6, 0, 0]} name="Users" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between">
            <h3 className="font-semibold">User Job Profiles ({profiles.data?.length ?? 0})</h3>
            <button className="btn text-xs" onClick={() => setEditProf({ studentId: students.data?.[0]?._id ?? "", cgpa: 8, backlogs: 0, skillsText: "", phone: "", eligible: true })}>
              + Add User Profile
            </button>
          </div>
          <DataTable
            rows={profiles.data ?? []}
            rowKey={(p: any) => p._id}
            searchPlaceholder="Search user, roll, or skills…"
            searchValue={(p: any) => `${p.student?.name ?? ""} ${p.student?.rollNo ?? ""} ${(p.skills ?? []).join(" ")}`}
            emptyText="No user job profiles added yet"
            columns={[
              { key: "student", label: "User", sortValue: (p: any) => p.student?.name ?? "", render: (p: any) => <span><b>{p.student?.name}</b> <span className="text-xs text-slate-500">{p.student?.rollNo}</span></span> },
              { key: "cgpa", label: "CGPA", sortValue: (p: any) => p.cgpa, render: (p: any) => p.cgpa },
              { key: "backlogs", label: "Backlogs", render: (p: any) => p.backlogs },
              { key: "skills", label: "Skills", render: (p: any) => <span className="text-xs">{(p.skills ?? []).join(", ") || "-"}</span> },
              { key: "eligible", label: "Status", render: (p: any) => <StatusBadge label={p.eligible ? "Eligible" : "Ineligible"} tone={p.eligible ? "success" : "neutral"} /> },
              {
                key: "actions",
                label: "",
                className: "text-right w-12",
                render: (p: any) => (
                  <DropdownMenu
                    actions={[
                      { label: "Edit Profile", onClick: () => setEditProf({ ...p, studentId: p.student?._id, skillsText: (p.skills ?? []).join(", ") }) },
                      { label: "Delete", danger: true, onClick: () => delProf(p._id) },
                    ]}
                  />
                ),
              },
            ]}
          />
        </div>
      )}

      {/* User Job Application Modal */}
      {applying && (
        <Modal title={`Apply: ${applying.company} — ${applying.role}`} onClose={() => setApplying(null)}>
          <div className="grid grid-cols-2 gap-2.5">
            <FormInput label="Phone" placeholder="+91…" value={applying.phone} onChange={e => setApplying({ ...applying, phone: e.target.value })} />
            <FormInput label="CGPA" type="number" step="0.01" placeholder="8.5" value={applying.cgpa} onChange={e => setApplying({ ...applying, cgpa: e.target.value })} />
          </div>
          <FormInput label="Key Skills (comma separated)" placeholder="React, TypeScript, Node.js" value={applying.skillsText} onChange={e => setApplying({ ...applying, skillsText: e.target.value })} />
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Cover Letter / Pitch</label>
            <textarea className="input h-20" placeholder="Briefly describe your experience & projects…" value={applying.coverLetter} onChange={e => setApplying({ ...applying, coverLetter: e.target.value })} />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Resume (PDF / DOC / DOCX)</label>
            <div className="flex items-center gap-2">
              <label className="btn-ghost text-xs cursor-pointer">
                <Upload size={13} /> {applying.resumeName ? "Change Resume" : "Upload Resume"}
                <input type="file" accept=".pdf,.doc,.docx" className="hidden" onChange={e => { uploadResume(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
              {applying.resumeName && <span className="text-xs text-emerald-600">{applying.resumeName}</span>}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setApplying(null)}>Cancel</button>
            <button type="button" className="btn" disabled={applyBusy} onClick={submitJobApplication}>{applyBusy ? "Submitting…" : "Submit Application"}</button>
          </div>
        </Modal>
      )}

      {/* Staff Review Application Modal */}
      {reviewApp && (
        <Modal title={`Review Application — ${reviewApp.student?.name ?? reviewApp.fullName}`} subtitle={`${reviewApp.company} — ${reviewApp.role}`} onClose={() => setReviewApp(null)}>
          <SelectField label="Application Status" value={reviewApp.status} onChange={e => setReviewApp({ ...reviewApp, status: e.target.value })}>
            <option value="applied">Applied</option>
            <option value="shortlisted">Shortlisted</option>
            <option value="interview">Interview</option>
            <option value="offered">Offered</option>
            <option value="rejected">Rejected</option>
          </SelectField>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Tutor Note / Feedback</label>
            <textarea className="input h-20" placeholder="Feedback or interview next steps…" value={reviewApp.tutorNote} onChange={e => setReviewApp({ ...reviewApp, tutorNote: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setReviewApp(null)}>Cancel</button>
            <button type="button" className="btn" onClick={saveAppReview}>Update Application</button>
          </div>
        </Modal>
      )}

      {editAnn && (
        <Modal title="Edit Job Drive" onClose={() => setEditAnn(null)}>
          <FormInput label="Company" value={editAnn.company} onChange={e => setEditAnn({ ...editAnn, company: e.target.value })} />
          <FormInput label="Role" value={editAnn.role} onChange={e => setEditAnn({ ...editAnn, role: e.target.value })} />
          <textarea className="input h-20" placeholder="Description" value={editAnn.description} onChange={e => setEditAnn({ ...editAnn, description: e.target.value })} />
          <div className="grid grid-cols-3 gap-2">
            <FormInput label="Package" value={editAnn.salary ?? ""} onChange={e => setEditAnn({ ...editAnn, salary: e.target.value })} />
            <FormInput label="Location" value={editAnn.location ?? ""} onChange={e => setEditAnn({ ...editAnn, location: e.target.value })} />
            <FormInput label="Deadline" type="date" value={editAnn.deadline ?? ""} onChange={e => setEditAnn({ ...editAnn, deadline: e.target.value })} />
          </div>
          <FormInput label="Apply Link *" type="url" placeholder="https://company.com/careers/apply" value={editAnn.link ?? ""} onChange={e => setEditAnn({ ...editAnn, link: e.target.value })} />
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setEditAnn(null)}>Cancel</button>
            <button className="btn" onClick={saveAnnEdit}>Save</button>
          </div>
        </Modal>
      )}

      {editProf && (
        <Modal title={editProf._id ? "Edit User Profile" : "Add User Profile"} onClose={() => setEditProf(null)}>
          {!editProf._id && (
            <SelectField label="User" value={editProf.studentId} onChange={e => setEditProf({ ...editProf, studentId: e.target.value })}>
              {students.data?.map((st: any) => <option key={st._id} value={st._id}>{st.name} ({st.rollNo || st.email})</option>)}
            </SelectField>
          )}
          <div className="grid grid-cols-2 gap-2">
            <FormInput label="CGPA" type="number" step="0.01" value={editProf.cgpa} onChange={e => setEditProf({ ...editProf, cgpa: e.target.value })} />
            <FormInput label="Backlogs" type="number" value={editProf.backlogs} onChange={e => setEditProf({ ...editProf, backlogs: e.target.value })} />
          </div>
          <FormInput label="Phone" value={editProf.phone ?? ""} onChange={e => setEditProf({ ...editProf, phone: e.target.value })} />
          <FormInput label="Skills (comma separated)" value={editProf.skillsText} onChange={e => setEditProf({ ...editProf, skillsText: e.target.value })} />
          <ToggleSwitch label="Eligible for Job Drives" checked={!!editProf.eligible} onChange={v => setEditProf({ ...editProf, eligible: v })} />
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setEditProf(null)}>Cancel</button>
            <button className="btn" onClick={saveProf}>Save Profile</button>
          </div>
        </Modal>
      )}
    </Page>
  );
}
