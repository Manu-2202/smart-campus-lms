import { Worker } from "bullmq";
import mongoose from "mongoose";
import { env } from "./env.js";
import { connection } from "./lib/queue.js";
import { finalizeAttempt } from "./services/exam.js";
import { Announcement, Attempt, EmailLog } from "./models.js";
import { sendMail } from "./lib/mailer.js";
import { render } from "./routes/placements.js";

await mongoose.connect(env.MONGO_URI);
await connection.connect().catch(() => {});

new Worker("exam", async job => {
  const { attemptId, collegeId } = job.data as { attemptId: string; collegeId?: string };
  const attempt = await Attempt.findById(attemptId).select("collegeId");
  if (!attempt || (collegeId && String(attempt.collegeId) !== String(collegeId))) {
    throw new Error("Tenant mismatch in auto-submit job");
  }
  await finalizeAttempt(attemptId, "auto_submitted");
}, { connection: connection as any, concurrency: 20 });

new Worker("mail", async job => {
  const { logId, collegeId } = job.data as { logId: string; collegeId?: string };
  const log = await EmailLog.findById(logId);
  if (!log || log.status === "sent") return;
  if (collegeId && String(log.collegeId) !== String(collegeId)) {
    throw new Error("Tenant mismatch in mail job");
  }
  const ann = await Announcement.findOne({ _id: log.announcement, collegeId: log.collegeId });
  log.attempts += 1;
  try {
    log.status = (await sendMail(log.to!, log.subject!, render(ann))) === "sent" ? "sent" : "skipped_dev";
    log.error = undefined;
    await log.save();
  } catch (e: any) {
    log.status = job.attemptsMade + 1 >= (job.opts.attempts ?? 1) ? "failed" : "retrying";
    log.error = String(e.message).slice(0, 300);
    await log.save();
    throw e;
  }
}, { connection: connection as any, concurrency: 5 });

console.log("workers running");
