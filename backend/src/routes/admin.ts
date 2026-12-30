import { Router } from "express";
import argon2 from "argon2";
import { z } from "zod";
import mongoose from "mongoose";
import { ApiError, ah, audit, authenticate, deptLeaders, normalizeRole, ok, paging, staff, validate } from "../lib/http.js";
import {
  PERMISSIONS, ROLE_PERMISSIONS, facultyAssignedSubjectIds, requireRole,
  resolveCollegeScope, resolveDepartmentScope, tenantQuery, verifyResourceOwnership,
} from "../lib/authz.js";
import {
  Announcement, Assignment, Attendance, Attempt, Audit, College, Course, Department,
  EmailLog, Enrollment, Exam, FacultyAssignment, Notification, PlacementProfile,
  PlatformSetting, Result, RoleDef, Roles, Subject, Submission, Timetable, User, Video, WorkerSession, oid, withTx,
} from "../models.js";

const r = Router();
r.use(authenticate);

// ---- role-specific dashboard (strictly scoped by tenant & role) ----
r.get("/dashboard", ah(async (req, res) => {
  const u = req.user!;
  const now = new Date();

  if (u.role === "super_admin") {
    const cid = resolveCollegeScope(req, req.query.collegeId);
    const colFilter = cid ? { collegeId: cid } : {};
    const [colleges, activeColleges, selectedCollege, departments, students, faculty, hods, collegeAdmins, videos, upcoming, activeSessions, publishedResults, placements, announcements, mailStats, perCollege] = await Promise.all([
      College.countDocuments({ deletedAt: { $exists: false } }),
      College.countDocuments({ active: true, deletedAt: { $exists: false } }),
      cid ? College.findById(cid).select("name code active") : Promise.resolve(null),
      Department.countDocuments({ ...colFilter, deletedAt: { $exists: false } }),
      User.countDocuments({ ...colFilter, role: "student", deletedAt: { $exists: false } }),
      User.countDocuments({ ...colFilter, role: "faculty", deletedAt: { $exists: false } }),
      User.countDocuments({ ...colFilter, role: "hod", deletedAt: { $exists: false } }),
      User.countDocuments({ ...colFilter, role: "college_admin", deletedAt: { $exists: false } }),
      Video.countDocuments(colFilter),
      Exam.countDocuments({ ...colFilter, startTime: { $gte: now }, published: true, deletedAt: { $exists: false } }),
      Attempt.countDocuments({ ...colFilter, status: "in_progress" }),
      Result.countDocuments({ ...colFilter, published: true }),
      PlacementProfile.countDocuments(colFilter),
      Announcement.countDocuments(colFilter),
      EmailLog.aggregate([...(cid ? [{ $match: { collegeId: oid(cid) } }] : []), { $group: { _id: "$status", n: { $sum: 1 } } }]),
      College.aggregate([
        { $match: { ...(cid ? { _id: oid(cid) } : {}), deletedAt: { $exists: false } } },
        { $lookup: { from: "users", localField: "_id", foreignField: "collegeId", as: "u" } },
        { $lookup: { from: "departments", localField: "_id", foreignField: "collegeId", as: "d" } },
        { $lookup: { from: "exams", localField: "_id", foreignField: "collegeId", as: "ex" } },
        { $lookup: { from: "interviews", localField: "_id", foreignField: "collegeId", as: "iv" } },
        { $lookup: { from: "onlineclasses", localField: "_id", foreignField: "collegeId", as: "oc" } },
        { $project: {
          name: 1, code: 1, active: 1,
          departments: { $size: { $filter: { input: "$d", as: "x", cond: { $not: ["$$x.deletedAt"] } } } },
          students: { $size: { $filter: { input: "$u", as: "x", cond: { $and: [{ $eq: ["$$x.role", "student"] }, { $not: ["$$x.deletedAt"] }] } } } },
          faculty: { $size: { $filter: { input: "$u", as: "x", cond: { $and: [{ $in: ["$$x.role", ["faculty", "hod"]] }, { $not: ["$$x.deletedAt"] }] } } } },
          exams: { $size: { $filter: { input: "$ex", as: "x", cond: { $not: ["$$x.deletedAt"] } } } },
          interviews: { $size: { $filter: { input: "$iv", as: "x", cond: { $not: ["$$x.deletedAt"] } } } },
          onlineClasses: { $size: "$oc" },
        } },
        { $sort: { students: -1, name: 1 } },
      ]),
    ]);
    return ok(res, {
      role: "super_admin", college: selectedCollege, colleges, activeColleges, departments, students, faculty, hods, collegeAdmins,
      videos, upcomingExams: upcoming, activeSessions, publishedResults, placements, announcements, mailStats, perCollege,
      health: { db: mongoose.connection.readyState === 1 ? "up" : "down", uptimeSec: Math.round(process.uptime()) },
    });
  }

  if (u.role === "college_admin") {
    const f = { collegeId: u.collegeId };
    const [college, departments, hods, faculty, students, courses, subjects, videos, upcoming, activeSessions, publishedResults, placements, mailStats] = await Promise.all([
      College.findById(u.collegeId).select("name code active"),
      Department.countDocuments({ ...f, deletedAt: { $exists: false } }),
      User.countDocuments({ ...f, role: "hod", deletedAt: { $exists: false } }),
      User.countDocuments({ ...f, role: "faculty", deletedAt: { $exists: false } }),
      User.countDocuments({ ...f, role: "student", deletedAt: { $exists: false } }),
      Course.countDocuments(f),
      Subject.countDocuments(f),
      Video.countDocuments(f),
      Exam.countDocuments({ ...f, startTime: { $gte: now }, published: true, deletedAt: { $exists: false } }),
      Attempt.countDocuments({ ...f, status: "in_progress" }),
      Result.countDocuments({ ...f, published: true }),
      PlacementProfile.countDocuments(f),
      EmailLog.aggregate([{ $match: { collegeId: oid(u.collegeId!) } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    ]);
    return ok(res, {
      role: "college_admin", college, departments, hods, faculty, students, courses, subjects, videos,
      upcomingExams: upcoming, activeSessions, publishedResults, placements, mailStats,
      health: { db: mongoose.connection.readyState === 1 ? "up" : "down", uptimeSec: Math.round(process.uptime()) },
    });
  }

  if (u.role === "hod") {
    const f = { collegeId: u.collegeId, departmentId: u.departmentId };
    const [dept, faculty, students, courses, subjects, videos, upcoming, activeSessions, publishedResults, attendanceSessions, assignments] = await Promise.all([
      Department.findById(u.departmentId).select("name code"),
      User.countDocuments({ ...f, role: "faculty", deletedAt: { $exists: false } }),
      User.countDocuments({ ...f, role: "student", deletedAt: { $exists: false } }),
      Course.countDocuments(f),
      Subject.countDocuments(f),
      Video.countDocuments(f),
      Exam.countDocuments({ ...f, startTime: { $gte: now }, published: true, deletedAt: { $exists: false } }),
      Attempt.countDocuments({ ...f, status: "in_progress" }),
      Result.countDocuments({ ...f, published: true }),
      Attendance.countDocuments(f),
      Assignment.countDocuments(f),
    ]);
    return ok(res, { role: "hod", department: dept, faculty, students, courses, subjects, videos, upcomingExams: upcoming, activeSessions, publishedResults, attendanceSessions, assignments });
  }

  if (u.role === "faculty") {
    const subIds = await facultyAssignedSubjectIds(u);
    const f = { collegeId: u.collegeId, departmentId: u.departmentId };
    const [dept, subjects, assignments, pendingGrading, videos, upcomingExams, timetable] = await Promise.all([
      Department.findById(u.departmentId).select("name code"),
      Subject.find({ _id: { $in: subIds } }).select("name code semester year"),
      Assignment.countDocuments({ ...f, facultyId: u.id }),
      Submission.countDocuments({ ...f, status: { $ne: "graded" } }),
      Video.countDocuments({ ...f, ...(subIds.length ? { $or: [{ subjectId: { $in: subIds } }, { facultyId: u.id }] } : { facultyId: u.id }) }),
      Exam.countDocuments({ ...f, startTime: { $gte: now }, published: true, deletedAt: { $exists: false } }),
      Timetable.find({ ...f, facultyId: u.id }).populate("subjectId", "name code").limit(10),
    ]);
    return ok(res, { role: "faculty", department: dept, subjects, assignments, pendingGrading, videos, upcomingExams, timetable });
  }

  // student
  const profile = await User.findById(u.id).populate("collegeId", "name code");
  const [enrollments, upcoming, results, assignments, attendanceDocs, ann, notes, testsAttended] = await Promise.all([
    Enrollment.find({ collegeId: u.collegeId, studentId: u.id, status: "active" }).populate("courseId", "name code").populate("subjectId", "name code"),
    Exam.find({
      published: true, deletedAt: { $exists: false }, endTime: { $gte: now },
      $or: [{ eligibleStudents: u.id }, ...(u.collegeId ? [{ collegeId: u.collegeId, $or: [{ eligibleStudents: { $size: 0 } }, { eligibleStudents: { $exists: false } }] }] : [])],
    }).sort({ startTime: 1 }).limit(5).select("title startTime endTime durationMin"),
    Result.find({ student: u.id, published: true }).sort({ createdAt: -1 }).limit(5).populate("exam", "title"),
    Assignment.find({ collegeId: u.collegeId, published: true, dueDate: { $gte: now } }).sort({ dueDate: 1 }).limit(5).select("title dueDate maxMarks"),
    Attendance.find({ collegeId: u.collegeId, "records.studentId": u.id }).select("records"),
    Announcement.find({ collegeId: u.collegeId }).sort({ createdAt: -1 }).limit(5).select("company role deadline"),
    Notification.find({ user: u.id }).sort({ createdAt: -1 }).limit(5),
    Attempt.countDocuments({ student: u.id, status: { $in: ["submitted", "auto_submitted", "graded", "terminated"] } }),
  ]);
  let attTotal = 0, attPresent = 0;
  for (const doc of attendanceDocs) {
    const rec = doc.records.find(x => String(x.studentId) === u.id);
    if (rec) { attTotal++; if (rec.status === "present" || rec.status === "late") attPresent++; }
  }
  return ok(res, {
    role: "student", profile, enrollments, upcoming, results, assignments, testsAttended,
    attendancePct: attTotal ? Math.round((attPresent / attTotal) * 100) : 100,
    attendanceTotal: attTotal, announcements: ann, notifications: notes,
  });
}));

// ---- users (strict hierarchy & tenant scoping) ----
const userSchema = z.object({
  collegeId: z.string().optional(),
  departmentId: z.string().optional(),
  departmentCode: z.string().optional(),
  name: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(10),
  role: z.enum(Roles),
  rollNo: z.string().optional(),
  employeeId: z.string().optional(),
  year: z.number().optional(),
  semester: z.number().optional(),
  batch: z.string().optional(),
  phone: z.string().optional(),
  permissions: z.array(z.string()).optional(),
});

r.get("/users", requireRole(...staff), ah(async (req, res) => {
  const { page, pageSize, skip } = paging(req.query);
  const q: any = { deletedAt: { $exists: false } };
  const cid = resolveCollegeScope(req, req.query.collegeId);
  if (cid) q.collegeId = cid;
  if (req.user!.role === "hod" || req.user!.role === "faculty") {
    const did = resolveDepartmentScope(req, req.query.departmentId);
    if (did) q.departmentId = did;
  } else if (req.query.departmentId) {
    q.departmentId = String(req.query.departmentId);
  }
  if (req.query.role) q.role = String(req.query.role);
  if (req.user!.role === "faculty") q.role = "student";
  if (req.user!.role === "hod" && q.role && !["faculty", "student"].includes(q.role)) q.role = { $in: ["faculty", "student"] };
  if (req.user!.role === "hod" && !q.role) q.role = { $in: ["faculty", "student"] };
  if (req.query.year) q.year = Number(req.query.year);
  if (req.query.search) {
    const s = String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(s, "i");
    const matchedCols = await College.find({ $or: [{ name: rx }, { code: rx }], deletedAt: { $exists: false } }).select("_id");
    q.$or = [
      { name: rx },
      { email: rx },
      { rollNo: rx },
      ...(matchedCols.length ? [{ collegeId: { $in: matchedCols.map(c => c._id) } }] : []),
    ];
  }
  const [items, total] = await Promise.all([
    User.find(q).sort({ createdAt: -1 }).skip(skip).limit(pageSize).populate("collegeId", "name code").populate("departmentId", "name code"),
    User.countDocuments(q),
  ]);
  ok(res, items, { page, pageSize, total });
}));

r.post("/users", requireRole(...deptLeaders), validate(userSchema), ah(async (req, res) => {
  const b = req.body;
  const actor = req.user!;
  if (b.role === "super_admin" && actor.role !== "super_admin") throw new ApiError(403, "FORBIDDEN", "Only Super Admin can create Super Admins");
  if (b.role === "college_admin" && actor.role !== "super_admin") throw new ApiError(403, "FORBIDDEN", "Only Super Admin can create Tutor Logins");
  if (actor.role === "hod" && !["faculty", "student"].includes(b.role)) throw new ApiError(403, "FORBIDDEN", "HOD can only manage faculty and students");

  const collegeId = b.role === "super_admin" ? undefined : resolveCollegeScope(req, b.collegeId);
  if (b.role !== "super_admin" && !collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "Select a college for this user");

  let departmentId = b.departmentId ? resolveDepartmentScope(req, b.departmentId) : undefined;
  if (!departmentId && b.departmentCode) {
    const byCode = await Department.findOne({ collegeId, code: b.departmentCode.toUpperCase(), deletedAt: { $exists: false } });
    if (!byCode) throw new ApiError(400, "BAD_DEPT", `Department code '${b.departmentCode}' not found in this college`);
    departmentId = resolveDepartmentScope(req, String(byCode._id));
  }
  if (actor.role === "hod") departmentId = actor.departmentId;

  if (departmentId) {
    const dept = await Department.findOne({ _id: departmentId, collegeId, deletedAt: { $exists: false } });
    if (!dept) throw new ApiError(400, "BAD_DEPT", "Department does not belong to the target college");
  }

  const u = await withTx(async (session) => {
    const [created] = await User.create([{
      ...b,
      collegeId,
      departmentId,
      email: b.email.toLowerCase(),
      passwordHash: await argon2.hash(b.password, { type: argon2.argon2id }),
      password: undefined,
    }], session ? { session } : undefined);
    if (b.role === "hod" && departmentId) {
      await Department.findByIdAndUpdate(departmentId, { hodId: created._id }, session ? { session } : undefined);
    }
    return created;
  });
  await audit(req, "user.create", "User", String(u._id), { role: b.role, collegeId, departmentId });
  ok(res, { id: u._id, collegeId: u.collegeId, departmentId: u.departmentId, role: u.role });
}));

const bulkUsersSchema = z.object({
  collegeId: z.string().optional(),
  users: z.array(userSchema.extend({
    role: z.enum(Roles).default("student"),
    password: z.string().min(10).default("CampusPass123!"),
    collegeCode: z.string().optional(),
  })).min(1).max(500),
});

r.post("/users/bulk", requireRole(...deptLeaders), validate(bulkUsersSchema), ah(async (req, res) => {
  const actor = req.user!;
  const created: Array<{ id: string; name: string; email: string; role: string }> = [];
  const failed: Array<{ row: number; email: string; reason: string }> = [];

  for (let i = 0; i < req.body.users.length; i++) {
    const b = req.body.users[i];
    const rowNum = i + 1;
    const email = b.email.toLowerCase();
    try {
      if (b.role === "super_admin" && actor.role !== "super_admin") throw new ApiError(403, "FORBIDDEN", "Only Super Admin can create Super Admins");
      if (b.role === "college_admin" && actor.role !== "super_admin") throw new ApiError(403, "FORBIDDEN", "Only Super Admin can create Tutor Logins");
      if (actor.role === "hod" && !["faculty", "student"].includes(b.role)) throw new ApiError(403, "FORBIDDEN", "HOD can only manage faculty and students");

      let collegeId: string | undefined;
      if (b.role !== "super_admin") {
        if (actor.role === "super_admin" && b.collegeCode) {
          const byCollegeCode = await College.findOne({ code: b.collegeCode.toUpperCase(), deletedAt: { $exists: false } });
          if (!byCollegeCode) throw new ApiError(400, "BAD_COLLEGE", `College code '${b.collegeCode}' not found`);
          collegeId = String(byCollegeCode._id);
        } else {
          collegeId = resolveCollegeScope(req, b.collegeId ?? req.body.collegeId);
        }
        if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "Select a college for this user");
      }

      let departmentId = b.departmentId ? resolveDepartmentScope(req, b.departmentId) : undefined;
      if (!departmentId && b.departmentCode) {
        const byCode = await Department.findOne({ collegeId, code: b.departmentCode.toUpperCase(), deletedAt: { $exists: false } });
        if (!byCode) throw new ApiError(400, "BAD_DEPT", `Department code '${b.departmentCode}' not found in this college`);
        departmentId = resolveDepartmentScope(req, String(byCode._id));
      }
      if (actor.role === "hod") departmentId = actor.departmentId;

      if (departmentId) {
        const dept = await Department.findOne({ _id: departmentId, collegeId, deletedAt: { $exists: false } });
        if (!dept) throw new ApiError(400, "BAD_DEPT", "Department does not belong to the target college");
      }

      const dup = await User.findOne({ email, deletedAt: { $exists: false } }).select("_id");
      if (dup) throw new ApiError(409, "DUPLICATE_EMAIL", "Email already exists");

      const u = await User.create({
        ...b,
        collegeId,
        departmentId,
        email,
        passwordHash: await argon2.hash(b.password, { type: argon2.argon2id }),
        password: undefined,
      });
      created.push({ id: String(u._id), name: u.name, email: u.email, role: u.role });
    } catch (err: any) {
      failed.push({ row: rowNum, email, reason: err?.message ?? "Failed to create user" });
    }
  }

  await audit(req, "user.bulk_import", "User", undefined, { createdCount: created.length, failedCount: failed.length });
  ok(res, { createdCount: created.length, failedCount: failed.length, created, failed });
}));

const userUpdateSchema = userSchema.partial().extend({ active: z.boolean().optional() });
r.patch("/users/:id", requireRole(...deptLeaders), validate(userUpdateSchema), ah(async (req, res) => {
  const existing = await User.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  if (!existing) throw new ApiError(404, "NOT_FOUND", "User not found");
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: req.user!.role === "hod" });

  const { password, collegeId: reqCol, departmentId: reqDept, departmentCode, ...rest } = req.body;
  if (req.user!.role !== "super_admin") {
    if (existing.role === "super_admin" || rest.role === "super_admin") {
      throw new ApiError(403, "FORBIDDEN", "Only Super Admin can modify Super Admin accounts");
    }
    if (req.user!.role !== "college_admin" && (existing.role === "college_admin" || rest.role === "college_admin")) {
      throw new ApiError(403, "FORBIDDEN", "Only Admins can modify College Admin accounts");
    }
    if (reqCol && String(reqCol) !== String(req.user!.collegeId)) throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-college transfer denied");
  }
  if (req.user!.role === "hod") {
    if (!["faculty", "student"].includes(existing.role) || (rest.role && !["faculty", "student"].includes(rest.role))) {
      throw new ApiError(403, "FORBIDDEN", "HOD can only modify faculty and student accounts");
    }
    if (reqDept && String(reqDept) !== String(req.user!.departmentId)) throw new ApiError(403, "DEPT_FORBIDDEN", "Cross-department access denied");
  }

  const update: any = { ...rest };
  if (req.user!.role === "super_admin" && reqCol !== undefined) update.collegeId = reqCol || undefined;
  if (reqDept !== undefined) update.departmentId = reqDept || undefined;
  else if (departmentCode) {
    const byCode = await Department.findOne({ collegeId: update.collegeId ?? existing.collegeId, code: departmentCode.toUpperCase(), deletedAt: { $exists: false } });
    if (!byCode) throw new ApiError(400, "BAD_DEPT", `Department code '${departmentCode}' not found`);
    update.departmentId = byCode._id;
  }
  if (password) update.passwordHash = await argon2.hash(password, { type: argon2.argon2id });

  const u = await User.findByIdAndUpdate(req.params.id, update, { new: true }).populate("collegeId", "name code").populate("departmentId", "name code");
  await audit(req, "user.update", "User", req.params.id, { fields: Object.keys(update) });
  ok(res, u);
}));

r.delete("/users/:id", requireRole(...deptLeaders), ah(async (req, res) => {
  if (req.params.id === req.user!.id) throw new ApiError(400, "SELF", "Cannot delete yourself");
  const existing = await User.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  if (!existing) throw new ApiError(404, "NOT_FOUND", "User not found");
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: req.user!.role === "hod" });
  if (req.user!.role !== "super_admin" && existing.role === "super_admin") {
    throw new ApiError(403, "FORBIDDEN", "Only Super Admin can delete Super Admin accounts");
  }
  if (req.user!.role !== "super_admin" && req.user!.role !== "college_admin" && existing.role === "college_admin") {
    throw new ApiError(403, "FORBIDDEN", "Only Admins can delete College Admin accounts");
  }
  if (req.user!.role === "hod" && !["faculty", "student"].includes(existing.role)) {
    throw new ApiError(403, "FORBIDDEN", "HOD can only delete faculty and student accounts");
  }
  await User.findByIdAndUpdate(req.params.id, { deletedAt: new Date(), active: false });
  await audit(req, "user.delete", "User", req.params.id);
  ok(res, { ok: true });
}));

// ---- departments (college-scoped; HOD sees only assigned department) ----
const deptSchema = z.object({ collegeId: z.string().optional(), name: z.string().min(2), code: z.string().min(1), hodId: z.string().optional() });
r.get("/departments", ah(async (req, res) => {
  const q: any = { deletedAt: { $exists: false } };
  const cid = resolveCollegeScope(req, req.query.collegeId);
  if (cid) q.collegeId = cid;
  if (["hod", "faculty", "student"].includes(req.user!.role)) q._id = req.user!.departmentId;
  ok(res, await Department.find(q).populate("collegeId", "name code").populate("hodId", "name email").sort("name"));
}));

r.post("/departments", requireRole("super_admin", "college_admin"), validate(deptSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const d = await Department.create({ ...req.body, collegeId, code: req.body.code.toUpperCase() });
  if (req.body.hodId) {
    const hod = await User.findOne({ _id: req.body.hodId, collegeId, deletedAt: { $exists: false } });
    if (!hod) throw new ApiError(400, "BAD_HOD", "HOD user must belong to the same college");
    await User.findByIdAndUpdate(hod._id, { role: "hod", departmentId: d._id });
  }
  await audit(req, "department.create", "Department", String(d._id), { collegeId });
  ok(res, await Department.findById(d._id).populate("collegeId", "name code").populate("hodId", "name email"));
}));

r.patch("/departments/:id", requireRole("super_admin", "college_admin"), validate(deptSchema.partial()), ah(async (req, res) => {
  const existing = await Department.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const body = { ...req.body, ...(req.body.code ? { code: req.body.code.toUpperCase() } : {}) };
  delete body.collegeId;
  if (body.hodId) {
    const hod = await User.findOne({ _id: body.hodId, collegeId: existing!.collegeId, deletedAt: { $exists: false } });
    if (!hod) throw new ApiError(400, "BAD_HOD", "HOD user must belong to the same college");
    await User.findByIdAndUpdate(hod._id, { role: "hod", departmentId: existing!._id });
  }
  const d = await Department.findByIdAndUpdate(req.params.id, body, { new: true }).populate("collegeId", "name code").populate("hodId", "name email");
  await audit(req, "department.update", "Department", req.params.id, body);
  ok(res, d);
}));

r.delete("/departments/:id", requireRole("super_admin", "college_admin"), ah(async (req, res) => {
  const existing = await Department.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await Department.findByIdAndUpdate(req.params.id, { deletedAt: new Date(), active: false });
  await audit(req, "department.delete", "Department", req.params.id);
  ok(res, { ok: true });
}));

// ---- subjects (college + department scoped; faculty sees assigned subjects) ----
const subjSchema = z.object({
  collegeId: z.string().optional(),
  departmentId: z.string().optional(),
  departmentCode: z.string().optional(),
  courseId: z.string().optional(),
  name: z.string().min(1),
  code: z.string().min(1),
  semester: z.number().optional(),
  year: z.number().optional(),
  facultyIds: z.array(z.string()).optional(),
});

r.get("/subjects", ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  if (req.user!.role === "faculty") {
    const ids = await facultyAssignedSubjectIds(req.user!);
    q._id = { $in: ids };
  }
  ok(res, await Subject.find(q).populate("departmentId", "name code").populate("collegeId", "name code").sort("name"));
}));

r.post("/subjects", requireRole(...deptLeaders), validate(subjSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "TENANT_REQUIRED", "collegeId is required");
  let departmentId = req.body.departmentId ? resolveDepartmentScope(req, req.body.departmentId) : (req.user!.role === "hod" ? req.user!.departmentId : undefined);
  if (!departmentId && req.body.departmentCode) {
    const byCode = await Department.findOne({ collegeId, code: req.body.departmentCode.toUpperCase(), deletedAt: { $exists: false } });
    if (!byCode) throw new ApiError(400, "BAD_DEPT", `Department code '${req.body.departmentCode}' not found`);
    departmentId = resolveDepartmentScope(req, String(byCode._id));
  }
  if (departmentId) {
    const dept = await Department.findOne({ _id: departmentId, collegeId, deletedAt: { $exists: false } });
    if (!dept) throw new ApiError(400, "BAD_DEPT", "Department does not belong to target college");
  }
  const s = await Subject.create({ ...req.body, collegeId, departmentId, code: req.body.code.toUpperCase() });
  await audit(req, "subject.create", "Subject", String(s._id));
  ok(res, await Subject.findById(s._id).populate("departmentId", "name code").populate("collegeId", "name code"));
}));

r.patch("/subjects/:id", requireRole(...deptLeaders), validate(subjSchema.partial()), ah(async (req, res) => {
  const existing = await Subject.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const body = { ...req.body, ...(req.body.code ? { code: req.body.code.toUpperCase() } : {}) };
  delete body.collegeId;
  if (req.user!.role === "hod") delete body.departmentId;
  const s = await Subject.findByIdAndUpdate(req.params.id, body, { new: true }).populate("departmentId", "name code").populate("collegeId", "name code");
  await audit(req, "subject.update", "Subject", req.params.id, body);
  ok(res, s);
}));

r.delete("/subjects/:id", requireRole(...deptLeaders), ah(async (req, res) => {
  const existing = await Subject.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await Subject.findByIdAndDelete(req.params.id);
  await audit(req, "subject.delete", "Subject", req.params.id);
  ok(res, { ok: true });
}));

// ---- RBAC & platform settings (Super Admin manages global permissions/settings) ----
r.get("/rbac", requireRole("super_admin", "college_admin"), ah(async (_req, res) => {
  const customRoles = await RoleDef.find();
  const cm = new Map(customRoles.map(x => [x.name, x.permissions]));
  const matrix = Roles.map(name => ({ name, permissions: [...new Set([...(ROLE_PERMISSIONS[name] ?? []), ...(cm.get(name) ?? [])])] }));
  ok(res, { catalog: PERMISSIONS, roles: matrix });
}));

r.patch("/rbac/roles/:name", requireRole("super_admin"), validate(z.object({ permissions: z.array(z.string()) })), ah(async (req, res) => {
  if (!Roles.includes(req.params.name as any)) throw new ApiError(404, "NOT_FOUND", "Unknown role");
  const doc = await RoleDef.findOneAndUpdate({ name: req.params.name }, { name: req.params.name, permissions: req.body.permissions }, { upsert: true, new: true });
  await audit(req, "rbac.update", "Role", req.params.name, { count: req.body.permissions.length });
  ok(res, doc);
}));

r.get("/settings", requireRole("super_admin"), ah(async (_req, res) => ok(res, await PlatformSetting.find().sort("key"))));
r.put("/settings", requireRole("super_admin"), validate(z.object({ key: z.string().min(1), value: z.any() })), ah(async (req, res) => {
  const doc = await PlatformSetting.findOneAndUpdate({ key: req.body.key }, { key: req.body.key, value: req.body.value, updatedBy: req.user!.id }, { upsert: true, new: true });
  await audit(req, "platform.setting", "PlatformSetting", req.body.key);
  ok(res, doc);
}));

// ---- audit logs & notifications ----
r.get("/audit-logs", requireRole(...deptLeaders), ah(async (req, res) => {
  const { page, pageSize, skip } = paging(req.query);
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId, scopeDeptFor: ["hod"] });
  if (req.query.action) q.action = new RegExp(String(req.query.action).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (req.query.device) {
    const d = new RegExp(String(req.query.device).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    q.$or = [{ device: d }, { userAgent: d }];
  }
  if (req.query.from || req.query.to) {
    q.createdAt = {};
    if (req.query.from) q.createdAt.$gte = new Date(String(req.query.from));
    if (req.query.to) { const dt = new Date(String(req.query.to)); dt.setHours(23, 59, 59, 999); q.createdAt.$lte = dt; }
  }
  const [items, total] = await Promise.all([
    Audit.find(q).sort({ createdAt: -1 }).skip(skip).limit(pageSize).populate("actor", "name email role").populate("collegeId", "name code"),
    Audit.countDocuments(q),
  ]);
  ok(res, items, { page, pageSize, total });
}));

r.get("/worker-logs", requireRole(...deptLeaders), ah(async (req, res) => {
  const baseTenant = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId, scopeDeptFor: ["hod"] });
  const sq: any = { ...baseTenant };
  const roleFilter = req.query.role ? String(req.query.role) : "";
  if (roleFilter === "workers") sq.role = { $ne: "student" };
  else if (roleFilter && roleFilter !== "all") sq.role = roleFilter;
  let emailFilterRx: RegExp | null = null;
  if (req.query.email) {
    const rx = new RegExp(String(req.query.email).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    emailFilterRx = rx;
    const matchedUsers = await User.find({ $or: [{ name: rx }, { email: rx }, { rollNo: rx }], deletedAt: { $exists: false } }).select("_id").limit(200);
    if (matchedUsers.length) {
      sq.$and = [...(sq.$and ?? []), { $or: [{ email: rx }, { user: { $in: matchedUsers.map(u => u._id) } }] }];
    } else {
      sq.email = rx;
    }
  }
  if (req.query.device) {
    const drx = new RegExp(String(req.query.device).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    sq.$and = [...(sq.$and ?? []), { $or: [{ device: drx }, { browser: drx }, { os: drx }, { userAgent: drx }, { ip: drx }] }];
  }
  if (req.query.status && ["active", "ended"].includes(String(req.query.status))) {
    sq.status = String(req.query.status);
  }
  if (req.query.from || req.query.to) {
    sq.loginAt = {};
    if (req.query.from) sq.loginAt.$gte = new Date(String(req.query.from));
    if (req.query.to) { const dt = new Date(String(req.query.to)); dt.setHours(23, 59, 59, 999); sq.loginAt.$lte = dt; }
  }

  const aq: any = { ...baseTenant };
  if (req.query.action) aq.action = new RegExp(String(req.query.action).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (req.query.device) {
    const drx = new RegExp(String(req.query.device).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    aq.$or = [{ device: drx }, { userAgent: drx }, { ip: drx }];
  }
  if (req.query.from || req.query.to) {
    aq.createdAt = {};
    if (req.query.from) aq.createdAt.$gte = new Date(String(req.query.from));
    if (req.query.to) { const dt = new Date(String(req.query.to)); dt.setHours(23, 59, 59, 999); aq.createdAt.$lte = dt; }
  }

  const [rawSessions, rawAudits] = await Promise.all([
    WorkerSession.find(sq).sort({ loginAt: -1 }).limit(500).populate("user", "name email role").populate("collegeId", "name code"),
    Audit.find(aq).sort({ createdAt: -1 }).limit(500).populate("actor", "name email role").populate("collegeId", "name code"),
  ]);

  const tzOffsetMin = Number.isFinite(Number(req.query.tzOffsetMin)) ? Number(req.query.tzOffsetMin) : -330; // Default IST (+05:30)
  const dayKeyOf = (d: Date | string) => {
    const dt = new Date(d);
    const shifted = new Date(dt.getTime() - tzOffsetMin * 60_000);
    return shifted.toISOString().slice(0, 10);
  };

  const nowMs = Date.now();
  const sessions = rawSessions.map((s: any) => {
    const endRef = s.logoutAt ? new Date(s.logoutAt).getTime() : Math.max(new Date(s.lastActiveAt ?? s.loginAt).getTime(), new Date(s.loginAt).getTime());
    const computedSec = Math.max(s.durationSec ?? 0, Math.round((endRef - new Date(s.loginAt).getTime()) / 1000));
    const recentlyActive = s.status === "active" && (nowMs - new Date(s.lastActiveAt ?? s.loginAt).getTime()) < 5 * 60_000;
    return {
      _id: String(s._id),
      userId: s.user?._id ? String(s.user._id) : String(s.user),
      name: s.user?.name ?? s.email,
      email: s.email,
      role: s.role,
      collegeName: s.collegeId?.name ?? "Platform",
      collegeCode: s.collegeId?.code ?? "-",
      dateKey: dayKeyOf(s.loginAt),
      loginAt: s.loginAt,
      lastActiveAt: s.lastActiveAt,
      logoutAt: s.logoutAt,
      durationSec: computedSec,
      ip: s.ip ?? "-",
      device: s.device ?? "Unknown Device",
      browser: s.browser ?? "-",
      os: s.os ?? "-",
      status: recentlyActive ? "active" : s.status,
    };
  });

  const audits = rawAudits.filter((a: any) => {
    const actorRole = a.actor?.role ? normalizeRole(a.actor.role) : "";
    if (roleFilter === "workers" && actorRole === "student") return false;
    if (roleFilter && roleFilter !== "all" && roleFilter !== "workers" && actorRole !== roleFilter) return false;
    return !emailFilterRx || emailFilterRx.test(a.actor?.email || "") || emailFilterRx.test(a.actor?.name || "");
  });

  const byUser = new Map<string, any>();
  const byDay = new Map<string, {
    _id: string; date: string; totalLogins: number; userSet: Set<string>;
    tutorSet: Set<string>; deviceSet: Set<string>; totalDurationSec: number;
    firstLoginAt: Date; lastActivityAt: Date; activeSet: Set<string>; auditCount: number;
  }>();
  const byDayUser = new Map<string, any>();

  for (const s of sessions) {
    const k = s.userId || s.email;
    const prev = byUser.get(k);
    if (!prev) {
      byUser.set(k, {
        _id: k,
        name: s.name,
        email: s.email,
        role: s.role,
        collegeName: s.collegeName,
        collegeCode: s.collegeCode,
        loginCount: 1,
        totalDurationSec: s.durationSec,
        lastLoginAt: s.loginAt,
        lastDevice: s.device,
        lastIp: s.ip,
        devices: [s.device],
        activeNow: s.status === "active",
      });
    } else {
      prev.loginCount += 1;
      prev.totalDurationSec += s.durationSec;
      if (!prev.devices.includes(s.device)) prev.devices.push(s.device);
      if (s.status === "active") prev.activeNow = true;
    }

    const dk = s.dateKey;
    const endDt = new Date(s.logoutAt ?? s.lastActiveAt ?? s.loginAt);
    const startDt = new Date(s.loginAt);
    const dRec = byDay.get(dk);
    if (!dRec) {
      byDay.set(dk, {
        _id: dk,
        date: dk,
        totalLogins: 1,
        userSet: new Set([k]),
        tutorSet: new Set([s.collegeName]),
        deviceSet: new Set([s.device]),
        totalDurationSec: s.durationSec,
        firstLoginAt: startDt,
        lastActivityAt: endDt,
        activeSet: s.status === "active" ? new Set([k]) : new Set(),
        auditCount: 0,
      });
    } else {
      dRec.totalLogins += 1;
      dRec.userSet.add(k);
      dRec.tutorSet.add(s.collegeName);
      dRec.deviceSet.add(s.device);
      dRec.totalDurationSec += s.durationSec;
      if (startDt < dRec.firstLoginAt) dRec.firstLoginAt = startDt;
      if (endDt > dRec.lastActivityAt) dRec.lastActivityAt = endDt;
      if (s.status === "active") dRec.activeSet.add(k);
    }

    const duk = `${dk}|${k}`;
    const duPrev = byDayUser.get(duk);
    if (!duPrev) {
      byDayUser.set(duk, {
        _id: duk,
        date: dk,
        userId: s.userId,
        name: s.name,
        email: s.email,
        role: s.role,
        collegeName: s.collegeName,
        collegeCode: s.collegeCode,
        loginCount: 1,
        totalDurationSec: s.durationSec,
        firstLoginAt: startDt,
        lastSeenAt: endDt,
        devices: [s.device],
        ips: [s.ip],
        activeNow: s.status === "active",
      });
    } else {
      duPrev.loginCount += 1;
      duPrev.totalDurationSec += s.durationSec;
      if (startDt < duPrev.firstLoginAt) duPrev.firstLoginAt = startDt;
      if (endDt > duPrev.lastSeenAt) duPrev.lastSeenAt = endDt;
      if (!duPrev.devices.includes(s.device)) duPrev.devices.push(s.device);
      if (s.ip && !duPrev.ips.includes(s.ip)) duPrev.ips.push(s.ip);
      if (s.status === "active") duPrev.activeNow = true;
    }
  }

  for (const a of audits as any[]) {
    if (!a.createdAt) continue;
    const dk = dayKeyOf(a.createdAt);
    const dRec = byDay.get(dk);
    if (dRec) dRec.auditCount += 1;
  }

  const dailyReport = [...byDay.values()]
    .map(d => ({
      _id: d._id,
      date: d.date,
      totalLogins: d.totalLogins,
      uniqueUsers: d.userSet.size,
      activeNow: d.activeSet.size,
      totalDurationSec: d.totalDurationSec,
      avgDurationSec: d.totalLogins ? Math.round(d.totalDurationSec / d.totalLogins) : 0,
      firstLoginAt: d.firstLoginAt,
      lastActivityAt: d.lastActivityAt,
      tutors: [...d.tutorSet],
      devices: [...d.deviceSet],
      auditCount: d.auditCount,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const dailyEmployeeReport = [...byDayUser.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || b.totalDurationSec - a.totalDurationSec
  );

  ok(res, {
    summary: [...byUser.values()],
    sessions,
    audits,
    dailyReport,
    dailyEmployeeReport,
    metrics: {
      totalLogins: sessions.length,
      uniqueAccounts: byUser.size,
      activeNow: [...byUser.values()].filter(x => x.activeNow).length,
      totalDurationSec: sessions.reduce((acc, s) => acc + s.durationSec, 0),
      totalDays: dailyReport.length,
    },
  });
}));

r.get("/notifications", ah(async (req, res) => ok(res, await Notification.find({ user: req.user!.id }).sort({ createdAt: -1 }).limit(50))));

r.post("/notifications", requireRole(...deptLeaders), validate(z.object({ title: z.string().min(1), body: z.string().min(1), userId: z.string().optional(), role: z.enum(Roles).optional(), collegeId: z.string().optional(), departmentId: z.string().optional() })), ah(async (req, res) => {
  const { title, body, userId, role } = req.body;
  const cid = resolveCollegeScope(req, req.body.collegeId);
  const did = req.user!.role === "hod" ? req.user!.departmentId : req.body.departmentId;
  const uq: any = { deletedAt: { $exists: false }, active: true };
  if (cid) uq.collegeId = cid;
  if (did) uq.departmentId = did;
  if (role) uq.role = role;
  if (userId) uq._id = userId;
  const targets = await User.find(uq).select("_id collegeId");
  const docs = await Notification.insertMany(targets.map(t => ({ collegeId: t.collegeId, user: t._id, title, body, type: "system" })));
  await audit(req, "notification.create", "Notification", undefined, { count: docs.length });
  ok(res, { sent: docs.length });
}));

r.post("/notifications/read", ah(async (req, res) => {
  await Notification.updateMany({ user: req.user!.id, read: { $ne: true } }, { $set: { read: true } });
  ok(res, { ok: true });
}));

r.post("/notifications/:id/read", ah(async (req, res) => {
  await Notification.updateOne({ _id: req.params.id, user: req.user!.id }, { $set: { read: true } });
  ok(res, { ok: true });
}));

r.delete("/notifications/:id", ah(async (req, res) => {
  const existing = await Notification.findById(req.params.id);
  if (!existing) return ok(res, { ok: true });
  if (req.user!.role !== "super_admin") {
    if (String(existing.user) !== req.user!.id && !(req.user!.role === "college_admin" && String(existing.collegeId) === req.user!.collegeId)) {
      throw new ApiError(403, "FORBIDDEN", "Cannot delete another user's notification");
    }
  }
  await existing.deleteOne();
  ok(res, { ok: true });
}));

export default r;
