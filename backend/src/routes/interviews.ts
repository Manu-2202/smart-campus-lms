import { Router } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { ApiError, ah, audit, authenticate, ok, staff, validate } from "../lib/http.js";
import { requireRole, resolveCollegeScope, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { Interview, Notification, ProctorEvent, User } from "../models.js";
import { emitInterview, emitMonitor, emitUser } from "../lib/sockets.js";

const r = Router();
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
  candidateId: z.string().min(1),
  interviewerId: z.string().optional(),
  scheduledAt: z.coerce.date(),
  endTime: z.coerce.date(),
  durationMin: z.number().int().min(5).max(240).default(30),
});

const createSchema = baseCreateSchema.refine(v => v.endTime > v.scheduledAt, { message: "endTime must be after scheduledAt" });

function canAccessInterview(user: any, iv: any) {
  if (!iv || iv.deletedAt) throw new ApiError(404, "NOT_FOUND", "Interview not found");
  if (user.role === "super_admin") return;
  const colId = String(iv.collegeId?._id ?? iv.collegeId);
  if (colId !== String(user.collegeId)) throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-college access denied");
  const candId = String(iv.candidate?._id ?? iv.candidate);
  const intId = String(iv.interviewer?._id ?? iv.interviewer);
  if (user.role === "student" && candId !== String(user.id)) throw new ApiError(403, "FORBIDDEN", "Not assigned to this interview");
  if (["hod", "faculty"].includes(user.role) && intId !== String(user.id) && iv.departmentId && String(iv.departmentId) !== String(user.departmentId)) {
    throw new ApiError(403, "DEPT_FORBIDDEN", "Cross-department access denied");
  }
}

r.get("/", ah(async (req, res) => {
  const u = req.user!;
  const q: any = { ...tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId, scopeDeptFor: ["hod", "faculty"] }), deletedAt: { $exists: false } };
  if (u.role === "student") q.candidate = u.id;
  if (req.query.status) q.status = String(req.query.status);
  const items = await Interview.find(q)
    .sort({ scheduledAt: -1 })
    .limit(100)
    .populate("candidate", "name email rollNo")
    .populate("interviewer", "name email role")
    .populate("collegeId", "name code");
  ok(res, items);
}));

r.post("/", requireRole(...staff), validate(createSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const { title, description, candidateId, scheduledAt, endTime, durationMin } = req.body;
  const interviewerId = req.body.interviewerId || req.user!.id;

  const [cand, intUser] = await Promise.all([
    User.findOne({ _id: candidateId, collegeId, role: "student", deletedAt: { $exists: false } }),
    User.findOne({ _id: interviewerId, deletedAt: { $exists: false } }),
  ]);
  if (!cand) throw new ApiError(400, "BAD_CANDIDATE", "Candidate not found in this college");
  if (!intUser || (intUser.role !== "super_admin" && String(intUser.collegeId) !== String(collegeId))) {
    throw new ApiError(400, "BAD_INTERVIEWER", "Interviewer not found in this college");
  }

  const iv = await Interview.create({
    collegeId,
    departmentId: req.body.departmentId || cand.departmentId,
    title: title.trim(),
    description,
    candidate: cand._id,
    interviewer: intUser._id,
    scheduledAt,
    endTime,
    durationMin,
    roomCode: crypto.randomUUID().slice(0, 8).toUpperCase(),
    createdBy: req.user!.id,
  });
  await Notification.create({
    collegeId,
    user: cand._id,
    title: "Virtual Interview Scheduled",
    body: `You are scheduled for "${iv.title}".`,
    type: "interview",
  }).catch(() => {});
  await audit(req, "interview.create", "Interview", String(iv._id), { candidateId, interviewerId });
  const populated = await Interview.findById(iv._id).populate("candidate", "name email rollNo").populate("interviewer", "name email role").populate("collegeId", "name code");
  ok(res, populated);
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
  const existing = await Interview.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing);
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
  const isCandidate = String((iv!.candidate as any)._id) === String(req.user!.id);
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
  const isCandidate = String((iv!.candidate as any)._id) === String(req.user!.id);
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
