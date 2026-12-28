import express, { Router } from "express";
import { z } from "zod";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ApiError, ah, audit, authenticate, ok, paging, staff, validate } from "../lib/http.js";
import {
  facultyAssignedSubjectIds, requirePermission, requireRole, resolveCollegeScope, resolveDepartmentScope,
  tenantQuery, verifyResourceOwnership,
} from "../lib/authz.js";
import { FileAsset, LearningProgress, User, Video } from "../models.js";
import { downloadUrl, putObject, storageEnabled, uploadUrl } from "../lib/storage.js";

const r = Router();
r.use(authenticate);

const UPLOAD_DIR = path.resolve(process.cwd(), "uploads", "materials");
const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".zip": "application/zip",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

// Upload file (allowed for staff materials/assignments, and students for assignment submissions)
r.post("/materials/upload", express.raw({ type: () => true, limit: "25mb" }), ah(async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buf.length) throw new ApiError(400, "EMPTY_FILE", "Uploaded file is empty");
  const mod = String(req.query.module || "video_material");
  if (req.user!.role === "student" && mod !== "submission") {
    throw new ApiError(403, "FORBIDDEN", "Only staff can upload class materials");
  }
  const collegeId = req.user!.role === "super_admin"
    ? (req.query.collegeId ? resolveCollegeScope(req, req.query.collegeId) : undefined)
    : resolveCollegeScope(req, req.query.collegeId);
  const departmentId = req.query.departmentId ? resolveDepartmentScope(req, req.query.departmentId) : req.user!.departmentId;
  const rawName = String(req.query.filename || "material.pdf");
  const cleanName = path.basename(rawName).replace(/[^\w.\- ]/g, "_").trim() || "material.pdf";
  const ext = path.extname(cleanName).toLowerCase();
  if (!MIME_BY_EXT[ext]) throw new ApiError(400, "UNSUPPORTED_TYPE", `Unsupported file type '${ext || "unknown"}'`);
  const contentType = MIME_BY_EXT[ext];

  if (storageEnabled) {
    const key = `materials/${collegeId ?? "global"}/${crypto.randomUUID()}-${cleanName.replace(/\s+/g, "_")}`;
    await putObject(key, buf, contentType);
    return ok(res, { name: cleanName, key, url: await downloadUrl(key, 3600) });
  }
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const stored = `${crypto.randomUUID()}-${cleanName.replace(/\s+/g, "_")}`;
  await fs.writeFile(path.join(UPLOAD_DIR, stored), buf);
  await FileAsset.create({
    collegeId,
    departmentId,
    uploadedBy: req.user!.id,
    name: cleanName,
    storedName: stored,
    contentType,
    module: ["video_material", "learning_material", "assignment", "submission", "placement"].includes(mod) ? mod : "video_material",
  });
  const key = `local:${stored}`;
  ok(res, { name: cleanName, key, url: await downloadUrl(key) });
}));

// Tenant-isolated file download: rejects cross-college access
r.get("/materials/file/:name", ah(async (req, res) => {
  const safe = path.basename(String(req.params.name || ""));
  if (!safe || !/^[\w.\-]+$/.test(safe)) throw new ApiError(400, "BAD_NAME", "Invalid filename");
  const asset = await FileAsset.findOne({ storedName: safe });
  if (asset) {
    if (!(asset.module === "placement" && !asset.collegeId)) {
      verifyResourceOwnership(req.user!, asset, { requireDeptMatch: false });
    }
  } else if (req.user!.role !== "super_admin") {
    throw new ApiError(403, "TENANT_FORBIDDEN", "Unauthorized file access");
  }
  const full = path.join(UPLOAD_DIR, safe);
  await fs.access(full).catch(() => { throw new ApiError(404, "NOT_FOUND", "File not found"); });
  const ext = path.extname(safe).toLowerCase();
  res.setHeader("Content-Type", MIME_BY_EXT[ext] ?? "application/octet-stream");
  res.setHeader("Content-Disposition", `inline; filename="${safe.replace(/^[^-]+-/, "")}"`);
  res.sendFile(full);
}));

r.post("/upload-url", requireRole(...staff), validate(z.object({ filename: z.string(), contentType: z.string(), kind: z.enum(["video", "thumbnail", "material"]).default("video"), collegeId: z.string().optional() })), ah(async (req, res) => {
  if (!storageEnabled) throw new ApiError(503, "STORAGE_OFF", "Object storage is not configured (set S3_* variables)");
  const cid = resolveCollegeScope(req, req.body.collegeId) ?? "global";
  const key = `${req.body.kind}s/${cid}/${crypto.randomUUID()}-${req.body.filename.replace(/[^\w.\-]/g, "_")}`;
  ok(res, { key, url: await uploadUrl(key, req.body.contentType) });
}));

const vBase = z.object({
  collegeId: z.string().optional(),
  departmentId: z.string().optional(),
  courseId: z.string().optional(),
  subjectId: z.string().optional(),
  title: z.string().min(2),
  description: z.string().optional(),
  year: z.number().optional(),
  semester: z.number().optional(),
  unit: z.string().optional(),
  storageKey: z.string().optional().default(""),
  thumbnailKey: z.string().optional(),
  durationSec: z.number().optional(),
  published: z.boolean().default(false),
  materials: z.array(z.object({ name: z.string().min(1), key: z.string().min(1) })).default([]),
});
const vSchema = vBase.refine(v => !!v.storageKey.trim() || v.materials.length > 0, { message: "Provide a video URL or at least one PDF/material" });

r.post("/", requireRole(...staff), validate(vSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "collegeId is required");
  const departmentId = req.body.departmentId ? resolveDepartmentScope(req, req.body.departmentId) : (["hod", "faculty"].includes(req.user!.role) ? req.user!.departmentId : undefined);
  if (req.body.subjectId && req.user!.role === "faculty") {
    const ids = await facultyAssignedSubjectIds(req.user!);
    if (ids.length && !ids.includes(req.body.subjectId)) throw new ApiError(403, "FORBIDDEN", "Subject is not assigned to you");
  }
  const v = await Video.create({ ...req.body, collegeId, departmentId, facultyId: req.user!.id });
  await audit(req, "video.create", "Video", String(v._id));
  ok(res, v);
}));

r.patch("/:id", requireRole(...staff), validate(vBase.partial()), ah(async (req, res) => {
  const existing = await Video.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { ownerField: "facultyId", allowDeptStaff: req.user!.role !== "faculty" });
  const body = { ...req.body };
  delete body.collegeId;
  if (req.user!.role === "hod" || req.user!.role === "faculty") delete body.departmentId;
  const v = await Video.findByIdAndUpdate(req.params.id, body, { new: true });
  await audit(req, "video.update", "Video", req.params.id);
  ok(res, v);
}));

r.delete("/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await Video.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { ownerField: "facultyId", allowDeptStaff: req.user!.role !== "faculty" });
  await Video.findByIdAndDelete(req.params.id);
  await audit(req, "video.delete", "Video", req.params.id);
  ok(res, { ok: true });
}));

r.get("/", ah(async (req, res) => {
  const { page, pageSize, skip } = paging(req.query);
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, departmentId: req.query.departmentId, scopeDeptFor: ["hod", "faculty"] });
  if (req.user!.role === "student") {
    const u = await User.findById(req.user!.id).select("departmentId year");
    q.published = true;
    q.$and = [
      { $or: [{ departmentId: null }, { departmentId: { $exists: false } }, ...(u?.departmentId ? [{ departmentId: u.departmentId }] : [])] },
      { $or: [{ year: null }, { year: { $exists: false } }, ...(u?.year != null ? [{ year: u.year }] : [])] },
    ];
  }
  for (const k of ["subjectId", "semester", "unit"]) if (req.query[k]) q[k] = k === "semester" ? Number(req.query[k]) : String(req.query[k]);
  if (req.query.search) q.title = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

  const [items, total] = await Promise.all([Video.find(q).sort({ createdAt: -1 }).skip(skip).limit(pageSize).populate("subjectId", "name code").populate("departmentId", "name code"), Video.countDocuments(q)]);
  const prog = req.user!.role === "student" ? await LearningProgress.find({ studentId: req.user!.id, videoId: { $in: items.map(i => i._id) } }) : [];
  const pm = new Map(prog.map(p => [String(p.videoId), p]));
  ok(res, await Promise.all(items.map(async v => ({
    ...v.toObject(),
    subject: v.subjectId,
    thumbnailUrl: v.thumbnailKey ? await downloadUrl(v.thumbnailKey) : null,
    materials: await Promise.all((v.materials ?? []).map(async m => ({ name: m.name, key: m.key, url: m.key ? await downloadUrl(m.key, 3600) : null }))),
    progress: pm.get(String(v._id)) ?? null,
  }))), { page, pageSize, total });
}));

r.get("/:id/play", ah(async (req, res) => {
  const v = await Video.findById(req.params.id);
  verifyResourceOwnership(req.user!, v, { requireDeptMatch: false });
  if (req.user!.role === "student") {
    const u = await User.findById(req.user!.id).select("departmentId year");
    const deptOk = !v!.departmentId || (!!u?.departmentId && String(v!.departmentId) === String(u.departmentId));
    const yearOk = v!.year == null || (u?.year != null && v!.year === u.year);
    if (!v!.published || !deptOk || !yearOk) throw new ApiError(403, "FORBIDDEN", "Not available for your class");
  } else if (req.user!.role === "hod" || req.user!.role === "faculty") {
    if (v!.departmentId && String(v!.departmentId) !== String(req.user!.departmentId)) {
      throw new ApiError(403, "DEPT_FORBIDDEN", "Cross-department access denied");
    }
  }
  const mats = await Promise.all(v!.materials.map(async m => ({ name: m.name, key: m.key, url: m.key ? await downloadUrl(m.key, 3600) : null })));
  const p = await LearningProgress.findOne({ studentId: req.user!.id, videoId: v!._id });
  ok(res, { url: v!.storageKey ? await downloadUrl(v!.storageKey, 3600) : null, hls: v!.storageKey?.endsWith(".m3u8") ?? false, title: v!.title, materials: mats, resumeAt: p?.lastPosition ?? 0 });
}));

r.put("/:id/progress", requirePermission("video:read"), validate(z.object({ position: z.number().min(0), watchedSec: z.number().min(0).optional(), bookmarked: z.boolean().optional() })), ah(async (req, res) => {
  const v = await Video.findById(req.params.id);
  verifyResourceOwnership(req.user!, v, { requireDeptMatch: false });
  const set: any = { lastPosition: req.body.position, collegeId: v!.collegeId };
  if (req.body.bookmarked !== undefined) set.bookmarked = req.body.bookmarked;
  const done = v!.durationSec ? req.body.position / v!.durationSec > 0.9 : false;
  if (done) set.completed = true;
  const p = await LearningProgress.findOneAndUpdate(
    { studentId: req.user!.id, videoId: v!._id },
    { $set: set, ...(req.body.watchedSec ? { $max: { watchedSec: req.body.watchedSec } } : {}) },
    { upsert: true, new: true }
  );
  ok(res, p);
}));

export default r;
