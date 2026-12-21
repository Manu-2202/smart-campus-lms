import { Router } from "express";
import argon2 from "argon2";
import { z } from "zod";
import { ApiError, ah, audit, authenticate, ok, validate } from "../lib/http.js";
import { requireRole } from "../lib/authz.js";
import { College, Department, Exam, User } from "../models.js";

const r = Router();
r.use(authenticate);

const colSchema = z.object({
  name: z.string().min(2),
  code: z.string().min(2).max(20).optional(),
  domain: z.string().optional(),
  address: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email().optional().or(z.literal("")),
  password: z.string().min(10, "Password must be at least 10 characters").optional(),
  active: z.boolean().default(true),
});

async function uniqueTutorCode(name: string, requested?: string): Promise<string> {
  const base = (requested?.trim() || name.replace(/[^a-zA-Z0-9]/g, "") || "TUTOR").toUpperCase().slice(0, 12);
  const cleanBase = base.length >= 2 ? base : (base + "T").padEnd(2, "X");
  let candidate = cleanBase;
  let n = 1;
  while (await College.exists({ code: candidate })) {
    n += 1;
    candidate = `${cleanBase.slice(0, 16)}${n}`;
  }
  return candidate;
}

// Own college info for non-super-admin roles
r.get("/me", ah(async (req, res) => {
  if (!req.user!.collegeId) return ok(res, null);
  ok(res, await College.findOne({ _id: req.user!.collegeId, deletedAt: { $exists: false } }));
}));

// Super Admin only: cross-college management
r.get("/", requireRole("super_admin"), ah(async (_req, res) => {
  const cols = await College.find({ deletedAt: { $exists: false } }).sort({ createdAt: -1 });
  const [depts, users, exams] = await Promise.all([
    Department.aggregate([{ $match: { deletedAt: { $exists: false } } }, { $group: { _id: "$collegeId", n: { $sum: 1 } } }]),
    User.aggregate([{ $match: { deletedAt: { $exists: false } } }, { $group: { _id: "$collegeId", n: { $sum: 1 } } }]),
    Exam.aggregate([{ $match: { deletedAt: { $exists: false } } }, { $group: { _id: "$collegeId", n: { $sum: 1 } } }]),
  ]);
  const dm = new Map(depts.map(x => [String(x._id), x.n]));
  const um = new Map(users.map(x => [String(x._id), x.n]));
  const em = new Map(exams.map(x => [String(x._id), x.n]));
  ok(res, cols.map(c => ({
    ...c.toObject(),
    departmentsCount: dm.get(String(c._id)) ?? 0,
    usersCount: um.get(String(c._id)) ?? 0,
    examsCount: em.get(String(c._id)) ?? 0,
  })));
}));

r.post("/", requireRole("super_admin"), validate(colSchema), ah(async (req, res) => {
  const email = req.body.email ? req.body.email.trim().toLowerCase() : "";
  if (req.body.password && !email) {
    throw new ApiError(400, "EMAIL_REQUIRED", "Tutor email is required when creating login credentials");
  }
  if (email && req.body.password && await User.exists({ email, deletedAt: { $exists: false } })) {
    throw new ApiError(409, "DUPLICATE", "An account with this email already exists");
  }
  const code = await uniqueTutorCode(req.body.name, req.body.code);
  const { password: _pw, ...colData } = req.body;
  const c = await College.create({ ...colData, code, email: email || undefined });
  if (email && req.body.password) {
    const adminUser = await User.create({
      collegeId: c._id,
      name: req.body.name.trim(),
      email,
      passwordHash: await argon2.hash(req.body.password, { type: argon2.argon2id }),
      role: "college_admin",
    });
    await audit(req, "college.admin_create", "User", String(adminUser._id), { collegeId: String(c._id), autoCreated: true }, undefined, { collegeId: String(c._id) });
  }
  await audit(req, "college.create", "College", String(c._id), { code: c.code });
  ok(res, c);
}));

r.patch("/:id", requireRole("super_admin"), validate(colSchema.partial()), ah(async (req, res) => {
  const body = { ...req.body, ...(req.body.code ? { code: req.body.code.toUpperCase() } : {}) };
  const c = await College.findOneAndUpdate({ _id: req.params.id, deletedAt: { $exists: false } }, body, { new: true });
  if (!c) throw new ApiError(404, "NOT_FOUND", "College not found");
  await audit(req, "college.update", "College", String(c._id), body);
  ok(res, c);
}));

r.delete("/:id", requireRole("super_admin"), ah(async (req, res) => {
  const c = await College.findOneAndUpdate({ _id: req.params.id, deletedAt: { $exists: false } }, { deletedAt: new Date(), active: false }, { new: true });
  if (!c) throw new ApiError(404, "NOT_FOUND", "College not found");
  await audit(req, "college.delete", "College", String(c._id));
  ok(res, { ok: true });
}));

// Create a College Admin assigned to this college (Super Admin only)
r.post("/:id/admin", requireRole("super_admin"), validate(z.object({
  name: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(10),
  phone: z.string().optional(),
})), ah(async (req, res) => {
  const col = await College.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  if (!col) throw new ApiError(404, "NOT_FOUND", "College not found");
  const u = await User.create({
    collegeId: col._id,
    name: req.body.name,
    email: req.body.email.toLowerCase(),
    passwordHash: await argon2.hash(req.body.password, { type: argon2.argon2id }),
    role: "college_admin",
    phone: req.body.phone,
  });
  await audit(req, "college.admin_create", "User", String(u._id), { collegeId: String(col._id) }, undefined, { collegeId: String(col._id) });
  ok(res, { id: u._id, name: u.name, email: u.email, role: u.role, collegeId: u.collegeId });
}));

export default r;
