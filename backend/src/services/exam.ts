import crypto from "node:crypto";
import { Answer, Attempt, CodingSubmission, Exam, ProctorSession, Question, Result, User, withTx } from "../models.js";
import { audit } from "../lib/http.js";
import { emitMonitor, emitUser } from "../lib/sockets.js";

export function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}

export const gradeOf = (p: number) => p >= 90 ? "A+" : p >= 80 ? "A" : p >= 70 ? "B+" : p >= 60 ? "B" : p >= 50 ? "C" : p >= 40 ? "D" : "F";
const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** Idempotent finalize with tenant context preservation and transaction support when on replica set. */
export async function finalizeAttempt(
  attemptId: string,
  status: "submitted" | "auto_submitted" | "terminated",
  terminationReason?: string,
  opts?: { mobileDetected?: boolean }
) {
  const claimed = await Attempt.findOneAndUpdate(
    { _id: attemptId, status: "in_progress" },
    {
      status,
      submittedAt: new Date(),
      ...(terminationReason ? { terminationReason } : {}),
      ...(opts?.mobileDetected ? { mobileDetected: true } : {}),
      ...(status === "terminated" ? { cameraStatus: "ended" } : {}),
    },
    { new: true }
  );
  if (!claimed) return { attempt: await Attempt.findById(attemptId), already: true };

  const [exam, student, qs, answers, coding] = await Promise.all([
    Exam.findById(claimed.exam),
    User.findById(claimed.student).select("collegeId departmentId year semester"),
    Question.find({ _id: { $in: claimed.questionOrder } }),
    Answer.find({ attempt: claimed._id }),
    CodingSubmission.find({ attempt: claimed._id }),
  ]);

  const amap = new Map(answers.map(a => [String(a.question), a]));
  const bestCode = new Map<string, number>();
  for (const c of coding) bestCode.set(String(c.question), Math.max(bestCode.get(String(c.question)) ?? 0, c.score ?? 0));

  let score = 0, max = 0, pending = false;
  const neg = exam?.negativeMarking ?? 0;
  const ops: any[] = [];
  for (const q of qs) {
    max += q.marks;
    const a = amap.get(String(q._id));
    const has = a && a.value !== undefined && a.value !== null && a.value !== "" && !(Array.isArray(a.value) && a.value.length === 0);
    let awarded = 0, correct: boolean | null = null;
    if (q.type === "mcq" || q.type === "truefalse" || q.type === "image") {
      if (has) { correct = q.options.find(o => o.isCorrect)?.id === a!.value; awarded = correct ? q.marks : -q.marks * neg; }
    } else if (q.type === "multi") {
      if (has) {
        const want = new Set(q.options.filter(o => o.isCorrect).map(o => o.id)), got = new Set(a!.value as string[]);
        correct = want.size === got.size && [...want].every(x => got.has(x)); awarded = correct ? q.marks : -q.marks * neg;
      }
    } else if (q.type === "fill" || q.type === "short") {
      if (has) { correct = q.answers.some(x => norm(x) === norm(a!.value)); awarded = correct ? q.marks : 0; }
    } else if (q.type === "descriptive") {
      if (has) pending = true;
    } else if (q.type === "programming") {
      const frac = bestCode.get(String(q._id)) ?? 0; awarded = frac * q.marks; correct = frac === 1;
    }
    score += awarded;
    if (a) ops.push({ updateOne: { filter: { _id: a._id }, update: { $set: { correct, awarded } } } });
  }

  score = Math.max(0, Math.round(score * 100) / 100);
  const percent = max ? Math.round((score / max) * 10000) / 100 : 0;
  const collegeId = claimed.collegeId ?? exam?.collegeId ?? student?.collegeId;
  const departmentId = claimed.departmentId ?? exam?.departmentId ?? student?.departmentId;
  const autoPub = !!(exam as any)?.autoPublishResult;

  await withTx(async (session) => {
    const opt = session ? { session } : undefined;
    if (ops.length) await Answer.bulkWrite(ops, opt);
    await Result.updateOne({ attempt: claimed._id }, {
      $setOnInsert: {
        collegeId,
        departmentId,
        attempt: claimed._id,
        exam: claimed.exam,
        student: claimed.student,
        subjectId: exam?.subjectId,
        year: exam?.year ?? student?.year,
        semester: exam?.semester ?? student?.semester,
        score,
        maxScore: max,
        percent,
        grade: gradeOf(percent),
        passed: score >= (exam?.passMarks ?? 0),
        pendingReview: pending,
        published: autoPub,
        ...(autoPub ? { publishedAt: new Date() } : {}),
      },
    }, { upsert: true, ...(opt ?? {}) });
    await ProctorSession.updateOne(
      { attempt: claimed._id },
      {
        status: status === "terminated" ? "flagged" : "ended",
        endedAt: new Date(),
        cameraStatus: "ended",
        ...(terminationReason ? { terminationReason } : {}),
        ...(opts?.mobileDetected ? { mobileDetected: true } : {}),
      },
      opt
    );
  });

  const resultDoc = await Result.findOne({ attempt: claimed._id }).select("_id score maxScore percent grade passed published").lean();
  const tenant = { collegeId: collegeId ? String(collegeId) : undefined, departmentId: departmentId ? String(departmentId) : undefined };
  await audit(null, `attempt.${status}`, "Attempt", String(claimed._id), { score, max, terminationReason, mobileDetected: !!opts?.mobileDetected }, String(claimed.student), tenant);
  if (resultDoc?.published) emitUser(String(claimed.student), "result:published", { exam: String(claimed.exam) });
  emitUser(String(claimed.student), "attempt:final", {
    attemptId: String(claimed._id),
    status,
    terminationReason,
    mobileDetected: !!opts?.mobileDetected,
    ...(resultDoc?.published ? { result: resultDoc } : {}),
  });
  emitMonitor("attempt:final", { attemptId: String(claimed._id), status, terminationReason, mobileDetected: !!opts?.mobileDetected }, tenant);
  return { attempt: claimed, already: false, result: resultDoc?.published ? resultDoc : null };
}

/** Safety net independent of Redis: finalize overdue attempts. */
export function startSweeper() {
  setInterval(async () => {
    try {
      const now = new Date();
      const endedExams = await Exam.find({ endTime: { $lte: now }, deletedAt: { $exists: false } }).select("_id").limit(200);
      const endedIds = endedExams.map(e => e._id);
      const overdue = await Attempt.find({
        status: "in_progress",
        $or: [
          { deadlineAt: { $lte: now } },
          ...(endedIds.length ? [{ exam: { $in: endedIds } }] : []),
        ],
      }).select("_id").limit(200);
      for (const a of overdue) await finalizeAttempt(String(a._id), "auto_submitted");
    } catch (e) { console.error("sweeper", e); }
  }, 5_000).unref();
}

export function sanitizeQuestion(q: any, order?: string[]) {
  let options = (q.options ?? []).map((o: any) => ({ id: o.id, text: o.text }));
  if (order) options = order.map(id => options.find((o: any) => o.id === id)).filter(Boolean);
  return {
    id: String(q._id),
    type: q.type,
    text: q.text,
    imageKey: q.imageKey,
    marks: q.marks,
    options,
    starterCode: q.starterCode ?? {},
    samples: (q.testCases ?? []).filter((t: any) => !t.hidden).map((t: any) => ({ input: t.input, expected: t.expected })),
    totalTestCases: (q.testCases ?? []).length,
  };
}
