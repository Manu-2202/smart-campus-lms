import { Router } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ApiError, admins, ah, audit, authenticate, ok, staff, validate } from "../lib/http.js";
import { requireRole, resolveCollegeScope, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { Announcement, EmailLog, JobApplication, Notification, User, oid } from "../models.js";
import { MailAttachment, mailProvider, sendMail } from "../lib/mailer.js";
import { enqueueMail } from "../lib/queue.js";
import { emitCollege } from "../lib/sockets.js";

const r = Router();
const UPLOAD_DIR = path.resolve(process.cwd(), "uploads", "materials");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const attachmentSchema = z.object({
  name: z.string().min(1),
  key: z.string().min(1),
  url: z.string().optional(),
});

async function loadMailAttachments(items: z.infer<typeof attachmentSchema>[]): Promise<MailAttachment[]> {
  const out: MailAttachment[] = [];
  for (const item of items) {
    if (item.key.startsWith("local:")) {
      const safe = path.basename(item.key.slice(6));
      try {
        const content = await fs.readFile(path.join(UPLOAD_DIR, safe));
        out.push({ filename: item.name, content });
      } catch { /* ignore missing local attachment */ }
    }
  }
  return out;
}

r.use(authenticate);

r.get("/announcements", ah(async (req, res) => {
  const q: any = {};
  const cid = resolveCollegeScope(req, req.query.collegeId);
  if (cid) q.collegeId = cid;
  const list = await Announcement.find(q).sort({ createdAt: -1 }).limit(50).populate("collegeId", "name code").select("-createdBy").lean();
  const ids = list.map((x: any) => x._id);
  const counts = ids.length ? await JobApplication.aggregate([{ $match: { announcement: { $in: ids } } }, { $group: { _id: "$announcement", n: { $sum: 1 } } }]) : [];
  const cm = new Map(counts.map((c: any) => [String(c._id), c.n]));
  ok(res, list.map((x: any) => ({ ...x, applicationsCount: cm.get(String(x._id)) ?? 0 })));
}));

// ---------- Job Applications (User apply + Tutor/Staff review) ----------
r.get("/applications/me", ah(async (req, res) => {
  const list = await JobApplication.find({ student: req.user!.id })
    .sort({ appliedAt: -1 })
    .populate("announcement", "company role salary location deadline")
    .populate("collegeId", "name code");
  ok(res, list);
}));

r.post("/applications", validate(z.object({
  announcementId: z.string().min(1),
  phone: z.string().max(30).optional(),
  cgpa: z.coerce.number().min(0).max(10).optional(),
  skills: z.array(z.string()).default([]),
  coverLetter: z.string().max(3000).optional(),
  resumeName: z.string().optional(),
  resumeKey: z.string().optional(),
  resumeUrl: z.string().optional(),
})), ah(async (req, res) => {
  const ann = await Announcement.findById(req.body.announcementId);
  if (!ann) throw new ApiError(404, "NOT_FOUND", "Job drive not found");
  if (req.user!.role !== "super_admin" && String(ann.collegeId) !== String(req.user!.collegeId)) {
    throw new ApiError(403, "TENANT_FORBIDDEN", "Job drive does not belong to your tutor");
  }
  if (ann.deadline && new Date(ann.deadline).getTime() < Date.now() - 86_400_000) {
    throw new ApiError(400, "DEADLINE_PASSED", "Application deadline has passed");
  }
  const u = await User.findById(req.user!.id).select("name email phone collegeId departmentId");
  if (!u) throw new ApiError(404, "NOT_FOUND", "User not found");

  const dup = await JobApplication.findOne({ announcement: ann._id, student: u._id });
  if (dup) throw new ApiError(409, "ALREADY_APPLIED", "You have already applied for this job drive");

  const app = await JobApplication.create({
    collegeId: ann.collegeId,
    departmentId: u.departmentId,
    announcement: ann._id,
    student: u._id,
    company: ann.company,
    role: ann.role,
    fullName: u.name,
    email: u.email,
    phone: req.body.phone || u.phone,
    cgpa: req.body.cgpa,
    skills: req.body.skills,
    coverLetter: req.body.coverLetter,
    resumeName: req.body.resumeName,
    resumeKey: req.body.resumeKey,
    resumeUrl: req.body.resumeUrl,
    status: "applied",
  });
  await audit(req, "job.apply", "JobApplication", String(app._id), { company: ann.company, role: ann.role });
  ok(res, await JobApplication.findById(app._id).populate("announcement", "company role salary location deadline").populate("collegeId", "name code"));
}));

r.get("/applications", requireRole(...staff), ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, scopeDeptFor: [] });
  if (req.query.announcementId) q.announcement = String(req.query.announcementId);
  if (req.query.status) q.status = String(req.query.status);
  const items = await JobApplication.find(q)
    .sort({ appliedAt: -1 })
    .limit(200)
    .populate("student", "name email rollNo")
    .populate("announcement", "company role salary location deadline")
    .populate("collegeId", "name code");
  ok(res, items);
}));

r.patch("/applications/:id", requireRole(...staff), validate(z.object({
  status: z.enum(["applied", "shortlisted", "interview", "offered", "rejected"]),
  tutorNote: z.string().max(1000).optional(),
})), ah(async (req, res) => {
  const existing = await JobApplication.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const updated = await JobApplication.findByIdAndUpdate(
    req.params.id,
    { status: req.body.status, ...(req.body.tutorNote !== undefined ? { tutorNote: req.body.tutorNote } : {}) },
    { new: true }
  ).populate("student", "name email rollNo").populate("announcement", "company role").populate("collegeId", "name code");
  await Notification.create({
    collegeId: existing!.collegeId,
    user: existing!.student,
    title: `Job Application Update: ${existing!.company ?? "Job"}`,
    body: `Your application status for ${existing!.role ?? "the role"} is now "${req.body.status}".`,
    type: "placement",
  }).catch(() => {});
  await audit(req, "job.application.update", "JobApplication", req.params.id, { status: req.body.status });
  ok(res, updated);
}));

r.delete("/applications/:id", ah(async (req, res) => {
  const existing = await JobApplication.findById(req.params.id);
  if (!existing) return ok(res, { ok: true });
  const isOwner = String(existing.student) === String(req.user!.id);
  if (!isOwner) verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await JobApplication.findByIdAndDelete(req.params.id);
  await audit(req, "job.application.delete", "JobApplication", req.params.id);
  ok(res, { ok: true });
}));

r.use(requireRole(...admins));

// ---------- mail configuration & delivery logs ----------
r.get("/mail/config", ah(async (_req, res) => {
  const provider = mailProvider();
  ok(res, { configured: provider !== "none", provider });
}));

r.get("/mail/logs", ah(async (req, res) => {
  const q: any = {};
  const cid = resolveCollegeScope(req, req.query.collegeId);
  if (cid) q.collegeId = cid;
  const logs = await EmailLog.find(q)
    .sort({ createdAt: -1 })
    .limit(50)
    .populate("user", "name rollNo")
    .populate("collegeId", "name code");
  ok(res, logs);
}));

// ---------- college/candidate-scoped announcements + bulk email ----------
const annSchema = z.object({
  collegeId: z.string().optional(),
  company: z.string().min(1),
  role: z.string().min(1),
  description: z.string().min(1),
  eligibility: z.string().optional(),
  skills: z.array(z.string()).default([]),
  minCgpa: z.number().optional(),
  maxBacklogs: z.number().optional(),
  salary: z.string().optional(),
  location: z.string().optional(),
  deadline: z.coerce.date().optional(),
  interviewDate: z.coerce.date().optional(),
  link: z.string().trim().url("Apply Link must be a valid URL (e.g. https://...)"),
  departments: z.array(z.string()).default([]),
  years: z.array(z.number()).default([]),
  studentIds: z.array(z.string()).default([]),
  attachments: z.array(attachmentSchema).default([]),
});

async function audience(opts: {
  collegeId?: string;
  departments?: string[];
  years?: number[];
  studentIds?: string[];
}) {
  const uq: any = { role: "student", active: true, deletedAt: { $exists: false } };
  if (opts.collegeId) uq.collegeId = opts.collegeId;
  if (opts.studentIds?.length) uq._id = { $in: opts.studentIds };
  if (opts.departments?.length) uq.departmentId = { $in: opts.departments };
  if (opts.years?.length) uq.year = { $in: opts.years };
  return User.find(uq).select("name email rollNo collegeId");
}

const render = (a: any) => {
  const atts = Array.isArray(a.attachments) && a.attachments.length
    ? `<p><b>Attachments:</b> ${a.attachments.map((f: any) => esc(f.name)).join(", ")}</p>`
    : "";
  return `<h2>${esc(a.company)} — ${esc(a.role)}</h2><p>${esc(a.description)}</p><ul>${a.salary ? `<li>Package: ${esc(a.salary)}</li>` : ""}${a.location ? `<li>Location: ${esc(a.location)}</li>` : ""}${a.minCgpa != null ? `<li>Minimum CGPA: ${esc(a.minCgpa)}</li>` : ""}${a.deadline ? `<li>Apply by: ${new Date(a.deadline).toDateString()}</li>` : ""}</ul>${a.link ? `<p><a href="${esc(a.link)}">Apply here</a></p>` : ""}${atts}`;
};

async function dispatchLogs(logs: any[], html: string, attachments: MailAttachment[]) {
  let sent = 0, queued = 0, skipped = 0, failed = 0;
  for (const l of logs) {
    const cid = String(l.collegeId ?? "");
    // When attachments are present, send directly via mailer so attachment buffers are included
    const wasQueued = attachments.length ? false : await enqueueMail(String(l._id), { collegeId: cid }).catch(() => false);
    if (wasQueued) {
      queued += 1;
      continue;
    }
    try {
      const outcome = await sendMail(l.to, l.subject, html, attachments);
      l.status = outcome;
      if (outcome === "sent") {
        l.sentAt = new Date();
        sent += 1;
      } else {
        l.error = "External mail provider (SMTP or RESEND_API_KEY) not configured in .env";
        skipped += 1;
      }
      await l.save();
    } catch (e: any) {
      l.status = "failed";
      l.error = e?.message || "Mail delivery failed";
      await l.save();
      failed += 1;
    }
  }
  return { sent, queued, skipped, failed, provider: mailProvider() };
}

const mailSchema = z.object({
  collegeId: z.string().optional(),
  subject: z.string().min(2),
  message: z.string().min(2),
  studentIds: z.array(z.string()).default([]),
  attachments: z.array(attachmentSchema).default([]),
});

r.post("/mail/preview", validate(mailSchema), ah(async (req, res) => {
  const collegeId = req.user!.role === "super_admin"
    ? (req.body.collegeId ? resolveCollegeScope(req, req.body.collegeId) : undefined)
    : resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId && req.user!.role !== "super_admin") throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const users = await audience({ collegeId, studentIds: req.body.studentIds });
  ok(res, { recipients: users.length, sample: users.slice(0, 8), provider: mailProvider() });
}));

r.post("/mail/send", validate(mailSchema), ah(async (req, res) => {
  const collegeId = req.user!.role === "super_admin"
    ? (req.body.collegeId ? resolveCollegeScope(req, req.body.collegeId) : undefined)
    : resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId && req.user!.role !== "super_admin") throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");

  const users = await audience({ collegeId, studentIds: req.body.studentIds });
  if (!users.length) throw new ApiError(400, "NO_RECIPIENTS", "No matching active candidates found for the selected scope");

  const attFiles = await loadMailAttachments(req.body.attachments);
  const attHtml = req.body.attachments.length
    ? `<p><b>Attached files:</b> ${req.body.attachments.map((f: any) => esc(f.name)).join(", ")}</p>`
    : "";
  const html = `<div style="font-family:sans-serif;line-height:1.5"><h3>${esc(req.body.subject)}</h3><p>${esc(req.body.message).replace(/\n/g, "<br/>")}</p>${attHtml}</div>`;

  const logs = await EmailLog.insertMany(users.map(u => ({
    collegeId: u.collegeId ?? collegeId,
    user: u._id,
    to: u.email,
    subject: req.body.subject,
  })));
  await Notification.insertMany(users.map(u => ({
    collegeId: u.collegeId ?? collegeId,
    user: u._id,
    title: req.body.subject,
    body: req.body.message.slice(0, 200),
    type: "placement",
  })));

  const delivery = await dispatchLogs(logs, html, attFiles);
  const uniqueCols = [...new Set(users.map(u => String(u.collegeId ?? collegeId ?? "")).filter(Boolean))];
  for (const c of uniqueCols) emitCollege(c, "placement:mail", { subject: req.body.subject, recipients: users.length });
  await audit(req, "placement.mail.send", "EmailLog", undefined, { collegeId: collegeId ?? "all", recipients: users.length, ...delivery });
  ok(res, { recipients: users.length, ...delivery });
}));

r.post("/announcements/preview", validate(annSchema), ah(async (req, res) => {
  const collegeId = req.user!.role === "super_admin"
    ? (req.body.collegeId ? resolveCollegeScope(req, req.body.collegeId) : undefined)
    : resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId && req.user!.role !== "super_admin") throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const users = await audience({ ...req.body, collegeId });
  ok(res, { recipients: users.length, html: render(req.body), provider: mailProvider() });
}));

r.post("/announcements/send", validate(annSchema.extend({ confirm: z.literal(true) })), ah(async (req, res) => {
  const { confirm, ...a } = req.body; void confirm;
  const collegeId = req.user!.role === "super_admin"
    ? (a.collegeId ? resolveCollegeScope(req, a.collegeId) : undefined)
    : resolveCollegeScope(req, a.collegeId);
  if (!collegeId && req.user!.role !== "super_admin") throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");

  const users = await audience({ ...a, collegeId });
  if (!users.length) throw new ApiError(400, "NO_RECIPIENTS", "No matching active candidates found for the selected scope");

  const attFiles = await loadMailAttachments(a.attachments ?? []);
  const byCol = new Map<string, any[]>();
  for (const u of users) {
    const k = String(u.collegeId ?? collegeId);
    byCol.set(k, [...(byCol.get(k) ?? []), u]);
  }

  let firstAnnId: any = null;
  const allLogs: any[] = [];
  const subject = `New placement drive: ${a.company} — ${a.role}`;
  for (const [cid, colUsers] of byCol.entries()) {
    const ann = await Announcement.create({ ...a, collegeId: cid, createdBy: req.user!.id, sentAt: new Date(), recipients: colUsers.length });
    if (!firstAnnId) firstAnnId = ann._id;
    const logs = await EmailLog.insertMany(colUsers.map(u => ({ collegeId: cid, announcement: ann._id, user: u._id, to: u.email, subject })));
    allLogs.push(...logs);
    await Notification.insertMany(colUsers.map(u => ({ collegeId: cid, user: u._id, title: subject, body: a.description.slice(0, 200), type: "placement" })));
    emitCollege(cid, "placement:announcement", { id: String(ann._id), company: a.company });
  }

  const delivery = await dispatchLogs(allLogs, render(a), attFiles);
  await audit(req, "placement.announce", "Announcement", String(firstAnnId ?? ""), { collegeId: collegeId ?? "all", recipients: users.length, ...delivery });
  ok(res, { id: firstAnnId, recipients: users.length, ...delivery });
}));

r.patch("/announcements/:id", validate(annSchema.partial()), ah(async (req, res) => {
  const existing = await Announcement.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const body = { ...req.body }; delete body.collegeId;
  const a = await Announcement.findByIdAndUpdate(req.params.id, body, { new: true });
  await audit(req, "placement.announcement.update", "Announcement", req.params.id);
  ok(res, a);
}));

r.delete("/announcements/:id", ah(async (req, res) => {
  const existing = await Announcement.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await Announcement.findByIdAndDelete(req.params.id);
  await audit(req, "placement.announcement.delete", "Announcement", req.params.id);
  ok(res, { ok: true });
}));

r.get("/announcements/:id/delivery", ah(async (req, res) => {
  const existing = await Announcement.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  ok(res, await EmailLog.aggregate([{ $match: { announcement: oid(req.params.id) } }, { $group: { _id: "$status", n: { $sum: 1 } } }]));
}));

r.post("/announcements/:id/retry-failed", ah(async (req, res) => {
  const existing = await Announcement.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const f = await EmailLog.find({ announcement: req.params.id, status: "failed" });
  for (const l of f) { l.status = "queued"; await l.save(); await enqueueMail(String(l._id), { collegeId: String(existing!.collegeId) }); }
  ok(res, { requeued: f.length });
}));

export { render };
export default r;
