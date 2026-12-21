import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../env.js";

export const connection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  lazyConnect: true,
  enableOfflineQueue: false,
  connectTimeout: 500,
  retryStrategy: () => null,
});
connection.on("error", () => {});

let examQ: Queue | null = null, mailQ: Queue | null = null;
const q = (n: string) => new Queue(n, { connection: connection as any });

async function ensureRedis(): Promise<boolean> {
  if (connection.status === "ready") return true;
  try {
    await Promise.race([
      connection.connect(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Redis timeout")), 600)),
    ]);
    return (connection.status as string) === "ready";
  } catch {
    return false;
  }
}

export async function scheduleAutoSubmit(attemptId: string, at: Date, tenant: { collegeId: string; departmentId?: string }) {
  try {
    if (!(await ensureRedis())) { console.warn("Redis unavailable; relying on sweeper for auto-submit"); return; }
    examQ ??= q("exam");
    await examQ.add("auto-submit", { attemptId, collegeId: tenant.collegeId, departmentId: tenant.departmentId }, {
      delay: Math.max(0, at.getTime() - Date.now()),
      jobId: `auto-${attemptId}`,
      removeOnComplete: true,
    });
  } catch { console.warn("Redis unavailable; relying on sweeper for auto-submit"); }
}

export async function enqueueMail(logId: string, tenant: { collegeId: string }): Promise<boolean> {
  if (!(await ensureRedis())) return false;
  mailQ ??= q("mail");
  await mailQ.add("send", { logId, collegeId: tenant.collegeId }, {
    attempts: 5,
    backoff: { type: "exponential", delay: 10_000 },
    removeOnComplete: 1000,
  });
  return true;
}
