import express, { Router } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { ApiError, admins, ah, audit, authenticate, deptLeaders, ok, paging, staff, validate } from "../lib/http.js";
import { requirePermission, requireRole, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { Appeal, Attempt, Exam, Interview, ProctorEvent, ProctorSession, Result } from "../models.js";
import { finalizeAttempt } from "../services/exam.js";
import { emitMonitor, emitUser } from "../lib/sockets.js";
import { env } from "../env.js";

const r = Router();
r.use(authenticate);

const SEVERITY: Record<string, "info" | "low" | "medium" | "high"> = {
  tab_switch: "medium", window_blur: "low", camera_lost: "high", camera_restored: "info", camera_permission_revoked: "high",
  mic_revoked: "high", mic_muted: "medium", mic_noise_detected: "medium", mic_restored: "info",
  multiple_faces: "medium", face_missing: "low", looking_away: "medium",
  phone_warning: "medium", possible_phone: "high", phone_repeated: "high",
  navigation: "medium", clipboard_attempt: "low", fullscreen_exit: "low", consent_given: "info",
};

const PHONE_TERMINATION_REASON = "Terminated – Mobile Phone Detected";

const EVENT_DESC: Record<string, string> = {
  tab_switch: "Browser tab switched or window focus lost",
  window_blur: "Window lost focus",
  camera_lost: "Camera disconnected or turned off",
  camera_restored: "Camera restored",
  camera_permission_revoked: "Camera permission revoked",
  mic_revoked: "Microphone permission revoked or disconnected",
  mic_muted: "Microphone muted or disabled during session",
  mic_noise_detected: "Loud speech or background noise detected via microphone",
  mic_restored: "Microphone restored and active",
  multiple_faces: "Multiple faces detected in camera view",
  face_missing: "Candidate face not visible in camera",
  looking_away: "Candidate repeatedly looking away from screen",
  phone_warning: "Possible mobile-like object detected — warning issued",
  possible_phone: "Mobile phone confirmed in camera view — immediate termination",
  phone_repeated: "Mobile phone detected repeatedly",
  navigation: "Unauthorized navigation attempt",
  clipboard_attempt: "Copy, cut, or paste attempt blocked",
  fullscreen_exit: "Exited full-screen mode",
  consent_given: "Candidate verified camera/mic and confirmed guidelines",
};

async function myLiveAttempt(req: any) {
  const a = await Attempt.findById(req.params.attemptId);
  if (!a) throw new ApiError(404, "NOT_FOUND", "Attempt not found");
  if (req.user!.role === "student") {
    if (String(a.student) !== String(req.user!.id)) throw new ApiError(403, "FORBIDDEN", "You do not own this attempt");
  } else {
    verifyResourceOwnership(req.user!, a, { ownerField: "student", requireDeptMatch: false });
  }
  if (a.status !== "in_progress") throw new ApiError(409, "FINAL", "Attempt is not active");
  return a;
}

function broadcast(ev: any) {
  emitMonitor("proctor:event", {
    id: String(ev._id), collegeId: String(ev.collegeId), departmentId: ev.departmentId ? String(ev.departmentId) : undefined,
    attempt: String(ev.attempt), exam: String(ev.exam), student: String(ev.student), type: ev.type, severity: ev.severity, at: ev.createdAt,
  }, { collegeId: String(ev.collegeId), departmentId: ev.departmentId ? String(ev.departmentId) : undefined });
}

r.post("/attempts/:attemptId/events", requirePermission("exam:take"), validate(z.object({ eventId: z.string().min(8).max(64), type: z.enum(Object.keys(SEVERITY) as [string, ...string[]]), description: z.string().optional(), meta: z.any().optional() })), ah(async (req, res) => {
  const a = await myLiveAttempt(req);
  const { eventId, type, description, meta } = req.body;
  const exMeta = await Exam.findById(a.exam).select("mode policy");
  let ev;
  try {
    ev = await ProctorEvent.create({
      collegeId: a.collegeId, departmentId: a.departmentId, attempt: a._id, exam: a.exam, student: a.student,
      mode: (exMeta as any)?.mode ?? "examination",
      eventId, type, description: description || EVENT_DESC[type] || type, severity: SEVERITY[type], confidence: meta?.confidence, meta,
    });
  } catch (e: any) { if (e?.code === 11000) return ok(res, { duplicate: true, tabSwitches: a.tabSwitches }); throw e; }

  broadcast(ev);
  if (SEVERITY[type] === "high" || SEVERITY[type] === "medium") {
    await ProctorSession.updateOne({ attempt: a._id }, { $inc: { flaggedCount: 1 } }).catch(() => {});
  }
  if (type === "camera_lost" || type === "camera_permission_revoked") {
    await Attempt.updateOne({ _id: a._id }, { cameraStatus: "disconnected" }).catch(() => {});
    await ProctorSession.updateOne({ attempt: a._id }, { cameraActive: false, cameraStatus: "disconnected" }).catch(() => {});
  } else if (type === "camera_restored") {
    await Attempt.updateOne({ _id: a._id }, { cameraStatus: "active" }).catch(() => {});
    await ProctorSession.updateOne({ attempt: a._id }, { cameraActive: true, cameraStatus: "active" }).catch(() => {});
  } else if (type === "mic_revoked") {
    await ProctorSession.updateOne({ attempt: a._id }, { micActive: false, micStatus: "revoked" }).catch(() => {});
  } else if (type === "mic_muted") {
    await ProctorSession.updateOne({ attempt: a._id }, { micActive: false, micStatus: "muted" }).catch(() => {});
  } else if (type === "mic_noise_detected") {
    await ProctorSession.updateOne({ attempt: a._id }, { micActive: true, micStatus: "noise_warning" }).catch(() => {});
  } else if (type === "mic_restored") {
    await ProctorSession.updateOne({ attempt: a._id }, { micActive: true, micStatus: "active" }).catch(() => {});
  }

  let action: "none" | "warning" | "final_warning" | "terminated" = "none", count = a.tabSwitches;
  let phoneWarnings = 0, terminationReason: string | undefined;
  if (type === "tab_switch") {
    const up = await Attempt.findByIdAndUpdate(a._id, { $inc: { tabSwitches: 1 } }, { new: true }); count = up!.tabSwitches;
    const p = exMeta!.policy!;
    if (count >= p.tabSwitchTerminateAt) {
      if (p.terminateOnLimit) {
        terminationReason = "Terminated – Repeated Tab Switching";
        await finalizeAttempt(String(a._id), "terminated", terminationReason);
        action = "terminated";
      } else action = "final_warning";
    } else action = count >= p.tabSwitchFinalWarningAt ? "final_warning" : "warning";
    emitUser(String(a.student), "proctor:warning", { action, count, terminationReason });
  } else if (type === "possible_phone" || type === "phone_repeated") {
    phoneWarnings = 1;
    terminationReason = PHONE_TERMINATION_REASON;
    await finalizeAttempt(String(a._id), "terminated", terminationReason, { mobileDetected: true });
    action = "terminated";
    emitUser(String(a.student), "proctor:warning", { action, count: 1, type: "possible_phone", terminationReason });
  }
  await audit(req, `proctor.${type}`, "Attempt", String(a._id), { eventId, count, phoneWarnings, terminationReason });
  ok(res, { action, tabSwitches: count, phoneWarnings, terminationReason });
}));

r.post("/attempts/:attemptId/frame", express.json({ limit: "1mb" }), requirePermission("exam:take"), validate(z.object({ image: z.string().min(100) })), ah(async (req, res) => {
  const a = await myLiveAttempt(req);
  let det: any;
  try {
    const rr = await fetch(`${env.AI_SERVICE_URL}/analyze`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.AI_SERVICE_TOKEN}` }, body: JSON.stringify({ image: req.body.image }), signal: AbortSignal.timeout(8000) });
    if (!rr.ok) throw new Error(String(rr.status)); det = await rr.json();
  } catch { return ok(res, { analyzed: false }); }
  const raised: string[] = [];
  const mk = async (type: string, confidence: number, meta: any) => {
    const ev = await ProctorEvent.create({
      collegeId: a.collegeId, departmentId: a.departmentId, attempt: a._id, exam: a.exam, student: a.student,
      mode: "examination",
      eventId: crypto.randomUUID(), type, description: EVENT_DESC[type] || type, severity: SEVERITY[type], confidence, meta,
    });
    broadcast(ev);
    if (SEVERITY[type] === "high" || SEVERITY[type] === "medium") {
      await ProctorSession.updateOne({ attempt: a._id }, { $inc: { flaggedCount: 1 } }).catch(() => {});
    }
    raised.push(type); return ev;
  };
  if (det.faces === 0) await mk("face_missing", 0.6, { faces: 0 });
  if (det.faces > 1) await mk("multiple_faces", det.face_confidence ?? 0.7, { faces: det.faces });
  if (det.faces === 1 && det.centered === false) await mk("looking_away", 0.65, { centered: false });
  let action: "none" | "terminated" = "none";
  let phoneWarnings = 0, terminationReason: string | undefined;
  if (det.phone?.detected) {
    await mk("possible_phone", det.phone.confidence, {});
    phoneWarnings = 1;
    terminationReason = PHONE_TERMINATION_REASON;
    await finalizeAttempt(String(a._id), "terminated", terminationReason, { mobileDetected: true });
    action = "terminated";
    emitUser(String(a.student), "proctor:warning", { action, count: 1, type: "possible_phone", terminationReason });
  }
  ok(res, { analyzed: true, raised, action, phoneWarnings, terminationReason });
}));

r.get("/sessions", requireRole(...staff), ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  const modeFilter = req.query.mode ? String(req.query.mode) : "";
  const statusFilter = req.query.filter ? String(req.query.filter) : "all";

  const rows: any[] = [];
  if (!modeFilter || modeFilter === "examination") {
    const attempts = await Attempt.find(q)
      .sort({ createdAt: -1 })
      .limit(100)
      .populate("student", "name rollNo email")
      .populate("exam", "title mode durationMin");
    const attIds = attempts.map(a => a._id);
    const [sessions, results, evCounts] = await Promise.all([
      ProctorSession.find({ attempt: { $in: attIds } }),
      Result.find({ attempt: { $in: attIds } }),
      ProctorEvent.aggregate([
        { $match: { attempt: { $in: attIds }, severity: { $in: ["medium", "high"] } } },
        { $group: { _id: "$attempt", n: { $sum: 1 } } },
      ]),
    ]);
    const psMap = new Map(sessions.map(s => [String(s.attempt), s]));
    const resMap = new Map(results.map(r => [String(r.attempt), r]));
    const evMap = new Map(evCounts.map((c: any) => [String(c._id), c.n]));

    for (const a of attempts as any[]) {
      const ps = psMap.get(String(a._id));
      const resDoc = resMap.get(String(a._id));
      const normStatus = a.status === "in_progress" ? "active" : a.status === "terminated" ? "terminated" : "completed";
      const susp = Math.max(ps?.flaggedCount ?? 0, evMap.get(String(a._id)) ?? 0);
      rows.push({
        _id: String(a._id),
        kind: "exam",
        mode: a.exam?.mode ?? ps?.mode ?? "examination",
        title: a.exam?.title ?? "Examination",
        candidateId: a.student?._id ? String(a.student._id) : "",
        candidateName: a.student?.name ?? "Unknown",
        rollNo: a.student?.rollNo ?? "",
        email: a.student?.email ?? "",
        status: normStatus,
        rawStatus: a.status,
        cameraStatus: ps?.cameraStatus ?? a.cameraStatus ?? (ps?.cameraActive ? "active" : "not_required"),
        micStatus: (ps as any)?.micStatus ?? (ps?.micActive === false ? "revoked" : ps?.micActive ? "active" : "pending"),
        startedAt: a.startedAt,
        endedAt: a.submittedAt ?? a.deadlineAt,
        suspiciousCount: susp,
        mobileDetected: !!(a.mobileDetected || ps?.mobileDetected),
        terminationReason: a.terminationReason ?? ps?.terminationReason ?? "",
        performance: resDoc ? { score: resDoc.score, maxScore: resDoc.maxScore, percent: resDoc.percent, grade: resDoc.grade, passed: resDoc.passed } : null,
      });
    }
  }

  if (!modeFilter || modeFilter === "interview") {
    const ivs = await Interview.find({ ...q, deletedAt: { $exists: false } })
      .sort({ scheduledAt: -1 })
      .limit(100)
      .populate("candidate", "name rollNo email")
      .populate("interviewer", "name email");
    for (const iv of ivs as any[]) {
      const normStatus = iv.status === "in_progress" ? "active" : iv.status;
      rows.push({
        _id: String(iv._id),
        kind: "interview",
        mode: "interview",
        title: iv.title,
        candidateId: iv.candidate?._id ? String(iv.candidate._id) : "",
        candidateName: iv.candidateName || iv.candidate?.name || "Unknown",
        rollNo: iv.candidate?.rollNo ?? "",
        email: iv.candidateEmail || iv.candidate?.email || "",
        interviewerName: iv.interviewer?.name ?? "",
        status: normStatus,
        rawStatus: iv.status,
        cameraStatus: iv.cameraStatus ?? "pending",
        startedAt: iv.startedAt ?? iv.scheduledAt,
        endedAt: iv.endedAt ?? iv.endTime,
        suspiciousCount: iv.suspiciousCount ?? 0,
        mobileDetected: !!iv.mobileDetected,
        terminationReason: iv.terminationReason ?? "",
        performance: { rating: iv.rating, recommendation: iv.recommendation, feedback: iv.feedback, identityVerified: iv.identityVerified },
      });
    }
  }

  rows.sort((x, y) => new Date(y.startedAt ?? 0).getTime() - new Date(x.startedAt ?? 0).getTime());
  const filtered = rows.filter(row => {
    if (statusFilter === "active") return row.status === "active";
    if (statusFilter === "completed") return row.status === "completed";
    if (statusFilter === "terminated") return row.status === "terminated";
    if (statusFilter === "suspicious") return row.suspiciousCount > 0 || row.mobileDetected;
    return true;
  });
  ok(res, filtered);
}));

r.get("/events", requireRole(...staff), ah(async (req, res) => {
  const { page, pageSize, skip } = paging(req.query);
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  for (const k of ["exam", "attempt", "interview", "student", "type", "severity", "mode"]) if (req.query[k]) q[k] = String(req.query[k]);
  if (req.query.review) q["review.status"] = String(req.query.review);
  const [items, total] = await Promise.all([
    ProctorEvent.find(q).sort({ createdAt: -1 }).skip(skip).limit(pageSize).populate("student", "name rollNo email").populate("exam", "title mode").populate("interview", "title"),
    ProctorEvent.countDocuments(q),
  ]);
  ok(res, items, { page, pageSize, total });
}));

r.patch("/events/:id/review", requireRole(...staff), validate(z.object({ status: z.enum(["confirmed", "false_positive", "dismissed"]), note: z.string().optional() })), ah(async (req, res) => {
  const existing = await ProctorEvent.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const ev = await ProctorEvent.findByIdAndUpdate(req.params.id, { review: { status: req.body.status, note: req.body.note, by: req.user!.id, at: new Date() } }, { new: true });
  await audit(req, "proctor.review", "ProctorEvent", req.params.id, req.body);
  ok(res, ev);
}));

r.post("/events/manual", requireRole(...deptLeaders), validate(z.object({ exam: z.string(), student: z.string(), type: z.enum(Object.keys(SEVERITY) as [string, ...string[]]), note: z.string().optional() })), ah(async (req, res) => {
  const ex = await Exam.findById(req.body.exam);
  verifyResourceOwnership(req.user!, ex);
  const a = await Attempt.findOne({ exam: ex!._id, student: req.body.student, collegeId: ex!.collegeId }).sort({ attemptNo: -1 });
  const ev = await ProctorEvent.create({
    collegeId: ex!.collegeId, departmentId: ex!.departmentId, attempt: a?._id, exam: ex!._id, student: req.body.student,
    eventId: crypto.randomUUID(), type: req.body.type, severity: SEVERITY[req.body.type], meta: { note: req.body.note },
    review: { status: "confirmed", note: req.body.note, by: req.user!.id, at: new Date() },
  });
  await audit(req, "proctor.manual", "ProctorEvent", String(ev._id));
  ok(res, await ProctorEvent.findById(ev._id).populate("student", "name rollNo"));
}));

r.delete("/events/:id", requireRole(...admins), ah(async (req, res) => {
  const existing = await ProctorEvent.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await ProctorEvent.findByIdAndDelete(req.params.id);
  await audit(req, "proctor.event.delete", "ProctorEvent", req.params.id);
  ok(res, { ok: true });
}));

r.get("/appeals", requireRole(...staff), ah(async (req, res) => {
  const q = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  ok(res, await Appeal.find(q).sort({ createdAt: -1 }).limit(100).populate("student", "name rollNo"));
}));

r.patch("/appeals/:id", requireRole(...admins), validate(z.object({ status: z.enum(["upheld", "rejected"]), response: z.string() })), ah(async (req, res) => {
  const existing = await Appeal.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const ap = await Appeal.findByIdAndUpdate(req.params.id, req.body, { new: true });
  await audit(req, "appeal.resolve", "Appeal", req.params.id, req.body);
  ok(res, ap);
}));

r.delete("/appeals/:id", requireRole(...admins), ah(async (req, res) => {
  const existing = await Appeal.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await Appeal.findByIdAndDelete(req.params.id);
  await audit(req, "appeal.delete", "Appeal", req.params.id);
  ok(res, { ok: true });
}));

export default r;
