import { NextFunction, Request, Response } from "express";
import { ApiError } from "./http.js";
import { FacultyAssignment, Role, Subject } from "../models.js";
import type { AuthUser } from "../types.js";

export const PERMISSIONS = [
  "platform:settings", "college:manage", "department:manage", "user:manage",
  "academics:manage", "academics:read", "attendance:manage", "attendance:read",
  "assignment:create", "assignment:grade", "assignment:submit", "assignment:read",
  "video:manage", "video:read", "material:manage", "material:read",
  "exam:create", "exam:assign", "exam:manage", "exam:take", "exam:monitor",
  "proctor:review", "proctor:resolve_appeal",
  "result:evaluate", "result:publish", "result:read",
  "placement:manage", "placement:read",
  "analytics:platform", "analytics:college", "analytics:department", "analytics:self",
  "audit:read",
] as const;

const STUDENT_PERMS = [
  "academics:read", "attendance:read", "assignment:submit", "assignment:read",
  "video:read", "material:read", "exam:take", "result:read", "placement:read", "analytics:self",
];
const FACULTY_PERMS = [...new Set([
  "academics:read", "attendance:manage", "attendance:read",
  "assignment:create", "assignment:grade", "assignment:read",
  "video:manage", "video:read", "material:manage", "material:read",
  "exam:create", "exam:assign", "exam:manage", "exam:monitor",
  "proctor:review", "result:evaluate", "result:publish", "result:read",
  "placement:read", "analytics:department",
])];
const HOD_PERMS = [...new Set([
  ...STUDENT_PERMS,
  ...FACULTY_PERMS,
  "user:manage", "academics:manage", "audit:read",
])];
const COLLEGE_ADMIN_PERMS = PERMISSIONS.filter(p => p !== "college:manage");

export const ROLE_PERMISSIONS: Record<Role, string[]> = {
  super_admin: ["*"],
  college_admin: COLLEGE_ADMIN_PERMS,
  hod: HOD_PERMS,
  faculty: FACULTY_PERMS,
  student: STUDENT_PERMS,
};

export function hasPermission(user: AuthUser | undefined, perm: string): boolean {
  if (!user) return false;
  const effective = [...(ROLE_PERMISSIONS[user.role] ?? []), ...(user.permissions ?? [])];
  if (effective.includes("*")) return true;
  if (effective.includes(perm)) return true;
  const prefix = perm.split(":")[0] + ":*";
  return effective.includes(prefix);
}

export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) return next(new ApiError(401, "UNAUTHENTICATED", "Login required"));
  if (!roles.includes(req.user.role)) return next(new ApiError(403, "FORBIDDEN", "Insufficient role privileges"));
  next();
};

export const requirePermission = (...perms: string[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) return next(new ApiError(401, "UNAUTHENTICATED", "Login required"));
  if (!perms.some(p => hasPermission(req.user, p))) return next(new ApiError(403, "FORBIDDEN", "Missing required permission"));
  next();
};

/**
 * Derive authoritative collegeId from server session.
 * Super Admin may specify a target collegeId (or omit for cross-college queries).
 * All other roles are strictly pinned to req.user.collegeId; supplying a foreign collegeId is rejected (403).
 */
export function resolveCollegeScope(req: Request, requestedCollegeId?: unknown): string | undefined {
  const u = req.user;
  if (!u) throw new ApiError(401, "UNAUTHENTICATED", "Login required");
  const reqId = requestedCollegeId ? String(requestedCollegeId) : undefined;
  if (u.role === "super_admin") return reqId;
  if (!u.collegeId) throw new ApiError(403, "NO_TENANT", "User has no college scope");
  if (reqId && reqId !== u.collegeId) throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-college access denied");
  return u.collegeId;
}

/**
 * Derive authoritative departmentId from server session.
 * Super Admin and College Admin may specify any departmentId inside their college scope.
 * HOD, Faculty, and Student are strictly pinned to req.user.departmentId; foreign departmentId is rejected (403).
 */
export function resolveDepartmentScope(req: Request, requestedDepartmentId?: unknown): string | undefined {
  const u = req.user;
  if (!u) throw new ApiError(401, "UNAUTHENTICATED", "Login required");
  const reqId = requestedDepartmentId ? String(requestedDepartmentId) : undefined;
  if (u.role === "super_admin" || u.role === "college_admin") return reqId;
  if (!u.departmentId) throw new ApiError(403, "NO_DEPARTMENT", "User has no department scope");
  if (reqId && reqId !== u.departmentId) throw new ApiError(403, "DEPT_FORBIDDEN", "Cross-department access denied");
  return u.departmentId;
}

export function requireCollegeAccess(getTargetCollegeId: (req: Request) => Promise<string | undefined> | string | undefined) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.user) throw new ApiError(401, "UNAUTHENTICATED", "Login required");
      if (req.user.role === "super_admin") return next();
      const target = await getTargetCollegeId(req);
      if (!target || String(target) !== String(req.user.collegeId)) throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-college access denied");
      next();
    } catch (e) { next(e); }
  };
}

export function requireDepartmentAccess(getTarget: (req: Request) => Promise<{ collegeId?: any; departmentId?: any } | null>) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.user) throw new ApiError(401, "UNAUTHENTICATED", "Login required");
      const target = await getTarget(req);
      if (!target) throw new ApiError(404, "NOT_FOUND", "Resource not found");
      if (req.user.role === "super_admin") return next();
      if (String(target.collegeId) !== String(req.user.collegeId)) throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-college access denied");
      if (req.user.role !== "college_admin" && target.departmentId && String(target.departmentId) !== String(req.user.departmentId)) {
        throw new ApiError(403, "DEPT_FORBIDDEN", "Cross-department access denied");
      }
      next();
    } catch (e) { next(e); }
  };
}

export function verifyResourceOwnership(
  user: AuthUser,
  resource: { collegeId?: any; departmentId?: any; [k: string]: any } | null | undefined,
  opts?: { ownerField?: string; allowDeptStaff?: boolean; requireDeptMatch?: boolean }
) {
  if (!resource) throw new ApiError(404, "NOT_FOUND", "Resource not found");
  if (user.role === "super_admin") return;
  if (resource.collegeId && String(resource.collegeId) !== String(user.collegeId)) {
    throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-college access denied");
  }
  if (user.role === "college_admin") return;
  if ((opts?.requireDeptMatch ?? true) && resource.departmentId && String(resource.departmentId) !== String(user.departmentId)) {
    throw new ApiError(403, "DEPT_FORBIDDEN", "Cross-department access denied");
  }
  if (opts?.ownerField) {
    if (opts.allowDeptStaff && (user.role === "hod" || user.role === "faculty")) return;
    const owner = resource[opts.ownerField];
    if (!owner || String(owner) !== String(user.id)) throw new ApiError(403, "FORBIDDEN", "You do not own this resource");
  }
}

export function tenantQuery(req: Request, opts?: { collegeId?: unknown; departmentId?: unknown; scopeDeptFor?: Role[] }) {
  const q: any = {};
  const cid = resolveCollegeScope(req, opts?.collegeId);
  if (cid) q.collegeId = cid;
  const deptRoles = opts?.scopeDeptFor ?? ["hod", "faculty", "student"];
  if (req.user && deptRoles.includes(req.user.role)) {
    q.departmentId = resolveDepartmentScope(req, opts?.departmentId);
  } else if (opts?.departmentId) {
    q.departmentId = String(opts.departmentId);
  }
  return q;
}

export async function facultyAssignedSubjectIds(user: AuthUser): Promise<string[]> {
  if (user.role !== "faculty" || !user.collegeId) return [];
  const [assigns, subjs] = await Promise.all([
    FacultyAssignment.find({ collegeId: user.collegeId, facultyId: user.id }).select("subjectId"),
    Subject.find({ collegeId: user.collegeId, facultyIds: user.id }).select("_id"),
  ]);
  return [...new Set([...assigns.map(a => String(a.subjectId)), ...subjs.map(s => String(s._id))])];
}
