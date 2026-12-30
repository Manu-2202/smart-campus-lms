import express from "express";
import fs from "node:fs";
import path from "node:path";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { env } from "./env.js";
import { csrfGuard, errorHandler } from "./lib/http.js";
import auth from "./routes/auth.js";
import colleges from "./routes/colleges.js";
import admin from "./routes/admin.js";
import academics from "./routes/academics.js";
import exams from "./routes/exams.js";
import proctoring from "./routes/proctoring.js";
import compiler from "./routes/compiler.js";
import results from "./routes/results.js";
import videos from "./routes/videos.js";
import placements from "./routes/placements.js";
import interviews from "./routes/interviews.js";
import onlineClasses from "./routes/onlineClasses.js";

const origins = [
  ...env.CLIENT_ORIGIN.split(",").map(s => s.trim().replace(/\/$/, "")).filter(Boolean),
  ...(env.RENDER_EXTERNAL_URL ? [env.RENDER_EXTERNAL_URL.trim().replace(/\/$/, "")] : []),
];

export const app = express();
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cors({ origin: origins.length <= 1 ? (origins[0] || true) : origins, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use("/api", rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false }));
app.get("/api/health", (_req, res) => res.json({ data: { status: "ok" } }));
app.use("/api", csrfGuard);
app.use("/api/auth", auth);
app.use("/api/colleges", colleges);
app.use("/api/admin", admin);
app.use("/api/academics", academics);
app.use("/api/examinations", exams);
app.use("/api/proctoring", proctoring);
app.use("/api/compiler", compiler);
app.use("/api/results", results);
app.use("/api/videos", videos);
app.use("/api/placements", placements);
app.use("/api/interviews", interviews);
app.use("/api/online-classes", onlineClasses);
app.use("/api", (_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } }));

// In production (e.g. Render free single-service deploy), serve built frontend SPA from frontend/dist
const frontendDist = path.resolve(process.cwd(), "..", "frontend", "dist");
if ((env.NODE_ENV === "production" || process.env.SERVE_FRONTEND === "true") && fs.existsSync(path.join(frontendDist, "index.html"))) {
  const sendSpaIndex = (_req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.sendFile(path.join(frontendDist, "index.html"));
  };
  app.use(express.static(frontendDist, {
    setHeaders(res, filePath) {
      if (filePath.endsWith(`${path.sep}index.html`) || filePath.endsWith("/index.html")) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      }
    },
  }));
  app.get("*", sendSpaIndex);
} else {
  app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } }));
}
app.use(errorHandler);
