import { Router } from "express";
import { z } from "zod";
import { ApiError, ah, audit, authenticate, admins, deptLeaders, ok, staff, validate } from "../lib/http.js";
import {
  facultyAssignedSubjectIds, requirePermission, requireRole, resolveCollegeScope, resolveDepartmentScope,
  tenantQuery, verifyResourceOwnership,
} from "../lib/authz.js";
import { downloadUrl } from "../lib/storage.js";
import {
  AcademicYear, Assignment, Attendance, Course, Department, Enrollment,
  FacultyAssignment, LearningMaterial, Semester, Subject, Submission, Timetable, User, withTx,
} from "../models.js";

const r = Router();
r.use(authenticate);

// ---- Academic Years (College Admin / Super Admin manage; all college members read) ----
const aySchema = z.object({ collegeId: z.string().optional(), name: z.string().min(2), startDate: z.coerce.date().optional(), endDate: z.coerce.date().optional(), isCurrent: z.boolean().default(false), active: z.boolean().default(true) });
r.get("/academic-years", ah(async (req, res) => {
  const q: any = {};
  const cid = resolveCollegeScope(req, req.query.collegeId);
  if (cid) q.collegeId = cid;
  ok(res, await AcademicYear.find(q).sort({ createdAt: -1 }));
}));
r.post("/academic-years", requireRole(...admins), validate(aySchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const ay = await withTx(async (session) => {
    if (req.body.isCurrent) await AcademicYear.updateMany({ collegeId }, { isCurrent: false }, session ? { session } : undefined);
    const [doc] = await AcademicYear.create([{ ...req.body, collegeId }], session ? { session } : undefined);
    return doc;
  });
  await audit(req, "academicYear.create", "AcademicYear", String(ay._id));
  ok(res, ay);
}));
r.patch("/academic-years/:id", requireRole(...admins), validate(aySchema.partial()), ah(async (req, res) => {
  const existing = await AcademicYear.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const body = { ...req.body }; delete body.collegeId;
  if (body.isCurrent) await AcademicYear.updateMany({ collegeId: existing!.collegeId }, { isCurrent: false });
  const ay = await AcademicYear.findByIdAndUpdate(req.params.id, body, { new: true });
  await audit(req, "academicYear.update", "AcademicYear", req.params.id);
  ok(res, ay);
}));
r.delete("/academic-years/:id", requireRole(...admins), ah(async (req, res) => {
  const existing = await AcademicYear.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await AcademicYear.findByIdAndDelete(req.params.id);
  await audit(req, "academicYear.delete", "AcademicYear", req.params.id);
  ok(res, { ok: true });
}));

// ---- Semesters ----
const semSchema = z.object({ collegeId: z.string().optional(), academicYearId: z.string(), name: z.string().min(1), number: z.number().int().min(1), startDate: z.coerce.date().optional(), endDate: z.coerce.date().optional(), isCurrent: z.boolean().default(false) });
r.get("/semesters", ah(async (req, res) => {
  const q: any = {};
  const cid = resolveCollegeScope(req, req.query.collegeId);
  if (cid) q.collegeId = cid;
  if (req.query.academicYearId) q.academicYearId = String(req.query.academicYearId);
  ok(res, await Semester.find(q).populate("academicYearId", "name").sort({ number: 1 }));
}));
r.post("/semesters", requireRole(...admins), validate(semSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const ay = await AcademicYear.findOne({ _id: req.body.academicYearId, collegeId });
  if (!ay) throw new ApiError(400, "BAD_AY", "Academic year not found in this college");
  const s = await Semester.create({ ...req.body, collegeId });
  await audit(req, "semester.create", "Semester", String(s._id));
  ok(res, await Semester.findById(s._id).populate("academicYearId", "name"));
}));
r.patch("/semesters/:id", requireRole(...admins), validate(semSchema.partial()), ah(async (req, res) => {
  const existing = await Semester.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const body = { ...req.body }; delete body.collegeId;
  const s = await Semester.findByIdAndUpdate(req.params.id, body, { new: true }).populate("academicYearId", "name");
  ok(res, s);
}));
r.delete("/semesters/:id", requireRole(...admins), ah(async (req, res) => {
  const existing = await Semester.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await Semester.findByIdAndDelete(req.params.id);
  ok(res, { ok: true });
}));

// ---- Courses ----
const courseSchema = z.object({ collegeId: z.string().optional(), departmentId: z.string().optional(), academicYearId: z.string().optional(), semesterId: z.string().optional(), name: z.string().min(2), code: z.string().min(1), credits: z.number().default(3), year: z.number().optional(), semester: z.number().optional(), description: z.string().optional(), active: z.boolean().default(true) });
r.get("/courses", ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  ok(res, await Course.find(q).populate("departmentId", "name code").sort({ createdAt: -1 }));
}));
r.post("/courses", requireRole(...deptLeaders), validate(courseSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  const departmentId = resolveDepartmentScope(req, req.body.departmentId);
  if (!collegeId || !departmentId) throw new ApiError(400, "TENANT_REQUIRED", "collegeId and departmentId are required");
  const dept = await Department.findOne({ _id: departmentId, collegeId, deletedAt: { $exists: false } });
  if (!dept) throw new ApiError(400, "BAD_DEPT", "Department does not belong to target college");
  const c = await Course.create({ ...req.body, collegeId, departmentId, code: req.body.code.toUpperCase() });
  await audit(req, "course.create", "Course", String(c._id));
  ok(res, await Course.findById(c._id).populate("departmentId", "name code"));
}));
r.patch("/courses/:id", requireRole(...deptLeaders), validate(courseSchema.partial()), ah(async (req, res) => {
  const existing = await Course.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const body = { ...req.body, ...(req.body.code ? { code: req.body.code.toUpperCase() } : {}) };
  delete body.collegeId;
  if (req.user!.role === "hod") delete body.departmentId;
  const c = await Course.findByIdAndUpdate(req.params.id, body, { new: true }).populate("departmentId", "name code");
  await audit(req, "course.update", "Course", req.params.id);
  ok(res, c);
}));
r.delete("/courses/:id", requireRole(...deptLeaders), ah(async (req, res) => {
  const existing = await Course.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await Course.findByIdAndDelete(req.params.id);
  await audit(req, "course.delete", "Course", req.params.id);
  ok(res, { ok: true });
}));

// ---- Enrollments ----
const enrollSchema = z.object({ collegeId: z.string().optional(), departmentId: z.string().optional(), studentId: z.string(), courseId: z.string(), subjectId: z.string().optional(), academicYearId: z.string().optional(), semesterId: z.string().optional(), batch: z.string().optional() });
r.get("/enrollments", ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  if (req.user!.role === "student") q.studentId = req.user!.id;
  if (req.query.courseId) q.courseId = String(req.query.courseId);
  ok(res, await Enrollment.find(q).populate("studentId", "name email rollNo").populate("courseId", "name code").populate("subjectId", "name code").sort({ createdAt: -1 }));
}));
r.post("/enrollments", requireRole(...deptLeaders), validate(enrollSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  const course = await Course.findById(req.body.courseId);
  const student = await User.findOne({ _id: req.body.studentId, role: "student", deletedAt: { $exists: false } });
  if (!course || !student) throw new ApiError(404, "NOT_FOUND", "Course or student not found");
  verifyResourceOwnership(req.user!, course);
  if (String(student.collegeId) !== String(course.collegeId)) throw new ApiError(403, "TENANT_FORBIDDEN", "Student belongs to another college");
  if (req.user!.role === "hod" && String(student.departmentId) !== String(req.user!.departmentId)) throw new ApiError(403, "DEPT_FORBIDDEN", "Student belongs to another department");
  const enr = await Enrollment.create({ ...req.body, collegeId: collegeId ?? course.collegeId, departmentId: course.departmentId });
  await audit(req, "enrollment.create", "Enrollment", String(enr._id));
  ok(res, await Enrollment.findById(enr._id).populate("studentId", "name email rollNo").populate("courseId", "name code"));
}));
r.delete("/enrollments/:id", requireRole(...deptLeaders), ah(async (req, res) => {
  const existing = await Enrollment.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await Enrollment.findByIdAndDelete(req.params.id);
  ok(res, { ok: true });
}));

// ---- Faculty Assignments ----
const faSchema = z.object({ collegeId: z.string().optional(), departmentId: z.string().optional(), facultyId: z.string(), subjectId: z.string(), courseId: z.string().optional(), batch: z.string().optional(), section: z.string().optional() });
r.get("/faculty-assignments", requireRole(...staff), ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  if (req.user!.role === "faculty") q.facultyId = req.user!.id;
  ok(res, await FacultyAssignment.find(q).populate("facultyId", "name email").populate("subjectId", "name code").populate("courseId", "name code").populate("departmentId", "name code").sort({ createdAt: -1 }));
}));
r.post("/faculty-assignments", requireRole(...deptLeaders), validate(faSchema), ah(async (req, res) => {
  const subj = await Subject.findById(req.body.subjectId);
  const fac = await User.findOne({ _id: req.body.facultyId, role: { $in: ["faculty", "hod"] }, deletedAt: { $exists: false } });
  if (!subj || !fac) throw new ApiError(404, "NOT_FOUND", "Subject or faculty not found");
  verifyResourceOwnership(req.user!, subj);
  if (String(fac.collegeId) !== String(subj.collegeId)) throw new ApiError(403, "TENANT_FORBIDDEN", "Faculty belongs to another college");
  if (req.user!.role === "hod" && String(fac.departmentId) !== String(req.user!.departmentId)) throw new ApiError(403, "DEPT_FORBIDDEN", "Faculty belongs to another department");
  const fa = await withTx(async (session) => {
    const [doc] = await FacultyAssignment.create([{ ...req.body, collegeId: subj.collegeId, departmentId: subj.departmentId }], session ? { session } : undefined);
    await Subject.findByIdAndUpdate(subj._id, { $addToSet: { facultyIds: fac._id } }, session ? { session } : undefined);
    return doc;
  });
  await audit(req, "facultyAssignment.create", "FacultyAssignment", String(fa._id));
  ok(res, await FacultyAssignment.findById(fa._id).populate("facultyId", "name email").populate("subjectId", "name code").populate("departmentId", "name code"));
}));
r.delete("/faculty-assignments/:id", requireRole(...deptLeaders), ah(async (req, res) => {
  const existing = await FacultyAssignment.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await FacultyAssignment.findByIdAndDelete(req.params.id);
  ok(res, { ok: true });
}));

// ---- Timetable ----
const ttSchema = z.object({ collegeId: z.string().optional(), departmentId: z.string().optional(), subjectId: z.string(), courseId: z.string().optional(), facultyId: z.string().optional(), dayOfWeek: z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]), startTime: z.string().min(3), endTime: z.string().min(3), room: z.string().optional(), batch: z.string().optional(), year: z.number().optional(), semester: z.number().optional() });
r.get("/timetables", ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  if (req.user!.role === "faculty") q.facultyId = req.user!.id;
  if (req.user!.role === "student") {
    const stu = await User.findById(req.user!.id).select("year");
    if (stu?.year != null) q.$or = [{ year: null }, { year: { $exists: false } }, { year: stu.year }];
  }
  ok(res, await Timetable.find(q).populate("subjectId", "name code").populate("facultyId", "name").populate("departmentId", "name code").sort({ dayOfWeek: 1, startTime: 1 }));
}));
r.post("/timetables", requireRole(...deptLeaders), validate(ttSchema), ah(async (req, res) => {
  const subj = await Subject.findById(req.body.subjectId);
  if (!subj) throw new ApiError(404, "NOT_FOUND", "Subject not found");
  verifyResourceOwnership(req.user!, subj);
  const t = await Timetable.create({ ...req.body, collegeId: subj.collegeId, departmentId: subj.departmentId });
  await audit(req, "timetable.create", "Timetable", String(t._id));
  ok(res, await Timetable.findById(t._id).populate("subjectId", "name code").populate("facultyId", "name").populate("departmentId", "name code"));
}));
r.patch("/timetables/:id", requireRole(...deptLeaders), validate(ttSchema.partial()), ah(async (req, res) => {
  const existing = await Timetable.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const body = { ...req.body }; delete body.collegeId;
  if (req.user!.role === "hod") delete body.departmentId;
  ok(res, await Timetable.findByIdAndUpdate(req.params.id, body, { new: true }).populate("subjectId", "name code").populate("facultyId", "name").populate("departmentId", "name code"));
}));
r.delete("/timetables/:id", requireRole(...deptLeaders), ah(async (req, res) => {
  const existing = await Timetable.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await Timetable.findByIdAndDelete(req.params.id);
  ok(res, { ok: true });
}));

// ---- Attendance ----
const attSchema = z.object({
  subjectId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  batch: z.string().default("ALL"),
  records: z.array(z.object({ studentId: z.string(), status: z.enum(["present", "absent", "late", "excused"]), remark: z.string().optional() })).min(1),
});
r.get("/attendance", ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  if (req.query.subjectId) q.subjectId = String(req.query.subjectId);
  if (req.query.date) q.date = String(req.query.date);
  if (req.user!.role === "faculty") {
    const ids = await facultyAssignedSubjectIds(req.user!);
    if (ids.length) q.subjectId = q.subjectId ? q.subjectId : { $in: ids };
  }
  if (req.user!.role === "student") q["records.studentId"] = req.user!.id;
  const docs = await Attendance.find(q).populate("subjectId", "name code").populate("facultyId", "name").populate("records.studentId", "name rollNo").sort({ date: -1 }).limit(100);
  if (req.user!.role === "student") {
    return ok(res, docs.map(d => ({
      ...d.toObject(),
      records: d.records.filter(rec => String((rec.studentId as any)?._id ?? rec.studentId) === req.user!.id),
    })));
  }
  ok(res, docs);
}));
r.post("/attendance", requireRole(...staff), validate(attSchema), ah(async (req, res) => {
  const subj = await Subject.findById(req.body.subjectId);
  if (!subj) throw new ApiError(404, "NOT_FOUND", "Subject not found");
  verifyResourceOwnership(req.user!, subj);
  if (req.user!.role === "faculty") {
    const ids = await facultyAssignedSubjectIds(req.user!);
    if (ids.length && !ids.includes(String(subj._id))) throw new ApiError(403, "FORBIDDEN", "Subject is not assigned to you");
  }
  const stuIds = req.body.records.map((x: any) => x.studentId);
  const validCount = await User.countDocuments({ _id: { $in: stuIds }, collegeId: subj.collegeId, role: "student", deletedAt: { $exists: false } });
  if (validCount !== new Set(stuIds).size) throw new ApiError(403, "TENANT_FORBIDDEN", "All students must belong to the same college");

  const doc = await Attendance.findOneAndUpdate(
    { collegeId: subj.collegeId, subjectId: subj._id, date: req.body.date, batch: req.body.batch },
    { collegeId: subj.collegeId, departmentId: subj.departmentId, subjectId: subj._id, courseId: subj.courseId, facultyId: req.user!.id, date: req.body.date, batch: req.body.batch, records: req.body.records },
    { upsert: true, new: true }
  ).populate("subjectId", "name code").populate("records.studentId", "name rollNo");
  await audit(req, "attendance.mark", "Attendance", String(doc._id), { date: req.body.date, count: req.body.records.length });
  ok(res, doc);
}));
r.delete("/attendance/:id", requireRole(...deptLeaders), ah(async (req, res) => {
  const existing = await Attendance.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await Attendance.findByIdAndDelete(req.params.id);
  ok(res, { ok: true });
}));

// ---- Assignments & Submissions ----
const asgSchema = z.object({ collegeId: z.string().optional(), departmentId: z.string().optional(), subjectId: z.string().optional(), courseId: z.string().optional(), title: z.string().min(2), description: z.string().optional(), dueDate: z.coerce.date(), maxMarks: z.number().positive().default(100), year: z.number().optional(), semester: z.number().optional(), attachmentName: z.string().optional(), attachmentKey: z.string().optional(), published: z.boolean().default(true) });
r.get("/assignments", ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId, scopeDeptFor: ["hod", "faculty"] });
  if (req.user!.role === "student") {
    q.published = true;
    if (req.user!.departmentId) q.$or = [{ departmentId: null }, { departmentId: { $exists: false } }, { departmentId: req.user!.departmentId }];
  }
  if (req.user!.role === "faculty") {
    const ids = await facultyAssignedSubjectIds(req.user!);
    q.$or = [{ facultyId: req.user!.id }, ...(ids.length ? [{ subjectId: { $in: ids } }] : [])];
  }
  const items = await Assignment.find(q).populate("collegeId", "name code").populate("subjectId", "name code").populate("facultyId", "name").sort({ dueDate: 1 });
  const ids = items.map(i => i._id);
  const mySubs = req.user!.role === "student" ? await Submission.find({ studentId: req.user!.id, assignmentId: { $in: ids } }) : [];
  const subCounts = req.user!.role !== "student" && ids.length
    ? await Submission.aggregate([{ $match: { assignmentId: { $in: ids } } }, { $group: { _id: "$assignmentId", n: { $sum: 1 } } }])
    : [];
  const sm = new Map(mySubs.map(s => [String(s.assignmentId), s]));
  const cm = new Map(subCounts.map((c: any) => [String(c._id), c.n]));
  ok(res, await Promise.all(items.map(async a => ({
    ...a.toObject(),
    attachmentUrl: a.attachmentKey ? await downloadUrl(a.attachmentKey, 3600) : null,
    mySubmission: sm.get(String(a._id)) ?? null,
    submissionsCount: cm.get(String(a._id)) ?? 0,
  }))));
}));
r.post("/assignments", requireRole(...staff), validate(asgSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  const departmentId = req.body.departmentId ? resolveDepartmentScope(req, req.body.departmentId) : (["hod", "faculty"].includes(req.user!.role) ? req.user!.departmentId : undefined);
  if (!collegeId) throw new ApiError(400, "TENANT_REQUIRED", "collegeId is required");
  if (req.body.subjectId && req.user!.role === "faculty") {
    const ids = await facultyAssignedSubjectIds(req.user!);
    if (ids.length && !ids.includes(req.body.subjectId)) throw new ApiError(403, "FORBIDDEN", "Subject is not assigned to you");
  }
  const a = await Assignment.create({ ...req.body, collegeId, departmentId, facultyId: req.user!.id });
  await audit(req, "assignment.create", "Assignment", String(a._id));
  ok(res, await Assignment.findById(a._id).populate("collegeId", "name code").populate("subjectId", "name code").populate("facultyId", "name"));
}));
r.patch("/assignments/:id", requireRole(...staff), validate(asgSchema.partial()), ah(async (req, res) => {
  const existing = await Assignment.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { ownerField: "facultyId", allowDeptStaff: req.user!.role !== "faculty" });
  const body = { ...req.body }; delete body.collegeId;
  if (req.user!.role === "hod" || req.user!.role === "faculty") delete body.departmentId;
  const updated = await Assignment.findByIdAndUpdate(req.params.id, body, { new: true }).populate("collegeId", "name code").populate("subjectId", "name code");
  await audit(req, "assignment.update", "Assignment", req.params.id, { fields: Object.keys(body) });
  ok(res, updated);
}));
r.delete("/assignments/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await Assignment.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { ownerField: "facultyId", allowDeptStaff: req.user!.role !== "faculty" });
  await Assignment.findByIdAndDelete(req.params.id);
  await Submission.deleteMany({ assignmentId: req.params.id });
  await audit(req, "assignment.delete", "Assignment", req.params.id);
  ok(res, { ok: true });
}));

r.get("/submissions", requireRole(...staff), ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  if (req.query.studentId) q.studentId = String(req.query.studentId);
  if (req.query.assignmentId) q.assignmentId = String(req.query.assignmentId);
  let subs = await Submission.find(q)
    .populate("collegeId", "name code")
    .populate("studentId", "name email rollNo")
    .populate("assignmentId", "title maxMarks dueDate published")
    .sort({ submittedAt: -1 })
    .limit(200);
  if (req.query.search) {
    const s = String(req.query.search).toLowerCase();
    subs = subs.filter((sub: any) =>
      sub.studentId?.name?.toLowerCase().includes(s) ||
      sub.studentId?.email?.toLowerCase().includes(s) ||
      sub.studentId?.rollNo?.toLowerCase().includes(s) ||
      sub.assignmentId?.title?.toLowerCase().includes(s)
    );
  }
  ok(res, await Promise.all(subs.map(async s => ({ ...s.toObject(), fileUrl: s.fileKey ? await downloadUrl(s.fileKey, 3600) : null }))));
}));

r.post("/assignments/:id/submit", requirePermission("assignment:submit"), validate(z.object({ content: z.string().optional(), fileName: z.string().optional(), fileKey: z.string().optional() })), ah(async (req, res) => {
  const a = await Assignment.findOne({ _id: req.params.id, published: true });
  verifyResourceOwnership(req.user!, a, { requireDeptMatch: !!req.user!.departmentId });
  if (!req.body.content?.trim() && !req.body.fileKey) throw new ApiError(400, "EMPTY_SUBMISSION", "Provide text or attach a file");
  const isLate = new Date() > a!.dueDate;
  const sub = await Submission.findOneAndUpdate(
    { assignmentId: a!._id, studentId: req.user!.id },
    { collegeId: a!.collegeId, departmentId: a!.departmentId, assignmentId: a!._id, studentId: req.user!.id, content: req.body.content, fileName: req.body.fileName, fileKey: req.body.fileKey, submittedAt: new Date(), status: isLate ? "late" : "submitted" },
    { upsert: true, new: true }
  );
  await audit(req, "assignment.submit", "Submission", String(sub._id));
  ok(res, sub);
}));
r.get("/assignments/:id/submissions", requireRole(...staff), ah(async (req, res) => {
  const a = await Assignment.findById(req.params.id);
  verifyResourceOwnership(req.user!, a, { requireDeptMatch: !!req.user!.departmentId });
  const subs = await Submission.find({ assignmentId: a!._id, collegeId: a!.collegeId }).populate("studentId", "name email rollNo").sort({ submittedAt: -1 });
  ok(res, await Promise.all(subs.map(async s => ({ ...s.toObject(), fileUrl: s.fileKey ? await downloadUrl(s.fileKey, 3600) : null }))));
}));
r.patch("/submissions/:id/grade", requireRole(...staff), validate(z.object({ marks: z.number().min(0), feedback: z.string().optional() })), ah(async (req, res) => {
  const sub = await Submission.findById(req.params.id);
  verifyResourceOwnership(req.user!, sub);
  const a = await Assignment.findById(sub!.assignmentId);
  const marks = Math.min(a?.maxMarks ?? req.body.marks, req.body.marks);
  sub!.marks = marks; sub!.feedback = req.body.feedback; sub!.gradedBy = req.user!.id as any; sub!.gradedAt = new Date(); sub!.status = "graded";
  await sub!.save();
  await audit(req, "assignment.grade", "Submission", String(sub!._id), { marks });
  ok(res, sub);
}));

// ---- Standalone Learning Materials ----
const matSchema = z.object({ collegeId: z.string().optional(), departmentId: z.string().optional(), subjectId: z.string().optional(), title: z.string().min(2), description: z.string().optional(), unit: z.string().optional(), year: z.number().optional(), semester: z.number().optional(), fileName: z.string().min(1), storageKey: z.string().min(1), published: z.boolean().default(true) });
r.get("/materials", ah(async (req, res) => {
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId, scopeDeptFor: ["hod", "faculty"] });
  if (req.user!.role === "student") {
    q.published = true;
    if (req.user!.departmentId) q.$or = [{ departmentId: null }, { departmentId: { $exists: false } }, { departmentId: req.user!.departmentId }];
  }
  const items = await LearningMaterial.find(q).populate("subjectId", "name code").sort({ createdAt: -1 });
  ok(res, await Promise.all(items.map(async m => ({ ...m.toObject(), url: await downloadUrl(m.storageKey, 3600) }))));
}));
r.post("/materials", requireRole(...staff), validate(matSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  const departmentId = resolveDepartmentScope(req, req.body.departmentId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const m = await LearningMaterial.create({ ...req.body, collegeId, departmentId, facultyId: req.user!.id });
  await audit(req, "material.create", "LearningMaterial", String(m._id));
  ok(res, m);
}));
r.delete("/materials/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await LearningMaterial.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  await LearningMaterial.findByIdAndDelete(req.params.id);
  ok(res, { ok: true });
}));

export default r;
