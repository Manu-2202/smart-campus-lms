import { NextFunction, Request, Response } from "express";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { ZodSchema } from "zod";
import { env, isProd } from "../env.js";
import { Audit, College, Role, RoleDef, Roles, User } from "../models.js";
import type { AuthUser } from "../types.js";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

export const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res, next).catch(next); };

export const validate = (schema: ZodSchema, where: "body" | "query" = "body") => (req: Request, _res: Response, next: NextFunction) => {
  const r = schema.safeParse(req[where]);
  if (!r.success) return next(new ApiError(400, "VALIDATION", "Invalid input", r.error.flatten()));
  (req as any)[where] = r.data; next();
};

export const errorHandler = (err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ApiError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  if (err?.name === "CastError") return res.status(400).json({ error: { code: "BAD_ID", message: "Invalid identifier" } });
  if (err?.code === 11000) return res.status(409).json({ error: { code: "DUPLICATE", message: "Duplicate record" } });
  console.error(err);
  res.status(500).json({ error: { code: "INTERNAL", message: "Internal server error" } });
};

export const ok = (res: Response, data: unknown, meta?: unknown) => res.json({ data, meta });

export function paging(q: any) {
  const page = Math.max(1, Number(q.page) || 1), pageSize = Math.min(500, Math.max(1, Number(q.pageSize) || 20));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function parseDevice(ua?: string) {
  const raw = String(ua || "");
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(raw);
  const os = /Windows/i.test(raw) ? "Windows"
    : /Mac OS X|Macintosh/i.test(raw) ? "macOS"
    : /Android/i.test(raw) ? "Android"
    : /iPhone|iPad|iPod/i.test(raw) ? "iOS"
    : /Linux/i.test(raw) ? "Linux"
    : "Unknown OS";
  const browser = /Edg\//i.test(raw) ? "Edge"
    : /OPR\//i.test(raw) ? "Opera"
    : /Chrome\//i.test(raw) ? "Chrome"
    : /Firefox\//i.test(raw) ? "Firefox"
    : /Safari\//i.test(raw) ? "Safari"
    : /curl|node|undici|PowerShell/i.test(raw) ? "API Client"
    : "Browser";
  const kind = isMobile ? "Mobile" : "Desktop";
  return {
    device: raw ? `${kind} · ${os} · ${browser}` : "Unknown Device",
    browser,
    os,
    userAgent: raw.slice(0, 300),
  };
}

export async function audit(req: Request | null, action: string, entity?: string, entityId?: string, meta?: unknown, actor?: string, tenant?: { collegeId?: string; departmentId?: string }) {
  try {
    const dev = parseDevice(req?.get("user-agent"));
    await Audit.create({
      collegeId: tenant?.collegeId ?? req?.user?.collegeId,
      departmentId: tenant?.departmentId ?? req?.user?.departmentId,
      actor: actor ?? req?.user?.id,
      action, entity, entityId, ip: req?.ip, userAgent: dev.userAgent, device: dev.device, meta,
    });
  } catch (e) { console.error("audit failed", e); }
}

export const cookieOpts = { httpOnly: true, secure: isProd, sameSite: "lax" as const, maxAge: 8 * 3600 * 1000, path: "/" };
export const signSession = (id: string, role: Role, sessionId?: string) => jwt.sign({ sub: id, role, ...(sessionId ? { sid: sessionId } : {}) }, env.JWT_SECRET, { expiresIn: "8h" });

export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const c = req.cookies?.csrf, h = req.get("x-csrf-token");
  if (!c || !h || c.length !== h.length || !crypto.timingSafeEqual(Buffer.from(c), Buffer.from(h))) return next(new ApiError(403, "CSRF", "Invalid CSRF token"));
  next();
}

export const normalizeRole = (r: string): Role => (r === "admin" ? "college_admin" : Roles.includes(r as Role) ? (r as Role) : "student");

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const tok = req.cookies?.sid;
    if (!tok) throw new ApiError(401, "UNAUTHENTICATED", "Login required");
    const p = jwt.verify(tok, env.JWT_SECRET) as { sub: string; sid?: string };
    const u = await User.findById(p.sub).select("active role deletedAt collegeId departmentId permissions activeSessionId");
    if (!u || !u.active || u.deletedAt) throw new ApiError(401, "UNAUTHENTICATED", "Session invalid");
    if (!u.activeSessionId || !p.sid || String(p.sid) !== String(u.activeSessionId)) {
      throw new ApiError(401, "SESSION_REPLACED", "Logged in from another device. Please sign in again.");
    }
    const role = normalizeRole(u.role);
    if (role !== "super_admin") {
      if (!u.collegeId) throw new ApiError(403, "NO_TENANT", "User is not assigned to a college");
      const col = await College.findOne({ _id: u.collegeId, active: true, deletedAt: { $exists: false } }).select("_id");
      if (!col) throw new ApiError(403, "COLLEGE_INACTIVE", "College is inactive or unavailable");
    }
    const roleDoc = await RoleDef.findOne({ name: role }).select("permissions").catch(() => null);
    const perms = [...new Set([...(roleDoc?.permissions ?? []), ...(u.permissions ?? [])])];
    const authUser: AuthUser = {
      id: String(u._id),
      role,
      collegeId: u.collegeId ? String(u.collegeId) : undefined,
      departmentId: u.departmentId ? String(u.departmentId) : undefined,
      sessionId: p.sid,
      permissions: perms,
    };
    req.user = authUser;
    next();
  } catch (e) { next(e instanceof ApiError ? e : new ApiError(401, "UNAUTHENTICATED", "Session invalid")); }
}

export const staff: Role[] = ["super_admin", "college_admin", "hod", "faculty"];
export const admins: Role[] = ["super_admin", "college_admin"];
export const deptLeaders: Role[] = ["super_admin", "college_admin", "hod"];
