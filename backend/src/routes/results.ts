import { Router } from "express";
import { z } from "zod";
import PDFDocument from "pdfkit";
import { ApiError, admins, ah, audit, authenticate, deptLeaders, ok, staff, validate } from "../lib/http.js";
import { requirePermission, requireRole, resolveCollegeScope, resolveDepartmentScope, verifyResourceOwnership } from "../lib/authz.js";
import { Answer, Attempt, Exam, Notification, Question, Result, User, oid } from "../models.js";
import { finalizeAttempt, gradeOf } from "../services/exam.js";
import { emitUser } from "../lib/sockets.js";

const r = Router();
r.use(authenticate);

function filters(req: any) {
  const q = req.query;
  const m: any = {};
  const cid = resolveCollegeScope(req, q.collegeId);
  if (cid) m.collegeId = oid(cid);
  const did = resolveDepartmentScope(req, q.departmentId ?? q.department);
  if (did) m.departmentId = oid(did);
  if (q.exam) m.exam = oid(String(q.exam));
  if (q.subjectId) m.subjectId = oid(String(q.subjectId));
  if (q.year) m.year = Number(q.year);
  if (q.semester) m.semester = Number(q.semester);
  if (q.from || q.to) m.createdAt = { ...(q.from ? { $gte: new Date(String(q.from)) } : {}), ...(q.to ? { $lte: new Date(String(q.to)) } : {}) };
  return m;
}

async function finalizeOverdueAttempts(match: Record<string, unknown>) {
  const overdue = await Attempt.find({ ...match, status: "in_progress", deadlineAt: { $lt: new Date() } }).select("_id").limit(100);
  for (const a of overdue) await finalizeAttempt(String(a._id), "auto_submitted");
}

r.get("/", requireRole(...staff), ah(async (req, res) => {
  const m = filters(req);
  await finalizeOverdueAttempts({ ...(m.collegeId ? { collegeId: m.collegeId } : {}), ...(m.exam ? { exam: m.exam } : {}) });
  if (req.query.exam) {
    const ex = await Exam.findById(req.query.exam);
    verifyResourceOwnership(req.user!, ex, { requireDeptMatch: false });
  }
  const rows = await Result.find(m)
    .sort({ createdAt: -1 })
    .limit(500)
    .populate("student", "name rollNo email")
    .populate("exam", "title startTime endTime totalMarks passMarks")
    .populate("collegeId", "name code");
  ok(res, rows);
}));

r.get("/analytics", requireRole(...staff), ah(async (req, res) => {
  const m = filters(req);
  await finalizeOverdueAttempts({ ...(m.collegeId ? { collegeId: m.collegeId } : {}), ...(m.exam ? { exam: m.exam } : {}) });
  if (req.query.includeDraft !== "true") m.published = true;
  if (req.query.exam) {
    const ex = await Exam.findById(req.query.exam);
    verifyResourceOwnership(req.user!, ex, { requireDeptMatch: false });
  }
  const [summary, grades, hist, trend, dept, subj, board, qstats] = await Promise.all([
    Result.aggregate([{ $match: m }, { $group: { _id: null, participants: { $sum: 1 }, passed: { $sum: { $cond: ["$passed", 1, 0] } }, avg: { $avg: "$percent" }, max: { $max: "$percent" }, min: { $min: "$percent" } } }]),
    Result.aggregate([{ $match: m }, { $group: { _id: "$grade", count: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Result.aggregate([{ $match: m }, { $bucket: { groupBy: "$percent", boundaries: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100.01], default: "other", output: { count: { $sum: 1 } } } }]),
    Result.aggregate([{ $match: m }, { $group: { _id: "$exam", avg: { $avg: "$percent" }, n: { $sum: 1 } } }, { $lookup: { from: "exams", localField: "_id", foreignField: "_id", as: "e" } }, { $unwind: "$e" }, { $project: { title: "$e.title", date: "$e.startTime", avg: { $round: ["$avg", 1] }, n: 1 } }, { $sort: { date: 1 } }]),
    Result.aggregate([{ $match: m }, { $group: { _id: "$departmentId", passed: { $sum: { $cond: ["$passed", 1, 0] } }, failed: { $sum: { $cond: ["$passed", 0, 1] } }, avg: { $avg: "$percent" } } }, { $lookup: { from: "departments", localField: "_id", foreignField: "_id", as: "d" } }, { $project: { name: { $ifNull: [{ $arrayElemAt: ["$d.name", 0] }, "Unassigned"] }, passed: 1, failed: 1, avg: { $round: ["$avg", 1] } } }]),
    Result.aggregate([{ $match: m }, { $group: { _id: "$subjectId", avg: { $avg: "$percent" }, n: { $sum: 1 } } }, { $lookup: { from: "subjects", localField: "_id", foreignField: "_id", as: "s" } }, { $project: { name: { $ifNull: [{ $arrayElemAt: ["$s.name", 0] }, "Unassigned"] }, avg: { $round: ["$avg", 1] }, n: 1 } }]),
    Result.aggregate([{ $match: m }, { $sort: { percent: -1 } }, { $limit: 10 }, { $lookup: { from: "users", localField: "student", foreignField: "_id", as: "u" } }, { $project: { name: { $arrayElemAt: ["$u.name", 0] }, rollNo: { $arrayElemAt: ["$u.rollNo", 0] }, percent: 1, grade: 1, score: 1, maxScore: 1 } }]),
    req.query.exam ? Answer.aggregate([{ $lookup: { from: "attempts", localField: "attempt", foreignField: "_id", as: "a" } }, { $unwind: "$a" }, { $match: { "a.exam": oid(String(req.query.exam)), ...(m.collegeId ? { "a.collegeId": m.collegeId } : {}), correct: { $ne: null } } }, { $group: { _id: "$question", attempts: { $sum: 1 }, correct: { $sum: { $cond: ["$correct", 1, 0] } } } }, { $lookup: { from: "questions", localField: "_id", foreignField: "_id", as: "q" } }, { $project: { text: { $substrCP: [{ $arrayElemAt: ["$q.text", 0] }, 0, 80] }, difficulty: { $arrayElemAt: ["$q.difficulty", 0] }, attempts: 1, correctPct: { $round: [{ $multiply: [{ $divide: ["$correct", "$attempts"] }, 100] }, 1] } } }, { $sort: { correctPct: 1 } }]) : Promise.resolve([]),
  ]);
  const s = summary[0] ?? { participants: 0, passed: 0, avg: 0, max: 0, min: 0 };
  ok(res, {
    summary: { participants: s.participants, passed: s.passed, failed: s.participants - s.passed, passPct: s.participants ? Math.round((s.passed / s.participants) * 1000) / 10 : 0, avg: Math.round((s.avg ?? 0) * 10) / 10, max: s.max ?? 0, min: s.min ?? 0 },
    grades: grades.map(g => ({ grade: g._id, count: g.count })),
    histogram: hist.filter(h => h._id !== "other").map(h => ({ range: `${h._id}-${Math.min(h._id + 10, 100)}`, count: h.count })),
    trend, departments: dept, subjects: subj, leaderboard: board, questions: qstats,
  });
}));

r.get("/me/analytics", requirePermission("analytics:self"), ah(async (req, res) => {
  await finalizeOverdueAttempts({ student: oid(req.user!.id) });
  const rawMine = await Result.find({ student: req.user!.id, published: true }).sort({ createdAt: 1 }).populate("exam", "title startTime").populate("subjectId", "name");
  const mine = rawMine.filter(x => !!x.exam);
  const examIds = mine.map(x => (x.exam as any)._id);
  const classAvg = await Result.aggregate([{ $match: { exam: { $in: examIds }, published: true } }, { $group: { _id: "$exam", avg: { $avg: "$percent" }, n: { $sum: 1 } } }]);
  const avgMap = new Map(classAvg.map(c => [String(c._id), Math.round(c.avg * 10) / 10]));
  const ranks = await Promise.all(mine.map(x => Result.countDocuments({ exam: (x.exam as any)._id, published: true, percent: { $gt: x.percent } }).then(n => n + 1)));
  const exams = mine.map((x, i) => ({ resultId: x._id, exam: (x.exam as any).title, date: (x.exam as any).startTime, subject: (x.subjectId as any)?.name ?? "General", score: x.score ?? 0, maxScore: x.maxScore ?? 0, percent: x.percent ?? 0, grade: x.grade, passed: x.passed, classAvg: avgMap.get(String((x.exam as any)._id)) ?? 0, rank: ranks[i] }));
  const bySubject = new Map<string, number[]>(); for (const e of exams) bySubject.set(e.subject, [...(bySubject.get(e.subject) ?? []), e.percent]);
  const subjects = [...bySubject].map(([name, v]) => ({ name, avg: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 })).sort((a, b) => b.avg - a.avg);
  ok(res, {
    exams, subjects, strongest: subjects[0] ?? null, weakest: subjects.at(-1) ?? null,
    average: exams.length ? Math.round((exams.reduce((s, e) => s + e.percent, 0) / exams.length) * 10) / 10 : 0,
    improvement: exams.length > 1 ? Math.round((exams.at(-1)!.percent - exams[0].percent) * 10) / 10 : 0,
    passed: exams.filter(e => e.passed).length, failed: exams.filter(e => !e.passed).length,
  });
}));

r.get("/lookup", requireRole(...deptLeaders), ah(async (req, res) => {
  const examId = String(req.query.examId || "");
  const studentId = String(req.query.studentId || "");
  if (!examId || !studentId) throw new ApiError(400, "BAD_QUERY", "examId and studentId are required");
  const [ex, stu] = await Promise.all([Exam.findById(examId), User.findById(studentId).select("collegeId name")]);
  if (!ex || !stu) throw new ApiError(404, "NOT_FOUND", "Exam or student not found");
  verifyResourceOwnership(req.user!, ex, { requireDeptMatch: false });
  if (String(stu.collegeId) !== String(ex.collegeId)) return ok(res, { wrongCollege: true, attemptStatus: "wrong_college", score: 0, maxScore: 100 });

  const overdue = await Attempt.find({ exam: ex._id, student: stu._id, status: "in_progress", deadlineAt: { $lt: new Date() } }).select("_id");
  for (const a of overdue) await finalizeAttempt(String(a._id), "auto_submitted");

  const [existing, attempt, qs] = await Promise.all([
    Result.findOne({ exam: ex._id, student: stu._id }).sort({ createdAt: -1 }),
    Attempt.findOne({ exam: ex._id, student: stu._id }).sort({ attemptNo: -1 }),
    Question.find({ _id: { $in: ex.questions } }).select("marks"),
  ]);
  const examMax = qs.reduce((s, q) => s + (q.marks || 0), 0) || ex.totalMarks || 100;
  ok(res, {
    resultId: existing ? String(existing._id) : null,
    score: existing?.score ?? 0,
    maxScore: existing?.maxScore ?? examMax,
    percent: existing?.percent ?? 0,
    passed: existing?.passed ?? false,
    published: !!existing?.published,
    pendingReview: !!existing?.pendingReview,
    attemptStatus: attempt?.status ?? "not_attempted",
    submittedAt: attempt?.submittedAt ?? null,
  });
}));

r.get("/exam/:examId", requireRole(...staff), ah(async (req, res) => {
  const ex = await Exam.findById(req.params.examId).populate("collegeId", "name code");
  verifyResourceOwnership(req.user!, ex, { requireDeptMatch: false });
  await finalizeOverdueAttempts({ exam: ex!._id });

  const [existingResults, attempts, qs] = await Promise.all([
    Result.find({ exam: ex!._id })
      .populate({ path: "student", select: "name rollNo email collegeId", populate: { path: "collegeId", select: "name code" } })
      .populate("exam", "title")
      .populate("collegeId", "name code")
      .sort({ percent: -1 }),
    Attempt.find({ exam: ex!._id }).sort({ attemptNo: -1 }).select("student status submittedAt"),
    Question.find({ _id: { $in: ex!.questions } }).select("marks"),
  ]);

  const examMax = qs.reduce((s, q) => s + (q.marks || 0), 0) || ex!.totalMarks || 100;
  const attemptMap = new Map<string, any>();
  for (const a of attempts) {
    const sid = String(a.student);
    if (!attemptMap.has(sid)) attemptMap.set(sid, a);
  }

  const seenStudentIds = new Set<string>();
  const rows: any[] = existingResults.map(rDoc => {
    const obj: any = rDoc.toObject();
    const stuObj = obj.student as any;
    const sid = String(stuObj?._id ?? obj.student ?? "");
    seenStudentIds.add(sid);
    obj.hasResult = true;
    obj.attemptStatus = attemptMap.get(sid)?.status ?? "submitted";
    obj.tutor = stuObj?.collegeId ?? obj.collegeId;
    return obj;
  });

  const eligibleFilter: any = ex!.eligibleStudents?.length
    ? { _id: { $in: ex!.eligibleStudents }, deletedAt: { $exists: false } }
    : { collegeId: (ex!.collegeId as any)?._id ?? ex!.collegeId, role: "student", active: true, deletedAt: { $exists: false } };

  const eligibleStudents = await User.find(eligibleFilter)
    .select("name rollNo email collegeId")
    .populate("collegeId", "name code")
    .sort({ name: 1 });

  for (const stu of eligibleStudents) {
    const sid = String(stu._id);
    if (seenStudentIds.has(sid)) continue;
    seenStudentIds.add(sid);
    const att = attemptMap.get(sid);
    rows.push({
      _id: `pending:${sid}`,
      hasResult: false,
      student: stu,
      exam: { _id: ex!._id, title: ex!.title },
      collegeId: (stu as any).collegeId ?? ex!.collegeId,
      tutor: (stu as any).collegeId ?? ex!.collegeId,
      score: 0,
      maxScore: examMax,
      percent: 0,
      grade: "-",
      passed: false,
      published: false,
      attemptStatus: att?.status ?? "not_attempted",
    });
  }

  ok(res, rows);
}));

r.post("/", requireRole(...deptLeaders), validate(z.object({ examId: z.string(), studentId: z.string(), score: z.number().min(0), maxScore: z.number().positive(), published: z.boolean().default(false), reason: z.string().optional() })), ah(async (req, res) => {
  const { examId, studentId, score, maxScore, published, reason } = req.body;
  const [ex, stu] = await Promise.all([Exam.findById(examId), User.findById(studentId)]);
  if (!ex || !stu) throw new ApiError(404, "NOT_FOUND", "Exam or student not found");
  verifyResourceOwnership(req.user!, ex, { requireDeptMatch: false });
  if (String(stu.collegeId) !== String(ex.collegeId)) throw new ApiError(400, "COLLEGE_MISMATCH", "You selected an examination from one college, but the chosen student belongs to another college.");

  const pct = Math.min(100, Math.round((score / maxScore) * 10000) / 100);
  const existing = await Result.findOne({ exam: ex._id, student: stu._id }).sort({ createdAt: -1 });
  if (existing) {
    const old = existing.score ?? 0;
    existing.score = Math.min(maxScore, score);
    existing.maxScore = maxScore;
    existing.percent = Math.min(100, Math.round((existing.score / maxScore) * 10000) / 100);
    existing.grade = gradeOf(existing.percent);
    existing.passed = existing.score >= (ex.passMarks ?? 0);
    existing.pendingReview = false;
    existing.published = published;
    if (published) existing.publishedAt = new Date();
    if (reason || old !== existing.score) {
      existing.revisions.push({ by: req.user!.id as any, at: new Date(), oldScore: old, newScore: existing.score, reason: reason || "Admin publish" });
    }
    await existing.save();
    await audit(req, "result.publish_one", "Result", String(existing._id), { score: existing.score, published });
    return ok(res, await Result.findById(existing._id).populate("student", "name rollNo email"));
  }

  const last = await Attempt.findOne({ exam: ex._id, student: stu._id }).sort({ attemptNo: -1 });
  const a = await Attempt.create({ collegeId: ex.collegeId, departmentId: ex.departmentId ?? stu.departmentId, exam: ex._id, student: stu._id, attemptNo: (last?.attemptNo ?? 0) + 1, status: "submitted", startedAt: new Date(), submittedAt: new Date(), deadlineAt: new Date() });
  const x = await Result.create({
    collegeId: ex.collegeId, departmentId: stu.departmentId ?? ex.departmentId, attempt: a._id, exam: ex._id, student: stu._id,
    subjectId: ex.subjectId, year: stu.year ?? ex.year, semester: stu.semester ?? ex.semester,
    score: Math.min(maxScore, score), maxScore, percent: pct, grade: gradeOf(pct), passed: Math.min(maxScore, score) >= (ex.passMarks ?? 0), published, ...(published ? { publishedAt: new Date() } : {}),
    revisions: reason ? [{ by: req.user!.id as any, at: new Date(), oldScore: 0, newScore: score, reason }] : [],
  });
  await audit(req, "result.create", "Result", String(x._id));
  ok(res, await Result.findById(x._id).populate("student", "name rollNo email"));
}));

r.patch("/:id", requireRole(...deptLeaders), validate(z.object({ score: z.number().min(0).optional(), maxScore: z.number().positive().optional(), published: z.boolean().optional(), reason: z.string().optional() })), ah(async (req, res) => {
  const x = await Result.findById(req.params.id);
  verifyResourceOwnership(req.user!, x);
  const old = x!.score ?? 0;
  if (req.body.maxScore !== undefined) x!.maxScore = req.body.maxScore;
  if (req.body.score !== undefined) x!.score = Math.min(x!.maxScore!, req.body.score);
  if (req.body.score !== undefined || req.body.maxScore !== undefined) {
    x!.percent = Math.round(((x!.score ?? 0) / x!.maxScore!) * 10000) / 100;
    x!.grade = gradeOf(x!.percent);
    const ex = await Exam.findById(x!.exam);
    x!.passed = (x!.score ?? 0) >= (ex?.passMarks ?? 0);
    x!.pendingReview = false;
    x!.revisions.push({ by: req.user!.id as any, at: new Date(), oldScore: old, newScore: x!.score!, reason: req.body.reason || "Admin update" });
  }
  if (req.body.published !== undefined) { x!.published = req.body.published; if (req.body.published) x!.publishedAt = new Date(); }
  await x!.save();
  await audit(req, "result.update", "Result", String(x!._id), req.body);
  ok(res, await Result.findById(x!._id).populate("student", "name rollNo email"));
}));

r.delete("/:id", requireRole(...admins), ah(async (req, res) => {
  const x = await Result.findById(req.params.id);
  verifyResourceOwnership(req.user!, x);
  await Result.findByIdAndDelete(req.params.id);
  await audit(req, "result.delete", "Result", req.params.id);
  ok(res, { ok: true });
}));

r.post("/:id/evaluate", requireRole(...staff), validate(z.object({ marks: z.number().min(0), reason: z.string().min(3) })), ah(async (req, res) => {
  const x = await Result.findById(req.params.id);
  verifyResourceOwnership(req.user!, x);
  const old = x!.score!; const nu = Math.min(x!.maxScore!, old + req.body.marks);
  x!.revisions.push({ by: req.user!.id as any, at: new Date(), oldScore: old, newScore: nu, reason: req.body.reason });
  x!.score = nu; x!.percent = Math.round((nu / x!.maxScore!) * 10000) / 100; x!.grade = gradeOf(x!.percent);
  const ex = await Exam.findById(x!.exam); x!.passed = nu >= (ex?.passMarks ?? 0); x!.pendingReview = false; await x!.save();
  await audit(req, "result.evaluate", "Result", String(x!._id), { old, nu });
  ok(res, x);
}));

r.post("/exam/:examId/publish", requireRole(...deptLeaders), validate(z.object({ force: z.boolean().default(false) })), ah(async (req, res) => {
  const ex = await Exam.findById(req.params.examId);
  verifyResourceOwnership(req.user!, ex, { requireDeptMatch: false });
  const overdue = await Attempt.find({ exam: ex!._id, status: "in_progress", deadlineAt: { $lt: new Date() } }).select("_id");
  for (const a of overdue) await finalizeAttempt(String(a._id), "auto_submitted");
  const pending = await Result.countDocuments({ exam: ex!._id, pendingReview: true });
  if (pending && !req.body.force) throw new ApiError(409, "PENDING_REVIEW", `${pending} results still need descriptive-answer evaluation`);
  const rs = await Result.find({ exam: ex!._id, published: false });
  if (rs.length) {
    await Result.updateMany({ _id: { $in: rs.map(x => x._id) } }, { published: true, publishedAt: new Date() });
    await Notification.insertMany(rs.map(x => ({ collegeId: x.collegeId ?? ex!.collegeId, user: x.student, title: "Result published", body: `Your result for ${ex!.title} is available.`, type: "result" })));
    rs.forEach(x => emitUser(String(x.student), "result:published", { exam: String(ex!._id) }));
  }
  const total = await Result.countDocuments({ exam: ex!._id });
  await audit(req, "result.publish", "Exam", req.params.examId, { count: rs.length, total });
  ok(res, { published: rs.length, alreadyPublished: total - rs.length, total });
}));

r.post("/exam/:examId/unpublish", requireRole(...deptLeaders), ah(async (req, res) => {
  const ex = await Exam.findById(req.params.examId);
  verifyResourceOwnership(req.user!, ex, { requireDeptMatch: false });
  await Result.updateMany({ exam: ex!._id }, { published: false });
  await audit(req, "result.unpublish", "Exam", req.params.examId);
  ok(res, { ok: true });
}));

r.get("/:id/report.pdf", ah(async (req, res) => {
  const x = await Result.findById(req.params.id).populate("exam", "title startTime").populate("student", "name rollNo email").populate("subjectId", "name");
  if (!x) throw new ApiError(404, "NOT_FOUND", "Result not found");
  if (req.user!.role === "student") {
    if (String((x.student as any)?._id ?? x.student) !== String(req.user!.id)) throw new ApiError(403, "FORBIDDEN", "You do not own this result");
    if (!x.published) throw new ApiError(404, "NOT_FOUND", "Result not found");
  } else {
    verifyResourceOwnership(req.user!, x, { ownerField: "student", allowDeptStaff: true });
  }
  const rank = (await Result.countDocuments({ collegeId: x!.collegeId, exam: (x!.exam as any)._id, published: true, percent: { $gt: x!.percent } })) + 1;
  res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", `attachment; filename="result-${x!._id}.pdf"`);
  const d = new PDFDocument({ margin: 50 }); d.pipe(res);
  d.fontSize(22).fillColor("#0b2a5b").text("Smart Campus LMS", { align: "center" }).fontSize(14).fillColor("#333").text("Examination Result Report", { align: "center" }).moveDown(2);
  const row = (k: string, v: string) => d.fontSize(12).fillColor("#555").text(k, { continued: true }).fillColor("#000").text(`   ${v}`);
  row("Student:", (x!.student as any).name); row("Roll No:", (x!.student as any).rollNo ?? "-"); row("Exam:", (x!.exam as any).title); row("Subject:", (x!.subjectId as any)?.name ?? "-");
  row("Score:", `${x!.score} / ${x!.maxScore}`); row("Percentage:", `${x!.percent}%`); row("Grade:", x!.grade!); row("Status:", x!.passed ? "PASS" : "FAIL"); row("Rank:", String(rank));
  d.moveDown(2).fontSize(9).fillColor("#888").text(`Generated ${new Date().toISOString()}${x!.published ? "" : " — DRAFT (unpublished)"}`);
  d.end();
}));

export default r;
