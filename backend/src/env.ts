import "dotenv/config";
import { z } from "zod";
const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(4000),
  MONGO_URI: z.string().min(1),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 chars"),
  CLIENT_ORIGIN: z.string().default("http://localhost:5173"),
  RENDER_EXTERNAL_URL: z.string().optional(),
  AI_SERVICE_URL: z.string().default("http://localhost:8001"),
  AI_SERVICE_TOKEN: z.string().default(""),
  JUDGE0_URL: z.string().default("http://localhost:2358"),
  JUDGE0_TOKEN: z.string().default(""),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().optional(),
  S3_KEY: z.string().optional(),
  S3_SECRET: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z.string().optional(),
  MAIL_FROM: z.string().default("Smart Campus <no-reply@example.com>"),
  SEED_ADMIN_EMAIL: z.string().optional(),
  SEED_ADMIN_PASSWORD: z.string().optional(),
  SEED_DEMO: z.string().optional(),
  ENFORCE_SEB: z.string().optional(),
});
export const env = schema.parse(process.env);
export const isProd = env.NODE_ENV === "production";
