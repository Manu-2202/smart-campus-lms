import express, { Router } from "express";
import path from "node:path";
import { z } from "zod";
import { ApiError, ah, audit, authenticate, ok, paging, staff, validate } from "../lib/http.js";
import {
  requirePermission, requireRole, resolveCollegeScope, resolveDepartmentScope, tenantQuery, verifyResourceOwnership,
} from "../lib/authz.js";
import { Answer, Appeal, Attempt, Exam, Notification, ProctorSession, Question, QTypes, Result, User, mongoose, oid } from "../models.js";
import { finalizeAttempt, sanitizeQuestion, shuffle } from "../services/exam.js";
import { scheduleAutoSubmit } from "../lib/queue.js";
import { emitMonitor } from "../lib/sockets.js";
import { downloadUrl } from "../lib/storage.js";
import { env } from "../env.js";
import { extractQuestionsFromBuffer } from "../services/questionExtractor.js";

const r = Router();
r.use(authenticate);

// ================= question bank =================
const qSchema = z.object({
  collegeId: z.string().optional(),
  departmentId: z.string().optional(),
  bank: z.string().optional(),
  subjectId: z.string().optional(),
  topic: z.string().optional(),
  type: z.enum(QTypes),
  text: z.string().min(1),
  imageKey: z.string().optional(),
  options: z.array(z.object({ id: z.string(), text: z.string(), isCorrect: z.boolean().default(false) })).optional(),
  answers: z.array(z.string()).optional(),
  marks: z.number().positive().default(1),
  difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
  testCases: z.array(z.object({ input: z.string(), expected: z.string(), hidden: z.boolean().default(true), weight: z.number().default(1) })).optional(),
  starterCode: z.record(z.string()).optional(),
  published: z.boolean().default(false),
}).superRefine((q, c) => {
  if (["mcq", "truefalse", "image"].includes(q.type) && (q.options?.filter(o => o.isCorrect).length !== 1)) c.addIssue({ code: "custom", message: "Exactly one correct option required" });
  if (q.type === "multi" && !q.options?.some(o => o.isCorrect)) c.addIssue({ code: "custom", message: "At least one correct option required" });
  if ((q.type === "fill" || q.type === "short") && !q.answers?.length) c.addIssue({ code: "custom", message: "Accepted answers required" });
  if (q.type === "programming" && !q.testCases?.length) c.addIssue({ code: "custom", message: "Test cases required" });
});

r.get("/questions", requireRole(...staff), ah(async (req, res) => {
  const { page, pageSize, skip } = paging(req.query);
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId });
  for (const k of ["bank", "subjectId", "type", "difficulty", "topic"]) if (req.query[k]) q[k] = String(req.query[k]);
  const [items, total] = await Promise.all([Question.find(q).sort({ createdAt: 1, _id: 1 }).skip(skip).limit(pageSize), Question.countDocuments(q)]);
  ok(res, items, { page, pageSize, total });
}));

r.post("/questions", requireRole(...staff), validate(qSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const departmentId = req.body.departmentId ? resolveDepartmentScope(req, req.body.departmentId) : (["hod", "faculty"].includes(req.user!.role) ? req.user!.departmentId : undefined);
  const q = await Question.create({ ...req.body, collegeId, departmentId, createdBy: req.user!.id });
  await audit(req, "question.create", "Question", String(q._id));
  ok(res, q);
}));

r.post("/extract-questions", requireRole(...staff), express.raw({ type: () => true, limit: "25mb" }), ah(async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buf.length) throw new ApiError(400, "INVALID_DOCUMENT", "Invalid document");
  const fileName = path.basename(String(req.query.filename || "questions.txt"));
  try {
    const extracted = await extractQuestionsFromBuffer(buf, fileName);
    if (!extracted.questions.length) {
      throw new ApiError(400, "INVALID_DOCUMENT", "Invalid document");
    }
    ok(res, {
      fileName,
      fileType: extracted.fileType,
      rawTextLength: extracted.rawTextLength,
      extractedCount: extracted.questions.length,
      questions: extracted.questions,
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, "INVALID_DOCUMENT", "Invalid document");
  }
}));

r.post("/questions/bulk", requireRole(...staff), validate(z.object({
  collegeId: z.string().optional(),
  departmentId: z.string().optional(),
  questions: z.array(qSchema).min(1).max(200),
})), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const departmentId = req.body.departmentId
    ? resolveDepartmentScope(req, req.body.departmentId)
    : (["hod", "faculty"].includes(req.user!.role) ? req.user!.departmentId : undefined);
  const docs = await Question.insertMany(
    req.body.questions.map((item: any) => ({
      ...item,
      published: true,
      collegeId,
      departmentId,
      createdBy: req.user!.id,
    }))
  );
  await audit(req, "question.bulk_create", "Question", undefined, { count: docs.length, collegeId });
  ok(res, {
    createdCount: docs.length,
    questions: docs,
    questionIds: docs.map(d => String(d._id)),
  });
}));

r.put("/questions/:id", requireRole(...staff), validate(qSchema), ah(async (req, res) => {
  const existing = await Question.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const used = await Exam.exists({ questions: req.params.id, startTime: { $lte: new Date() }, deletedAt: { $exists: false } });
  if (used) throw new ApiError(409, "IN_USE", "Question belongs to an exam that has started");
  const body = { ...req.body }; delete body.collegeId;
  if (req.user!.role === "hod" || req.user!.role === "faculty") delete body.departmentId;
  const q = await Question.findByIdAndUpdate(req.params.id, body, { new: true });
  await audit(req, "question.update", "Question", req.params.id);
  ok(res, q);
}));

r.patch("/questions/allocate-marks", requireRole(...staff), validate(z.object({
  questionIds: z.array(z.string().min(1)).min(1),
  totalMarks: z.number().positive(),
})), ah(async (req, res) => {
  const uniqueIds = [...new Set(req.body.questionIds as string[])];
  if (uniqueIds.some(id => !mongoose.isValidObjectId(id))) throw new ApiError(400, "INVALID_QUESTION_ID", "Invalid question identifier");
  const docs = await Question.find({ _id: { $in: uniqueIds } });
  if (docs.length !== uniqueIds.length) throw new ApiError(404, "NOT_FOUND", "One or more questions not found");
  for (const doc of docs) verifyResourceOwnership(req.user!, doc);

  const targetTotal = Number(req.body.totalMarks);
  const n = uniqueIds.length;
  const marksById: Record<string, number> = {};
  if (Number.isInteger(targetTotal) && targetTotal >= n) {
    const base = Math.floor(targetTotal / n);
    const rem = targetTotal % n;
    uniqueIds.forEach((id, idx) => { marksById[id] = base + (idx < rem ? 1 : 0); });
  } else {
    const totalUnits = Math.round(targetTotal * 100);
    const base = Math.floor(totalUnits / n);
    const rem = totalUnits % n;
    uniqueIds.forEach((id, idx) => {
      marksById[id] = Math.max(0.01, Number(((base + (idx < rem ? 1 : 0)) / 100).toFixed(2)));
    });
  }

  await Promise.all(uniqueIds.map(id => Question.updateOne({ _id: id }, { $set: { marks: marksById[id] } })));
  const linked = await Exam.find({ questions: { $in: uniqueIds }, deletedAt: { $exists: false } }).select("_id questions");
  for (const ex of linked) {
    const eqs = await Question.find({ _id: { $in: ex.questions } }).select("_id marks");
    const mMap = new Map(eqs.map(x => [String(x._id), x.marks || 0]));
    const examTotal = ex.questions.reduce((s, id) => s + (mMap.get(String(id)) ?? 0), 0);
    await Exam.updateOne({ _id: ex._id }, { $set: { totalMarks: Number(examTotal.toFixed(2)) } });
  }
  await audit(req, "question.allocate_marks", "Question", uniqueIds.join(","), { totalMarks: targetTotal, count: n });
  ok(res, { totalMarks: targetTotal, marksById });
}));

r.patch("/questions/:id/marks", requireRole(...staff), validate(z.object({ marks: z.number().positive() })), ah(async (req, res) => {
  const existing = await Question.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const q = await Question.findByIdAndUpdate(req.params.id, { marks: req.body.marks }, { new: true });
  const linked = await Exam.find({ questions: q!._id, deletedAt: { $exists: false } }).select("_id questions");
  for (const ex of linked) {
    const eqs = await Question.find({ _id: { $in: ex.questions } }).select("_id marks");
    const mMap = new Map(eqs.map(x => [String(x._id), x.marks || 0]));
    const totalMarks = ex.questions.reduce((s, id) => s + (mMap.get(String(id)) ?? 0), 0);
    await Exam.updateOne({ _id: ex._id }, { $set: { totalMarks } });
  }
  await audit(req, "question.update_marks", "Question", req.params.id, { marks: req.body.marks });
  ok(res, q);
}));

r.delete("/questions/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await Question.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing);
  const used = await Exam.exists({ questions: req.params.id, deletedAt: { $exists: false } });
  if (used) throw new ApiError(409, "IN_USE", "Question is used in an active examination");
  await Question.findByIdAndDelete(req.params.id);
  await audit(req, "question.delete", "Question", req.params.id);
  ok(res, { ok: true });
}));

// ================= exams =================
const eSchema = z.object({
  collegeId: z.string().optional(),
  departmentId: z.string().optional(),
  courseId: z.string().optional(),
  subjectId: z.string().optional(),
  title: z.string().min(2),
  description: z.string().optional(),
  mode: z.enum(["examination", "interview"]).default("examination"),
  year: z.number().optional(),
  semester: z.number().optional(),
  startTime: z.coerce.date(),
  endTime: z.coerce.date(),
  durationMin: z.number().int().min(1).optional(),
  totalMarks: z.number().optional(),
  passMarks: z.number().default(0),
  negativeMarking: z.number().min(0).max(1).default(0),
  maxAttempts: z.number().int().min(1).default(1),
  allowBackNavigation: z.boolean().default(true),
  shuffleQuestions: z.boolean().default(false),
  shuffleOptions: z.boolean().default(true),
  questions: z.array(z.string()).default([]),
  eligibleStudents: z.array(z.string()).default([]),
  policy: z.object({
    tabSwitchFinalWarningAt: z.number().default(2),
    tabSwitchTerminateAt: z.number().default(3),
    terminateOnLimit: z.boolean().default(true),
    requireCamera: z.boolean().default(true),
    requireMic: z.boolean().default(true),
    requireScreen: z.boolean().default(false),
    blockClipboard: z.boolean().default(true),
    blockContextMenu: z.boolean().default(true),
    requireSEB: z.boolean().default(false),
  }).default({}),
  published: z.boolean().default(false),
  autoPublishResult: z.boolean().default(false),
}).refine(e => e.endTime > e.startTime, { message: "endTime must be after startTime" });

async function validateStudents(ids: string[], collegeId: string, departmentId?: string, allowCrossCollege = false) {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  if (unique.some(id => !mongoose.isValidObjectId(id))) throw new ApiError(400, "INVALID_USER_ID", "Invalid user ID");
  const q: any = { _id: { $in: unique }, role: "student", deletedAt: { $exists: false } };
  if (!allowCrossCollege) q.collegeId = collegeId;
  if (departmentId) q.departmentId = departmentId;
  const found = await User.find(q).select("_id");
  if (found.length !== unique.length) throw new ApiError(403, "INVALID_STUDENTS", "One or more selected users are outside your college/department scope or not active students");
  return unique;
}

async function notifyAssigned(examTitle: string, collegeId: string, userIds: string[]) {
  if (!userIds.length) return;
  await Notification.insertMany(userIds.map(user => ({
    collegeId, user, title: "Examination assigned", body: `You have been assigned to "${examTitle}".`, type: "exam",
  })));
}

r.post("/", requireRole(...staff), validate(eSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const departmentId = req.body.departmentId ? resolveDepartmentScope(req, req.body.departmentId) : (["hod", "faculty"].includes(req.user!.role) ? req.user!.departmentId : undefined);
  let totalMarks = 0;
  if (req.body.questions.length) {
    const qsDocs = await Question.find({ _id: { $in: req.body.questions }, collegeId }).select("_id marks");
    if (qsDocs.length !== new Set(req.body.questions).size) throw new ApiError(403, "TENANT_FORBIDDEN", "Questions must belong to the same college");
    const mMap = new Map(qsDocs.map(q => [String(q._id), q.marks || 0]));
    totalMarks = (req.body.questions as string[]).reduce((s, id) => s + (mMap.get(String(id)) ?? 0), 0);
  }
  if (totalMarks > 0 && req.body.passMarks > totalMarks) {
    throw new ApiError(400, "BAD_PASS_MARKS", `Pass marks (${req.body.passMarks}) cannot exceed total marks (${totalMarks})`);
  }
  const eligible = await validateStudents(
    req.body.eligibleStudents,
    collegeId,
    ["hod", "faculty"].includes(req.user!.role) ? departmentId : undefined,
    req.user!.role === "super_admin",
  );
  const policy = { ...(req.body.policy ?? {}), requireScreen: false };
  const computedDurationMin = Math.max(1, Math.round((req.body.endTime.getTime() - req.body.startTime.getTime()) / 60000));
  const e = await Exam.create({ ...req.body, durationMin: computedDurationMin, policy, totalMarks, collegeId, departmentId, eligibleStudents: eligible, createdBy: req.user!.id });
  if (e.published && eligible.length) await notifyAssigned(e.title, collegeId, eligible);
  await audit(req, "exam.create", "Exam", String(e._id), { collegeId, departmentId, totalMarks });
  ok(res, e);
}));

r.put("/:id", requireRole(...staff), validate(eSchema), ah(async (req, res) => {
  const ex = await Exam.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, ex);
  if (ex!.startTime <= new Date() && (await Attempt.exists({ exam: ex!._id }))) throw new ApiError(409, "LOCKED", "Exam already has attempts");
  let totalMarks = 0;
  if (req.body.questions.length) {
    const qsDocs = await Question.find({ _id: { $in: req.body.questions }, collegeId: ex!.collegeId }).select("_id marks");
    if (qsDocs.length !== new Set(req.body.questions).size) throw new ApiError(403, "TENANT_FORBIDDEN", "Questions must belong to the same college");
    const mMap = new Map(qsDocs.map(q => [String(q._id), q.marks || 0]));
    totalMarks = (req.body.questions as string[]).reduce((s, id) => s + (mMap.get(String(id)) ?? 0), 0);
  }
  if (totalMarks > 0 && req.body.passMarks > totalMarks) {
    throw new ApiError(400, "BAD_PASS_MARKS", `Pass marks (${req.body.passMarks}) cannot exceed total marks (${totalMarks})`);
  }
  const prev = new Set(ex!.eligibleStudents.map(String));
  const eligible = await validateStudents(
    req.body.eligibleStudents,
    String(ex!.collegeId),
    ["hod", "faculty"].includes(req.user!.role) ? req.user!.departmentId : undefined,
    req.user!.role === "super_admin",
  );
  const computedDurationMin = Math.max(1, Math.round((req.body.endTime.getTime() - req.body.startTime.getTime()) / 60000));
  const body = { ...req.body, durationMin: computedDurationMin, totalMarks, policy: { ...(req.body.policy ?? {}), requireScreen: false } }; delete body.collegeId;
  if (req.user!.role === "hod" || req.user!.role === "faculty") delete body.departmentId;
  Object.assign(ex!, body, { eligibleStudents: eligible });
  await ex!.save();
  if (ex!.published) await notifyAssigned(ex!.title, String(ex!.collegeId), eligible.filter(id => !prev.has(id)));
  await audit(req, "exam.update", "Exam", String(ex!._id));
  ok(res, ex);
}));

const assignSchema = z.object({ userIds: z.array(z.string().min(1)), mode: z.enum(["replace", "add", "remove"]).default("replace") });
r.put("/:id/assign", requireRole(...staff), validate(assignSchema), ah(async (req, res) => {
  const ex = await Exam.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, ex);
  const { userIds, mode } = req.body as z.infer<typeof assignSchema>;
  const deptGuard = ["hod", "faculty"].includes(req.user!.role) ? req.user!.departmentId : undefined;
  const unique = mode === "remove" ? [...new Set(userIds)] : await validateStudents(userIds, String(ex!.collegeId), deptGuard, req.user!.role === "super_admin");
  if (mode === "remove" && unique.some(id => !mongoose.isValidObjectId(id))) throw new ApiError(400, "INVALID_USER_ID", "Invalid user ID");
  const prevIds = ex!.eligibleStudents.map(String), prevSet = new Set(prevIds), targetSet = new Set(unique);
  const nextIds = mode === "replace" ? unique : mode === "add" ? [...new Set([...prevIds, ...unique])] : prevIds.filter(id => !targetSet.has(id));
  const addedIds = nextIds.filter(id => !prevSet.has(id));
  ex!.eligibleStudents = nextIds.map(oid);
  await ex!.save();
  if (ex!.published && addedIds.length) await notifyAssigned(ex!.title, String(ex!.collegeId), addedIds);
  await audit(req, "exam.assign", "Exam", String(ex!._id), { mode, count: nextIds.length });
  ok(res, await Exam.findById(ex!._id).populate("eligibleStudents", "name email rollNo"));
}));

r.patch("/:id/publish", requireRole(...staff), validate(z.object({ published: z.boolean() })), ah(async (req, res) => {
  const existing = await Exam.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing);
  const ex = await Exam.findByIdAndUpdate(req.params.id, { published: req.body.published }, { new: true }).populate("eligibleStudents", "name email rollNo");
  await audit(req, "exam.publish", "Exam", String(ex!._id), { published: req.body.published });
  ok(res, ex);
}));

r.delete("/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await Exam.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing);
  await Exam.findByIdAndUpdate(req.params.id, { deletedAt: new Date(), published: false });
  await audit(req, "exam.delete", "Exam", String(existing!._id));
  ok(res, { ok: true });
}));

r.get("/", requireRole(...staff), ah(async (req, res) => {
  const { page, pageSize, skip } = paging(req.query);
  const q: any = { ...tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId }), deletedAt: { $exists: false } };
  const [items, total] = await Promise.all([
    Exam.find(q).sort({ startTime: -1 }).skip(skip).limit(pageSize).populate("eligibleStudents", "name email rollNo").populate("departmentId", "name code"),
    Exam.countDocuments(q),
  ]);
  ok(res, items, { page, pageSize, total });
}));

r.get("/previous-papers", requireRole(...staff), ah(async (req, res) => {
  const q: any = req.user!.role === "super_admin"
    ? { deletedAt: { $exists: false }, "questions.0": { $exists: true } }
    : { ...tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId }), deletedAt: { $exists: false }, "questions.0": { $exists: true } };
  const items = await Exam.find(q)
    .sort({ createdAt: -1 })
    .limit(100)
    .select("title collegeId totalMarks durationMin questions createdAt")
    .populate("collegeId", "name code");
  ok(res, items);
}));

r.post("/import-questions", requireRole(...staff), validate(z.object({
  sourceExamId: z.string().min(1),
  targetCollegeId: z.string().optional(),
})), ah(async (req, res) => {
  const targetCollegeId = resolveCollegeScope(req, req.body.targetCollegeId);
  if (!targetCollegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "targetCollegeId is required");
  const sourceExam = await Exam.findOne({ _id: req.body.sourceExamId, deletedAt: { $exists: false } }).populate("questions");
  verifyResourceOwnership(req.user!, sourceExam);

  const srcQuestions = (sourceExam!.questions ?? []) as any[];
  const questionIds: string[] = [];
  let clonedCount = 0;
  for (const srcQ of srcQuestions) {
    if (!srcQ) continue;
    if (String(srcQ.collegeId) === String(targetCollegeId)) {
      questionIds.push(String(srcQ._id));
    } else {
      const cloned = await Question.create({
        collegeId: targetCollegeId,
        departmentId: req.user!.role === "hod" || req.user!.role === "faculty" ? req.user!.departmentId : srcQ.departmentId,
        bank: srcQ.bank,
        subjectId: srcQ.subjectId,
        topic: srcQ.topic,
        type: srcQ.type,
        text: srcQ.text,
        imageKey: srcQ.imageKey,
        options: (srcQ.options ?? []).map((o: any) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect })),
        answers: [...(srcQ.answers ?? [])],
        marks: srcQ.marks || 1,
        difficulty: srcQ.difficulty || "medium",
        testCases: (srcQ.testCases ?? []).map((t: any) => ({ input: t.input, expected: t.expected, hidden: t.hidden, weight: t.weight })),
        starterCode: srcQ.starterCode,
        published: !!srcQ.published,
        createdBy: req.user!.id,
      });
      questionIds.push(String(cloned._id));
      clonedCount++;
    }
  }
  await audit(req, "exam.import_questions", "Exam", req.body.sourceExamId, { targetCollegeId, count: questionIds.length, clonedCount });
  ok(res, { questionIds, clonedCount });
}));

// Full question paper view for authorized staff only (includes testCases and starterCode)
r.get("/:id/paper", requireRole(...staff), ah(async (req, res) => {
  const ex = await Exam.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).populate("departmentId", "name code").populate("questions");
  verifyResourceOwnership(req.user!, ex);
  ok(res, ex);
}));

r.get("/available", requirePermission("exam:take"), ah(async (req, res) => {
  const u = await User.findById(req.user!.id).select("collegeId");
  const includeEnded = req.query.includeEnded === "true";
  const exams = await Exam.find({
    published: true,
    deletedAt: { $exists: false },
    ...(includeEnded ? {} : { endTime: { $gt: new Date() } }),
    $or: [
      { eligibleStudents: u!._id },
      ...(u?.collegeId
        ? [{
            collegeId: u.collegeId,
            $or: [{ eligibleStudents: { $size: 0 } }, { eligibleStudents: { $exists: false } }],
          }]
        : []),
    ],
  }).sort({ startTime: includeEnded ? -1 : 1 }).select("title description mode startTime endTime durationMin totalMarks passMarks maxAttempts policy.requireCamera policy.requireMic policy.requireSEB");
  const counts = await Attempt.aggregate([
    { $match: { student: u!._id, exam: { $in: exams.map(e => e._id) } } },
    { $group: {
      _id: "$exam",
      n: { $sum: 1 },
      active: { $max: { $cond: [{ $eq: ["$status", "in_progress"] }, "$_id", null] } },
      terminatedCount: { $sum: { $cond: [{ $or: [{ $eq: ["$status", "terminated"] }, { $eq: ["$mobileDetected", true] }] }, 1, 0] } },
      terminationReason: { $max: "$terminationReason" },
    } },
  ]);
  const cm = new Map(counts.map(c => [String(c._id), c]));
  ok(res, exams.map(e => ({
    ...e.toObject(),
    attemptsUsed: cm.get(String(e._id))?.n ?? 0,
    activeAttemptId: cm.get(String(e._id))?.active ?? null,
    terminated: (cm.get(String(e._id))?.terminatedCount ?? 0) > 0,
    terminationReason: cm.get(String(e._id))?.terminationReason ?? null,
    serverNow: Date.now(),
  })));
}));

r.get("/:id/live", requireRole(...staff), ah(async (req, res) => {
  const ex = await Exam.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, ex);
  const items = await Attempt.find({ exam: ex!._id, collegeId: ex!.collegeId, status: "in_progress" }).populate("student", "name rollNo").select("student startedAt deadlineAt tabSwitches");
  ok(res, items);
}));

// ================= attempts =================
r.post("/:id/start", requirePermission("exam:take"), validate(z.object({ consent: z.boolean().optional() })), ah(async (req, res) => {
  const exam = await Exam.findOne({ _id: req.params.id, published: true, deletedAt: { $exists: false } });
  const explicitStu = req.user!.role === "student" && exam?.eligibleStudents?.some(s => String(s) === req.user!.id);
  if (!explicitStu) verifyResourceOwnership(req.user!, exam, { requireDeptMatch: false });
  if (!exam) throw new ApiError(404, "NOT_FOUND", "Exam not found");
  const now = new Date();
  if (now < exam!.startTime) throw new ApiError(403, "NOT_STARTED", "Exam has not started");
  if (now >= exam!.endTime) throw new ApiError(403, "ENDED", "Exam has ended");

  const stu = await User.findById(req.user!.id).select("collegeId departmentId year");
  const deptMatch = !stu?.departmentId || !exam!.departmentId || String(stu.departmentId) === String(exam!.departmentId);
  const eligible = exam!.eligibleStudents.length
    ? exam!.eligibleStudents.some(s => String(s) === req.user!.id)
    : (String(stu?.collegeId) === String(exam!.collegeId) && deptMatch);
  if (!eligible) throw new ApiError(403, "NOT_ELIGIBLE", "You are not eligible for this exam");
  if (env.ENFORCE_SEB === "true" && exam!.policy!.requireSEB && !/SEB/i.test(req.get("user-agent") ?? "")) throw new ApiError(403, "SEB_REQUIRED", "This exam must be taken in Safe Exam Browser");

  const terminatedBefore = await Attempt.findOne({ exam: exam!._id, student: req.user!.id, $or: [{ status: "terminated" }, { mobileDetected: true }] }).select("terminationReason");
  if (terminatedBefore) throw new ApiError(403, "TERMINATED", terminatedBefore.terminationReason || "Your session was terminated and cannot be re-entered");

  const existing = await Attempt.findOne({ exam: exam!._id, student: req.user!.id, status: "in_progress" });
  if (existing) return ok(res, { attemptId: existing._id, resumed: true });
  if ((exam!.policy!.requireCamera || exam!.policy!.requireMic) && !req.body.consent) throw new ApiError(400, "CONSENT_REQUIRED", "Camera & monitoring consent is required");

  const used = await Attempt.countDocuments({ exam: exam!._id, student: req.user!.id });
  if (used >= exam!.maxAttempts) throw new ApiError(403, "ATTEMPTS_EXHAUSTED", "No attempts remaining");

  const qs = await Question.find({ _id: { $in: exam!.questions }, collegeId: exam!.collegeId }).select("options.id type");
  const validSet = new Set(qs.map(q => String(q._id)));
  let order = exam!.questions.map(id => String(id)).filter(id => validSet.has(id));
  if (exam!.shuffleQuestions) order = shuffle(order);
  const optionOrder: Record<string, string[]> = {};
  for (const q of qs) if (q.options?.length) optionOrder[String(q._id)] = exam!.shuffleOptions && q.type !== "truefalse" ? shuffle(q.options.map(o => o.id!)) : q.options.map(o => o.id!);
  const deadlineAt = exam!.endTime;

  try {
    const a = await Attempt.create({
      collegeId: exam!.collegeId, departmentId: exam!.departmentId ?? stu?.departmentId,
      exam: exam!._id, student: req.user!.id, attemptNo: used + 1, startedAt: now, deadlineAt,
      questionOrder: order, optionOrder, consentAt: req.body.consent ? now : undefined,
      cameraStatus: exam!.policy?.requireCamera ? "active" : "not_required",
      ip: req.ip, userAgent: req.get("user-agent"),
    });
    await ProctorSession.create({
      collegeId: a.collegeId, departmentId: a.departmentId, attempt: a._id, exam: exam!._id, student: req.user!.id,
      mode: exam!.mode ?? "examination",
      cameraActive: !!exam!.policy?.requireCamera, cameraStatus: exam!.policy?.requireCamera ? "active" : "not_required",
      micActive: !!exam!.policy?.requireMic, screenActive: false,
    }).catch(() => {});
    const tenant = { collegeId: String(a.collegeId), departmentId: a.departmentId ? String(a.departmentId) : undefined };
    await scheduleAutoSubmit(String(a._id), deadlineAt, tenant);
    await audit(req, "attempt.start", "Attempt", String(a._id), { exam: String(exam!._id) });
    emitMonitor("attempt:started", { attemptId: String(a._id), exam: String(exam!._id), student: req.user!.id, collegeId: tenant.collegeId }, tenant);
    ok(res, { attemptId: a._id, resumed: false });
  } catch (e: any) {
    if (e?.code === 11000) { const x = await Attempt.findOne({ exam: exam!._id, student: req.user!.id, status: "in_progress" }); if (x) return ok(res, { attemptId: x._id, resumed: true }); }
    throw e;
  }
}));

async function ownAttempt(req: any) {
  const a = await Attempt.findById(req.params.attemptId);
  if (!a) throw new ApiError(404, "NOT_FOUND", "Attempt not found");
  if (req.user.role === "student") {
    if (String(a.student) !== String(req.user.id)) throw new ApiError(403, "FORBIDDEN", "You do not own this attempt");
    return a;
  }
  verifyResourceOwnership(req.user, a, { ownerField: "student", requireDeptMatch: false });
  return a;
}

r.get("/attempts/:attemptId", requirePermission("exam:take"), ah(async (req, res) => {
  let a = await ownAttempt(req);
  const examMeta = await Exam.findById(a.exam).select("title mode startTime endTime durationMin policy allowBackNavigation totalMarks");
  const nowCheck = new Date();
  if (a.status === "in_progress" && ((a.deadlineAt && a.deadlineAt <= nowCheck) || (examMeta?.endTime && examMeta.endTime <= nowCheck))) {
    await finalizeAttempt(String(a._id), "auto_submitted");
    a = (await Attempt.findById(a._id))!;
  }
  const exam = examMeta;
  if (a.status !== "in_progress") {
    const pubRes = await Result.findOne({ attempt: a._id, published: true }).select("_id score maxScore percent grade passed published").lean();
    return ok(res, {
      status: a.status,
      submittedAt: a.submittedAt,
      terminationReason: a.terminationReason,
      mobileDetected: a.mobileDetected,
      serverNow: Date.now(),
      ...(pubRes ? { result: pubRes } : {}),
    });
  }
  const qs = await Question.find({ _id: { $in: a.questionOrder }, collegeId: a.collegeId });
  const qm = new Map(qs.map(q => [String(q._id), q]));
  const questions = await Promise.all(a.questionOrder.map(async id => {
    const q = qm.get(String(id))!; const s: any = sanitizeQuestion(q, (a.optionOrder as any)?.[String(id)]);
    if (q.imageKey) s.imageUrl = await downloadUrl(q.imageKey, 3600);
    return s;
  }));
  const answers = await Answer.find({ attempt: a._id }).select("question value marked seq");
  const stu = await User.findById(a.student).select("name rollNo");
  ok(res, { status: a.status, exam, student: stu, questions, answers, tabSwitches: a.tabSwitches, serverNow: Date.now(), startedAt: a.startedAt, deadlineAt: a.deadlineAt });
}));

r.put("/attempts/:attemptId/answers/:questionId", requirePermission("exam:take"), validate(z.object({ value: z.any().optional(), marked: z.boolean().optional(), seq: z.number().int().min(0) })), ah(async (req, res) => {
  const a = await ownAttempt(req);
  if (a.status !== "in_progress") throw new ApiError(409, "FINAL", "Attempt already submitted");
  const examEnd = await Exam.findById(a.exam).select("endTime").lean();
  const nowDt = new Date();
  if ((a.deadlineAt && a.deadlineAt <= nowDt) || (examEnd?.endTime && examEnd.endTime <= nowDt)) {
    await finalizeAttempt(String(a._id), "auto_submitted");
    throw new ApiError(409, "TIME_UP", "Time is up; your answers were submitted");
  }
  if (!a.questionOrder.some(q => String(q) === req.params.questionId)) throw new ApiError(400, "BAD_QUESTION", "Question not part of this attempt");
  const { value, marked, seq } = req.body;
  const set: any = { seq, collegeId: a.collegeId }; if ("value" in req.body) set.value = value; if (marked !== undefined) set.marked = marked;
  try {
    const r2 = await Answer.updateOne({ attempt: a._id, question: req.params.questionId, seq: { $lt: seq } }, { $set: set });
    if (!r2.matchedCount) await Answer.updateOne({ attempt: a._id, question: req.params.questionId }, { $set: set }, { upsert: true }).then(() => {}, (e) => { if (e?.code !== 11000) throw e; });
  } catch (e: any) { if (e?.code !== 11000) throw e; }
  ok(res, { saved: true, serverNow: Date.now() });
}));

r.post("/attempts/:attemptId/submit", requirePermission("exam:take"), ah(async (req, res) => {
  const a = await ownAttempt(req);
  const { attempt, already, result } = await finalizeAttempt(String(a._id), "submitted");
  const pubRes = result ?? await Result.findOne({ attempt: a._id, published: true }).select("_id score maxScore percent grade passed published").lean();
  ok(res, { status: attempt?.status, already, ...(pubRes ? { result: pubRes } : {}) });
}));

r.post("/attempts/:attemptId/appeal", requirePermission("exam:take"), validate(z.object({ reason: z.string().min(10) })), ah(async (req, res) => {
  const a = await ownAttempt(req);
  const ap = await Appeal.create({ collegeId: a.collegeId, departmentId: a.departmentId, attempt: a._id, student: req.user!.id, reason: req.body.reason });
  await audit(req, "appeal.create", "Appeal", String(ap._id));
  ok(res, ap);
}));

export default r;
