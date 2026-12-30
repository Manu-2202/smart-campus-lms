import { Router } from "express";
import argon2 from "argon2";
import crypto from "node:crypto";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { ApiError, ah, audit, authenticate, cookieOpts, normalizeRole, ok, parseDevice, signSession, validate } from "../lib/http.js";
import { ROLE_PERMISSIONS } from "../lib/authz.js";
import { College, RoleDef, StudentProfile, User, WorkerSession } from "../models.js";
import { kickReplacedSessions } from "../lib/sockets.js";
import { isProd } from "../env.js";

const r = Router();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });

r.get("/csrf", (_req, res) => {
  const t = crypto.randomBytes(24).toString("hex");
  res.cookie("csrf", t, { httpOnly: false, secure: isProd, sameSite: "lax", path: "/" });
  ok(res, { csrf: t });
});

r.post("/login", authLimiter, validate(z.object({ email: z.string().email(), password: z.string().min(1) })), ah(async (req, res) => {
  const { email, password } = req.body;
  const u = await User.findOne({ email: email.toLowerCase(), deletedAt: { $exists: false } }).select("+passwordHash");
  const fail = () => new ApiError(401, "BAD_CREDENTIALS", "Invalid email or password");
  if (!u || !u.active) throw fail();
  if (u.lockUntil && u.lockUntil > new Date()) throw new ApiError(423, "LOCKED", "Account temporarily locked. Try again later.");
  if (!(await argon2.verify(u.passwordHash, password))) {
    u.failedLogins += 1;
    if (u.failedLogins >= 5) { u.lockUntil = new Date(Date.now() + 15 * 60 * 1000); u.failedLogins = 0; }
    await u.save();
    await audit(req, "auth.login_failed", "User", String(u._id), undefined, String(u._id), { collegeId: u.collegeId ? String(u.collegeId) : undefined });
    throw fail();
  }
  const role = normalizeRole(u.role);
  if (role !== "super_admin") {
    if (!u.collegeId) throw new ApiError(403, "NO_TENANT", "User is not assigned to any college");
    const col = await College.findOne({ _id: u.collegeId, active: true, deletedAt: { $exists: false } }).select("_id");
    if (!col) throw new ApiError(403, "COLLEGE_INACTIVE", "Your college is currently inactive");
  }
  const now = new Date();
  const prevSessions = await WorkerSession.find({ user: u._id, status: "active" });
  for (const prev of prevSessions) {
    const dur = Math.max(prev.durationSec ?? 0, Math.round((now.getTime() - new Date(prev.loginAt).getTime()) / 1000));
    prev.status = "ended";
    prev.logoutAt = now;
    prev.lastActiveAt = now;
    prev.durationSec = dur;
    await prev.save().catch(() => {});
  }
  const dev = parseDevice(req.get("user-agent"));
  const ws = await WorkerSession.create({
    collegeId: u.collegeId,
    departmentId: u.departmentId,
    user: u._id,
    email: u.email,
    role,
    loginAt: now,
    lastActiveAt: now,
    durationSec: 0,
    ip: req.ip,
    userAgent: dev.userAgent,
    device: dev.device,
    browser: dev.browser,
    os: dev.os,
    status: "active",
  }).catch(() => null);
  const sessionId = ws ? String(ws._id) : crypto.randomUUID();
  u.failedLogins = 0; u.lockUntil = undefined; (u as any).activeSessionId = sessionId; await u.save();
  res.cookie("sid", signSession(String(u._id), role, sessionId), cookieOpts);
  kickReplacedSessions(String(u._id), sessionId, {
    device: dev.device,
    message: "You were signed out because this account logged in on another device.",
  });
  await audit(req, "auth.login", "User", String(u._id), { role, email: u.email, device: dev.device, browser: dev.browser, os: dev.os }, String(u._id), {
    collegeId: u.collegeId ? String(u.collegeId) : undefined,
    departmentId: u.departmentId ? String(u.departmentId) : undefined,
  });
  ok(res, { id: u._id, name: u.name, email: u.email, role, collegeId: u.collegeId, departmentId: u.departmentId });
}));

r.post("/heartbeat", authenticate, ah(async (req, res) => {
  const now = new Date();
  const ws = req.user!.sessionId
    ? await WorkerSession.findOne({ _id: req.user!.sessionId, user: req.user!.id })
    : await WorkerSession.findOne({ user: req.user!.id, status: "active" }).sort({ loginAt: -1 });
  let durationSec = 0;
  if (ws) {
    durationSec = Math.max(0, Math.round((now.getTime() - new Date(ws.loginAt).getTime()) / 1000));
    ws.lastActiveAt = now;
    ws.durationSec = durationSec;
    await ws.save().catch(() => {});
  }
  ok(res, { ok: true, durationSec });
}));

r.post("/logout", authenticate, ah(async (req, res) => {
  const now = new Date();
  const ws = req.user!.sessionId
    ? await WorkerSession.findOne({ _id: req.user!.sessionId, user: req.user!.id })
    : await WorkerSession.findOne({ user: req.user!.id, status: "active" }).sort({ loginAt: -1 });
  let durationSec = 0;
  if (ws) {
    durationSec = Math.max(0, Math.round((now.getTime() - new Date(ws.loginAt).getTime()) / 1000));
    ws.status = "ended";
    ws.logoutAt = now;
    ws.lastActiveAt = now;
    ws.durationSec = durationSec;
    await ws.save().catch(() => {});
  }
  await User.updateOne(
    { _id: req.user!.id, ...(req.user!.sessionId ? { activeSessionId: req.user!.sessionId } : {}) },
    { $unset: { activeSessionId: 1 } }
  ).catch(() => {});
  res.clearCookie("sid");
  await audit(req, "auth.logout", "User", req.user!.id, { durationSec, device: ws?.device });
  ok(res, { ok: true });
}));

r.get("/me", authenticate, ah(async (req, res) => {
  const u = await User.findById(req.user!.id).populate("collegeId", "name code").populate("departmentId", "name code");
  if (!u) throw new ApiError(404, "NOT_FOUND", "User not found");
  const role = normalizeRole(u.role);
  const roleDoc = await RoleDef.findOne({ name: role }).select("permissions").catch(() => null);
  const permissions = [...new Set([...(ROLE_PERMISSIONS[role] ?? []), ...(roleDoc?.permissions ?? []), ...(u.permissions ?? [])])];
  ok(res, {
    ...u.toObject(),
    role,
    college: u.collegeId,
    department: u.departmentId,
    collegeId: (u.collegeId as any)?._id ? String((u.collegeId as any)._id) : (u.collegeId ? String(u.collegeId) : undefined),
    departmentId: (u.departmentId as any)?._id ? String((u.departmentId as any)._id) : (u.departmentId ? String(u.departmentId) : undefined),
    permissions,
  });
}));

// Permitted self-profile update (cannot escalate role, collegeId, or departmentId)
r.patch("/profile", authenticate, validate(z.object({
  name: z.string().min(2).optional(),
  phone: z.string().max(25).optional(),
  guardianPhone: z.string().max(25).optional(),
  address: z.string().max(300).optional(),
})), ah(async (req, res) => {
  const { name, phone, guardianPhone, address } = req.body;
  const u = await User.findByIdAndUpdate(req.user!.id, { ...(name ? { name } : {}), ...(phone !== undefined ? { phone } : {}) }, { new: true });
  if (req.user!.role === "student" && req.user!.collegeId && req.user!.departmentId && (guardianPhone !== undefined || address !== undefined)) {
    await StudentProfile.findOneAndUpdate(
      { userId: req.user!.id },
      { $set: { collegeId: req.user!.collegeId, departmentId: req.user!.departmentId, ...(guardianPhone !== undefined ? { guardianPhone } : {}), ...(address !== undefined ? { address } : {}) } },
      { upsert: true }
    );
  }
  await audit(req, "auth.profile_update", "User", req.user!.id);
  ok(res, u);
}));

r.patch("/theme", authenticate, validate(z.object({
  accent: z.string().min(2).max(30),
  surface: z.enum(["clean", "cool", "warm", "tinted"]).default("clean"),
  mode: z.enum(["light", "dark"]).default("light"),
  customHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
})), ah(async (req, res) => {
  const uiTheme = {
    accent: req.body.accent,
    surface: req.body.surface,
    mode: req.body.mode,
    ...(req.body.customHex ? { customHex: req.body.customHex } : {}),
  };
  await User.findByIdAndUpdate(req.user!.id, { $set: { uiTheme } });
  ok(res, { uiTheme });
}));

r.post("/change-password", authenticate, validate(z.object({ current: z.string(), next: z.string().min(10) })), ah(async (req, res) => {
  const u = await User.findById(req.user!.id).select("+passwordHash");
  if (!u || !(await argon2.verify(u.passwordHash, req.body.current))) throw new ApiError(400, "BAD_PASSWORD", "Current password is incorrect");
  u.passwordHash = await argon2.hash(req.body.next, { type: argon2.argon2id });
  await u.save();
  await audit(req, "auth.password_changed");
  ok(res, { ok: true });
}));

export default r;
