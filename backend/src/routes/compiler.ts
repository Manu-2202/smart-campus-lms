import { Router } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { ApiError, ah, audit, authenticate, ok, validate } from "../lib/http.js";
import { requirePermission, requireRole, verifyResourceOwnership } from "../lib/authz.js";
import { Attempt, CodingSubmission, Question } from "../models.js";
import { LANGS, normalize, runJudge0 } from "../services/judge0.js";

const r = Router();
r.use(authenticate, requireRole("student", "faculty", "hod", "college_admin", "super_admin"));
r.use(rateLimit({ windowMs: 60_000, limit: 100, keyGenerator: (req) => req.user?.id ?? req.ip ?? "x" }));
const lang = z.enum(Object.keys(LANGS) as [string, ...string[]]);

r.post("/run", validate(z.object({ language: lang, source: z.string().max(65_536), stdin: z.string().max(10_000).default("") })), ah(async (req, res) => {
  ok(res, await runJudge0(req.body.language, req.body.source, req.body.stdin));
}));

r.post("/submit", requirePermission("exam:take"), validate(z.object({ attemptId: z.string(), questionId: z.string(), language: lang, source: z.string().max(65_536) })), ah(async (req, res) => {
  const a = await Attempt.findById(req.body.attemptId);
  verifyResourceOwnership(req.user!, a, { ownerField: "student", requireDeptMatch: false });
  if (a!.status !== "in_progress" || a!.deadlineAt! < new Date()) throw new ApiError(409, "FINAL", "Attempt is no longer active");
  if (!a!.questionOrder.some(q => String(q) === req.body.questionId)) throw new ApiError(400, "BAD_QUESTION", "Question not in attempt");
  const q = await Question.findOne({ _id: req.body.questionId, collegeId: a!.collegeId });
  if (!q || q.type !== "programming") throw new ApiError(400, "BAD_QUESTION", "Not a programming question");

  const totalW = q.testCases.reduce((s, t) => s + (t.weight || 1), 0) || 1;
  let got = 0, passed = 0, maxTime = 0, maxMem = 0; const results: any[] = []; let status = "Accepted";
  for (const [i, t] of q.testCases.entries()) {
    const out = await runJudge0(req.body.language, req.body.source, t.input ?? "");
    maxTime = Math.max(maxTime, out.timeMs); maxMem = Math.max(maxMem, out.memoryKb);
    const good = out.statusId === 3 && normalize(out.stdout) === normalize(t.expected ?? "");
    if (good) { got += t.weight || 1; passed++; } else if (status === "Accepted") status = out.statusId === 3 ? "Wrong Answer" : out.status;
    results.push({ index: i + 1, hidden: t.hidden, passed: good, status: out.status, timeMs: out.timeMs, memoryKb: out.memoryKb, ...(t.hidden ? {} : { expected: t.expected, actual: out.stdout.slice(0, 500), error: (out.stderr || out.compileOutput).slice(0, 500) }) });
    if (out.statusId === 6) break;
  }
  const score = got / totalW;
  await CodingSubmission.create({
    collegeId: a!.collegeId, attempt: a!._id, question: q._id, student: req.user!.id,
    language: req.body.language, source: req.body.source, passed, total: q.testCases.length, score, timeMs: maxTime, memoryKb: maxMem, results, status,
  });
  await audit(req, "code.submit", "Question", String(q._id), { passed, total: q.testCases.length });
  ok(res, { status, passed, total: q.testCases.length, scorePercent: Math.round(score * 100), timeMs: maxTime, memoryKb: maxMem, results });
}));

export default r;
