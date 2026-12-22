import { Router } from "express";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../env.js";
import { ApiError, ah, audit, authenticate, ok, staff, validate } from "../lib/http.js";
import { requireRole, resolveCollegeScope, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { sendMail } from "../lib/mailer.js";
import { College, EmailLog, Interview, Notification, ProctorEvent, User } from "../models.js";
import { emitInterview, emitMonitor, emitUser } from "../lib/sockets.js";
import {
  buildGoogleOAuthUrl,
  cancelGoogleCalendarEvent,
  createGoogleMeetEvent,
  exchangeGoogleOAuthCode,
  getGoogleMeetConfigStatus,
} from "../services/googleMeet.js";

const r = Router();
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function clientBaseUrl() {
  if (env.RENDER_EXTERNAL_URL?.trim()) return env.RENDER_EXTERNAL_URL.trim().replace(/\/+$/, "");
  return (env.CLIENT_ORIGIN.split(",")[0] || "http://localhost:5173").trim().replace(/\/+$/, "");
}

// Public OAuth2 callback verified via HMAC-signed state token (JWT_SECRET)
r.get("/google/callback", async (req, res) => {
  const base = clientBaseUrl();
  try {
    const code = String(req.query.code || "");
    const state = String(req.query.state || "");
    const err = req.query.error ? String(req.query.error) : "";
    if (err) return res.redirect(`${base}/interviews?google=error&reason=${encodeURIComponent(err)}`);
    if (!code || !state) return res.redirect(`${base}/interviews?google=error&reason=missing_params`);
    const p = jwt.verify(state, env.JWT_SECRET) as { sub: string; purpose?: string };
    if (p.purpose !== "google_oauth" || !p.sub) return res.redirect(`${base}/interviews?google=error&reason=invalid_state`);
    await exchangeGoogleOAuthCode(code, p.sub);
    return res.redirect(`${base}/interviews?google=connected`);
  } catch (e: any) {
    return res.redirect(`${base}/interviews?google=error&reason=${encodeURIComponent(e?.message || "oauth_failed")}`);
  }
});

r.use(authenticate);

const PHONE_TERMINATION_REASON = "Terminated – Mobile Phone Detected";

const EVENT_SEVERITY: Record<string, "info" | "low" | "medium" | "high"> = {
  tab_switch: "medium",
  window_blur: "low",
  camera_lost: "high",
  camera_restored: "info",
  camera_permission_revoked: "high",
  mic_revoked: "high",
  mic_muted: "medium",
  mic_noise_detected: "medium",
  mic_restored: "info",
  multiple_faces: "medium",
  face_missing: "low",
  looking_away: "medium",
  phone_warning: "medium",
  possible_phone: "high",
  phone_repeated: "high",
  fullscreen_exit: "low",
  clipboard_attempt: "low",
  consent_given: "info",
};

const EVENT_DESC: Record<string, string> = {
  tab_switch: "Browser tab switched or window focus lost during interview",
  window_blur: "Interview window lost focus",
  camera_lost: "Candidate camera disconnected or disabled",
  camera_restored: "Candidate camera restored",
  camera_permission_revoked: "Camera permission revoked",
  mic_revoked: "Microphone permission revoked or muted by browser",
  mic_muted: "Microphone muted during interview",
  mic_noise_detected: "High background noise detected via microphone",
  mic_restored: "Microphone restored",
  multiple_faces: "Multiple faces detected in camera view",
  face_missing: "Candidate face not visible in camera",
  looking_away: "Candidate repeatedly looking away from camera",
  phone_warning: "Possible mobile-like object detected — warning issued",
  possible_phone: "Mobile phone confirmed in camera view — immediate termination",
  phone_repeated: "Mobile phone detected repeatedly",
  fullscreen_exit: "Candidate exited full-screen mode",
  clipboard_attempt: "Clipboard action attempted",
  consent_given: "Candidate verified camera/mic and confirmed guidelines",
};

const baseCreateSchema = z.object({
  collegeId: z.string().optional(),
  departmentId: z.string().optional(),
  title: z.string().min(2),
  description: z.string().optional(),
  candidateId: z.string().optional(),
  candidateName: z.string().optional(),
  candidateEmail: z.string().email().optional(),
  interviewerId: z.string().optional(),
  scheduledAt: z.coerce.date(),
  endTime: z.coerce.date(),
  durationMin: z.number().int().min(5).max(480).optional(),
  createGoogleMeet: z.boolean().optional(),
  idempotencyKey: z.string().max(128).optional(),
});

const createSchema = baseCreateSchema
  .refine(v => v.endTime > v.scheduledAt, { message: "endTime must be after scheduledAt" })
  .refine(v => !!(v.candidateId || (v.candidateName?.trim() && v.candidateEmail?.trim())), {
    message: "Provide candidateId or both candidateName and candidateEmail",
  });

function canAccessInterview(user: any, iv: any) {
  if (!iv || iv.deletedAt) throw new ApiError(404, "NOT_FOUND", "Interview not found");
  if (user.role === "super_admin") return;
  const colId = String(iv.collegeId?._id ?? iv.collegeId);
  if (colId !== String(user.collegeId)) throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-college access denied");
  const candId = iv.candidate ? String(iv.candidate?._id ?? iv.candidate) : null;
  const intId = String(iv.interviewer?._id ?? iv.interviewer);
  if (user.role === "student" && candId !== String(user.id)) throw new ApiError(403, "FORBIDDEN", "Not assigned to this interview");
  if (["hod", "faculty"].includes(user.role) && intId !== String(user.id) && iv.departmentId && String(iv.departmentId) !== String(user.departmentId)) {
    throw new ApiError(403, "DEPT_FORBIDDEN", "Cross-department access denied");
  }
}

r.get("/google/status", requireRole(...staff), ah(async (_req, res) => {
  ok(res, await getGoogleMeetConfigStatus());
}));

r.get("/google/auth-url", requireRole("super_admin"), ah(async (req, res) => {
  const state = jwt.sign({ sub: req.user!.id, purpose: "google_oauth" }, env.JWT_SECRET, { expiresIn: "10m" });
  ok(res, { url: buildGoogleOAuthUrl(state) });
}));

r.get("/", ah(async (req, res) => {
  const u = req.user!;
  const q: any = { ...tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId, scopeDeptFor: ["hod", "faculty"] }), deletedAt: { $exists: false } };
  if (u.role === "student") q.candidate = u.id;
  if (req.query.status) q.status = String(req.query.status);
  const items = await Interview.find(q)
    .sort({ scheduledAt: -1 })
    .limit(200)
    .populate("candidate", "name email rollNo")
    .populate("interviewer", "name email role")
    .populate("collegeId", "name code");
  ok(res, items);
}));

r.post("/", requireRole(...staff), validate(createSchema), ah(async (req, res) => {
  let collegeId = resolveCollegeScope(req, req.body.collegeId);
  const { title, description, candidateId, scheduledAt, endTime, createGoogleMeet, idempotencyKey } = req.body;
  const durationMin = req.body.durationMin || Math.max(5, Math.round((endTime.getTime() - scheduledAt.getTime()) / 60000));
  const interviewerId = req.body.interviewerId || req.user!.id;

  let cand: any = null;
  if (candidateId) {
    cand = await User.findOne({ _id: candidateId, ...(collegeId ? { collegeId } : {}), role: "student", deletedAt: { $exists: false } });
    if (!cand) throw new ApiError(400, "BAD_CANDIDATE", "Candidate not found in this college");
    if (!collegeId) collegeId = String(cand.collegeId);
  } else if (req.body.candidateEmail) {
    cand = await User.findOne({
      email: req.body.candidateEmail.trim().toLowerCase(),
      ...(collegeId ? { collegeId } : {}),
      role: "student",
      deletedAt: { $exists: false },
    });
    if (!collegeId && cand?.collegeId) collegeId = String(cand.collegeId);
  }

  if (!collegeId && req.user!.role === "super_admin") {
    const firstCol = await College.findOne({ active: true }).sort({ createdAt: 1 }).select("_id");
    collegeId = firstCol ? String(firstCol._id) : undefined;
  }
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");

  // Idempotency guard prevents duplicate Google Calendar events / interview records on rapid clicks
  if (idempotencyKey) {
    const existingDup = await Interview.findOne({ collegeId, idempotencyKey, deletedAt: { $exists: false } })
      .populate("candidate", "name email rollNo")
      .populate("interviewer", "name email role")
      .populate("collegeId", "name code");
    if (existingDup) return ok(res, existingDup);
  }

  const intUser = await User.findOne({ _id: interviewerId, deletedAt: { $exists: false } });
  if (!intUser || (intUser.role !== "super_admin" && String(intUser.collegeId) !== String(collegeId))) {
    throw new ApiError(400, "BAD_INTERVIEWER", "Interviewer not found in this college");
  }

  const candidateName = (req.body.candidateName || cand?.name || "").trim();
  const candidateEmail = (req.body.candidateEmail || cand?.email || "").trim().toLowerCase();
  if (!candidateName || !candidateEmail) {
    throw new ApiError(400, "CANDIDATE_REQUIRED", "Candidate name and valid email address are required");
  }

  let googleEventId: string | undefined;
  let googleMeetUrl: string | undefined;
  if (createGoogleMeet) {
    const meet = await createGoogleMeetEvent({
      title: title.trim(),
      description: description?.trim(),
      candidateName,
      candidateEmail,
      startTime: scheduledAt,
      endTime,
      requestId: idempotencyKey || crypto.randomUUID(),
    });
    googleEventId = meet.googleEventId;
    googleMeetUrl = meet.googleMeetUrl;
  }

  const iv = await Interview.create({
    collegeId,
    departmentId: req.body.departmentId || cand?.departmentId,
    title: title.trim(),
    description: description?.trim() || undefined,
    candidate: cand?._id,
    candidateName,
    candidateEmail,
    interviewer: intUser._id,
    scheduledAt,
    endTime,
    durationMin,
    roomCode: crypto.randomUUID().slice(0, 8).toUpperCase(),
    ...(googleEventId ? { googleEventId } : {}),
    ...(googleMeetUrl ? { googleMeetUrl } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    createdBy: req.user!.id,
  });

  if (cand?._id) {
    await Notification.create({
      collegeId,
      user: cand._id,
      title: "Interview Scheduled",
      body: googleMeetUrl
        ? `Your Google Meet interview "${iv.title}" is scheduled. Join link: ${googleMeetUrl}`
        : `You are scheduled for "${iv.title}".`,
      type: "interview",
    }).catch(() => {});
  }

  await audit(req, createGoogleMeet ? "interview.create_google_meet" : "interview.create", "Interview", String(iv._id), {
    candidateId: cand ? String(cand._id) : undefined,
    candidateEmail,
    interviewerId,
    hasGoogleMeet: !!googleMeetUrl,
  });

  const populated = await Interview.findById(iv._id)
    .populate("candidate", "name email rollNo")
    .populate("interviewer", "name email role")
    .populate("collegeId", "name code");
  ok(res, populated);
}));

r.post("/:id/share-email", requireRole(...staff), ah(async (req, res) => {
  const iv = await Interview.findById(req.params.id)
    .populate("candidate", "name email rollNo")
    .populate("collegeId", "name code");
  canAccessInterview(req.user!, iv);
  if (!iv!.googleMeetUrl) {
    throw new ApiError(400, "NO_MEET_LINK", "This interview does not have a Google Meet link.");
  }
  const to = (iv!.candidateEmail || (iv!.candidate as any)?.email || "").trim().toLowerCase();
  if (!to) throw new ApiError(400, "NO_CANDIDATE_EMAIL", "Candidate email address is missing.");

  const candidateName = iv!.candidateName || (iv!.candidate as any)?.name || "Candidate";
  const orgName = (iv!.collegeId as any)?.name || "Smart Campus";
  const dateStr = new Date(iv!.scheduledAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const startStr = new Date(iv!.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  const endStr = new Date(iv!.endTime).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

  const subject = `Interview Invitation: ${iv!.title}`;
  const html = `
    <div style="font-family:Inter,system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e4e4e7;border-radius:12px;color:#18181b">
      <div style="font-size:12px;font-weight:600;color:#4f46e5;text-transform:uppercase;letter-spacing:.05em">${esc(orgName)}</div>
      <h2 style="margin:8px 0 4px;font-size:20px">${esc(iv!.title)}</h2>
      <p style="margin:0 0 16px;color:#52525b;font-size:14px">Hello ${esc(candidateName)}, you are invited to attend an online interview session.</p>
      <div style="background:#f4f4f5;border-radius:10px;padding:14px;margin-bottom:18px;font-size:13px;line-height:1.6">
        <div><strong>Date:</strong> ${esc(dateStr)}</div>
        <div><strong>Time:</strong> ${esc(startStr)} – ${esc(endStr)}</div>
        ${iv!.description ? `<div><strong>Notes:</strong> ${esc(iv!.description)}</div>` : ""}
      </div>
      <a href="${esc(iv!.googleMeetUrl)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:8px">Join Google Meet</a>
      <p style="margin:14px 0 0;font-size:12px;color:#71717a;word-break:break-all">Joining link: <a href="${esc(iv!.googleMeetUrl)}" style="color:#4f46e5">${esc(iv!.googleMeetUrl)}</a></p>
    </div>
  `;

  let status: "sent" | "skipped" | "failed" = "failed";
  let errorMsg: string | undefined;
  try {
    status = await sendMail(to, subject, html);
  } catch (e: any) {
    errorMsg = e?.message || "Email send failed";
  }

  await EmailLog.create({
    collegeId: iv!.collegeId?._id ?? iv!.collegeId,
    ...(iv!.candidate ? { user: (iv!.candidate as any)._id ?? iv!.candidate } : {}),
    to,
    subject,
    status,
    error: errorMsg,
  }).catch(() => {});

  if (iv!.candidate) {
    await Notification.create({
      collegeId: iv!.collegeId?._id ?? iv!.collegeId,
      user: (iv!.candidate as any)._id ?? iv!.candidate,
      title: `Interview Invitation: ${iv!.title}`,
      body: `Google Meet link (${dateStr}, ${startStr}): ${iv!.googleMeetUrl}`,
      type: "interview",
    }).catch(() => {});
  }

  if (status === "failed") throw new ApiError(502, "EMAIL_FAILED", errorMsg || "Failed to send email invitation");
  await audit(req, "interview.share_email", "Interview", String(iv!._id), { to, status });
  ok(res, { status, recipient: to, googleMeetUrl: iv!.googleMeetUrl });
}));

r.patch("/:id/cancel", requireRole(...staff), ah(async (req, res) => {
  const existing = await Interview.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).select("+googleEventId");
  verifyResourceOwnership(req.user!, existing);
  if (existing!.status === "completed") throw new ApiError(409, "COMPLETED", "Cannot cancel a completed interview");
  await cancelGoogleCalendarEvent((existing as any).googleEventId);
  const updated = await Interview.findByIdAndUpdate(
    req.params.id,
    { status: "cancelled", endedAt: new Date(), cameraStatus: "ended", micStatus: "ended" },
    { new: true }
  )
    .populate("candidate", "name email rollNo")
    .populate("interviewer", "name email role")
    .populate("collegeId", "name code");
  await audit(req, "interview.cancel", "Interview", req.params.id);
  ok(res, updated);
}));

r.patch("/:id", requireRole(...staff), validate(baseCreateSchema.partial()), ah(async (req, res) => {
  const existing = await Interview.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing);
  const body: any = { ...req.body };
  delete body.collegeId;
  if (body.candidateId) { body.candidate = body.candidateId; delete body.candidateId; }
  if (body.interviewerId) { body.interviewer = body.interviewerId; delete body.interviewerId; }
  const updated = await Interview.findByIdAndUpdate(req.params.id, body, { new: true })
    .populate("candidate", "name email rollNo")
    .populate("interviewer", "name email role")
    .populate("collegeId", "name code");
  await audit(req, "interview.update", "Interview", req.params.id);
  ok(res, updated);
}));

r.delete("/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await Interview.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).select("+googleEventId");
  verifyResourceOwnership(req.user!, existing);
  await cancelGoogleCalendarEvent((existing as any).googleEventId);
  await Interview.findByIdAndUpdate(req.params.id, { deletedAt: new Date() });
  await audit(req, "interview.delete", "Interview", req.params.id);
  ok(res, { ok: true });
}));

r.get("/:id", ah(async (req, res) => {
  const iv = await Interview.findById(req.params.id)
    .populate("candidate", "name email rollNo")
    .populate("interviewer", "name email role")
    .populate("collegeId", "name code");
  canAccessInterview(req.user!, iv);
  const isCandidate = !!(iv!.candidate && String((iv!.candidate as any)._id) === String(req.user!.id));
  const events = isCandidate ? [] : await ProctorEvent.find({ interview: iv!._id }).sort({ createdAt: -1 }).limit(50);
  ok(res, {
    interview: iv,
    role: isCandidate ? "candidate" : "interviewer",
    events,
    serverNow: Date.now(),
  });
}));

r.post("/:id/join", validate(z.object({ consent: z.boolean().optional() })), ah(async (req, res) => {
  const iv = await Interview.findById(req.params.id)
    .populate("candidate", "name email rollNo")
    .populate("interviewer", "name email role")
    .populate("collegeId", "name code");
  canAccessInterview(req.user!, iv);

  if (iv!.status === "terminated" || iv!.mobileDetected) {
    throw new ApiError(403, "TERMINATED", iv!.terminationReason || "This interview session was terminated and cannot be re-entered");
  }
  if (iv!.status === "completed") {
    throw new ApiError(409, "COMPLETED", "This interview has already been completed");
  }

  const now = new Date();
  const isCandidate = !!(iv!.candidate && String((iv!.candidate as any)._id) === String(req.user!.id));
  if (isCandidate && !req.body.consent) {
    throw new ApiError(400, "CONSENT_REQUIRED", "Camera, microphone & monitoring confirmation is required before joining");
  }
  if (isCandidate && now < new Date(iv!.scheduledAt.getTime() - 10 * 60000)) {
    throw new ApiError(403, "NOT_STARTED", "Interview window has not opened yet (opens 10 min before scheduled time)");
  }
  if (now >= iv!.endTime) {
    throw new ApiError(403, "ENDED", "Interview time window has ended");
  }

  if (isCandidate) {
    if (!iv!.startedAt) iv!.startedAt = now;
    if (!iv!.consentAt) iv!.consentAt = now;
    iv!.status = "in_progress";
    iv!.cameraStatus = "active";
    iv!.micStatus = "active";
    await iv!.save();
    await audit(req, "interview.join", "Interview", String(iv!._id));
    emitMonitor("interview:updated", { interviewId: String(iv!._id), status: iv!.status }, { collegeId: String((iv!.collegeId as any)._id ?? iv!.collegeId) });
  } else if (iv!.status === "scheduled") {
    await audit(req, "interview.interviewer_join", "Interview", String(iv!._id));
  }

  const deadlineAt = new Date(Math.min((iv!.startedAt ?? now).getTime() + (iv!.durationMin ?? 30) * 60000, iv!.endTime.getTime()));
  ok(res, {
    interview: iv,
    role: isCandidate ? "candidate" : "interviewer",
    deadlineAt,
    serverNow: Date.now(),
  });
}));

r.post("/:id/identity", requireRole(...staff), validate(z.object({ verified: z.boolean().default(true) })), ah(async (req, res) => {
  const iv = await Interview.findById(req.params.id);
  canAccessInterview(req.user!, iv);
  iv!.identityVerified = req.body.verified;
  await iv!.save();
  await audit(req, "interview.identity", "Interview", String(iv!._id), { verified: req.body.verified });
  emitInterview(String(iv!._id), "interview:updated", { identityVerified: iv!.identityVerified });
  ok(res, iv);
}));

r.patch("/:id/evaluate", requireRole(...staff), validate(z.object({
  feedback: z.string().optional(),
  rating: z.number().min(1).max(10).optional(),
  recommendation: z.enum(["strong_hire", "hire", "hold", "no_hire", "pending"]).optional(),
})), ah(async (req, res) => {
  const iv = await Interview.findById(req.params.id);
  canAccessInterview(req.user!, iv);
  Object.assign(iv!, req.body);
  await iv!.save();
  await audit(req, "interview.evaluate", "Interview", String(iv!._id), { rating: iv!.rating, recommendation: iv!.recommendation });
  ok(res, iv);
}));

r.post("/:id/complete", requireRole(...staff), validate(z.object({
  feedback: z.string().optional(),
  rating: z.number().min(1).max(10).optional(),
  recommendation: z.enum(["strong_hire", "hire", "hold", "no_hire", "pending"]).optional(),
})), ah(async (req, res) => {
  const iv = await Interview.findById(req.params.id);
  canAccessInterview(req.user!, iv);
  if (iv!.status === "terminated") throw new ApiError(409, "TERMINATED", "Interview is already terminated");
  iv!.status = "completed";
  iv!.endedAt = new Date();
  iv!.cameraStatus = "ended";
  iv!.micStatus = "ended";
  Object.assign(iv!, req.body);
  await iv!.save();
  await audit(req, "interview.complete", "Interview", String(iv!._id), { rating: iv!.rating, recommendation: iv!.recommendation });
  emitInterview(String(iv!._id), "interview:completed", { status: "completed", endedAt: iv!.endedAt });
  emitMonitor("interview:updated", { interviewId: String(iv!._id), status: "completed" }, { collegeId: String(iv!.collegeId) });
  ok(res, iv);
}));

r.post("/:id/events", validate(z.object({
  eventId: z.string().min(8).max(64),
  type: z.enum(Object.keys(EVENT_SEVERITY) as [string, ...string[]]),
  description: z.string().optional(),
  meta: z.any().optional(),
})), ah(async (req, res) => {
  const iv = await Interview.findById(req.params.id);
  canAccessInterview(req.user!, iv);
  if (iv!.status === "terminated" || iv!.status === "completed") {
    return ok(res, { action: iv!.status === "terminated" ? "terminated" : "none", terminationReason: iv!.terminationReason });
  }

  const { eventId, type, description, meta } = req.body;
  const severity = EVENT_SEVERITY[type];
  const ev = await ProctorEvent.create({
    collegeId: iv!.collegeId,
    departmentId: iv!.departmentId,
    interview: iv!._id,
    student: iv!.candidate,
    mode: "interview",
    eventId,
    type,
    description: description || EVENT_DESC[type] || type,
    severity,
    confidence: meta?.confidence,
    meta,
  });

  if (severity === "medium" || severity === "high") iv!.suspiciousCount = (iv!.suspiciousCount ?? 0) + 1;
  if (type === "tab_switch") iv!.tabSwitches = (iv!.tabSwitches ?? 0) + 1;
  if (type === "camera_lost" || type === "camera_permission_revoked") iv!.cameraStatus = "disconnected";
  if (type === "camera_restored") iv!.cameraStatus = "active";
  if (type === "mic_revoked") iv!.micStatus = "revoked";
  if (type === "mic_muted") iv!.micStatus = "muted";
  if (type === "mic_noise_detected") iv!.micStatus = "noise_warning";
  if (type === "mic_restored") iv!.micStatus = "active";

  let action: "none" | "warning" | "terminated" = severity === "high" || severity === "medium" ? "warning" : "none";
  let terminationReason: string | undefined;

  if (type === "possible_phone" || type === "phone_repeated") {
    terminationReason = PHONE_TERMINATION_REASON;
    iv!.status = "terminated";
    iv!.mobileDetected = true;
    iv!.terminationReason = terminationReason;
    iv!.endedAt = new Date();
    iv!.cameraStatus = "ended";
    action = "terminated";
  }

  await iv!.save();
  const tenant = { collegeId: String(iv!.collegeId), departmentId: iv!.departmentId ? String(iv!.departmentId) : undefined };
  emitMonitor("proctor:event", {
    id: String(ev._id),
    collegeId: tenant.collegeId,
    interview: String(iv!._id),
    student: String(iv!.candidate),
    mode: "interview",
    type: ev.type,
    severity: ev.severity,
    at: (ev as any).createdAt,
  }, tenant);
  emitInterview(String(iv!._id), "interview:event", { id: String(ev._id), type: ev.type, description: ev.description, severity: ev.severity, at: (ev as any).createdAt, action, terminationReason });
  if (action === "terminated") {
    emitInterview(String(iv!._id), "interview:terminated", { status: "terminated", terminationReason });
    emitUser(String(iv!.candidate), "proctor:warning", { action: "terminated", type: "possible_phone", terminationReason });
    emitMonitor("interview:updated", { interviewId: String(iv!._id), status: "terminated", terminationReason, mobileDetected: true }, tenant);
  }
  await audit(req, `interview.${type}`, "Interview", String(iv!._id), { eventId, terminationReason });
  ok(res, { action, terminationReason, suspiciousCount: iv!.suspiciousCount });
}));

export default r;
