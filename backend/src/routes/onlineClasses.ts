import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { env } from "../env.js";
import { ApiError, ah, audit, authenticate, ok, staff, validate } from "../lib/http.js";
import { requireRole, resolveCollegeScope, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { College, EmailLog, Notification, OnlineClass, User } from "../models.js";
import { mailProvider, sendMail } from "../lib/mailer.js";
import { emitCollege } from "../lib/sockets.js";

const r = Router();
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

r.use(authenticate);

const classSchema = z.object({
  collegeId: z.string().optional(),
  title: z.string().min(2, "Class title is required"),
  description: z.string().max(1500).optional(),
  meetUrl: z.string().trim().optional().refine(v => !v || /^https?:\/\/.+/i.test(v), "URL must start with http:// or https://"),
  scheduledAt: z.coerce.date(),
  durationMin: z.coerce.number().int().min(5).max(480).default(60),
  assignedUsers: z.array(z.string()).default([]),
  notifyUsers: z.boolean().default(true),
  status: z.enum(["scheduled", "live", "completed", "cancelled"]).optional(),
});

r.get("/", ah(async (req, res) => {
  const u = req.user!;
  const q: any = tenantQuery(req, { collegeId: req.query.collegeId, scopeDeptFor: [] });
  if (u.role === "student") {
    q.status = { $ne: "cancelled" };
    q.$or = [{ assignedUsers: u.id }, { assignedUsers: { $size: 0 } }];
  }
  const items = await OnlineClass.find(q)
    .sort({ scheduledAt: -1 })
    .limit(100)
    .populate("collegeId", "name code")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  ok(res, items);
}));

r.get("/:id", ah(async (req, res) => {
  const oc = await OnlineClass.findById(req.params.id)
    .populate("collegeId", "name code")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  if (!oc) throw new ApiError(404, "NOT_FOUND", "Online class not found");
  const u = req.user!;
  if (u.role !== "super_admin" && String((oc.collegeId as any)?._id ?? oc.collegeId) !== String(u.collegeId)) {
    throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-tutor access denied");
  }
  if (u.role === "student" && oc.assignedUsers?.length && !oc.assignedUsers.some((x: any) => String(x._id ?? x) === u.id)) {
    throw new ApiError(403, "FORBIDDEN", "You are not assigned to this online class");
  }
  ok(res, oc);
}));

r.post("/", requireRole(...staff), validate(classSchema), ah(async (req, res) => {
  const sa = req.user!.role === "super_admin";
  const scopedCollegeId = sa
    ? (req.body.collegeId ? resolveCollegeScope(req, req.body.collegeId) : undefined)
    : resolveCollegeScope(req, req.body.collegeId);
  if (!sa && !scopedCollegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "Select a tutor for this online class");

  const { title, description, meetUrl, scheduledAt, durationMin, assignedUsers, notifyUsers } = req.body;

  // Group assignments cleanly per collegeId so multi-tutor selection by Super Admin keeps strict tenant boundaries
  let groups: { cid: string; users: any[]; specificIds: any[] }[] = [];

  if (assignedUsers.length) {
    const uq: any = {
      _id: { $in: assignedUsers },
      role: "student",
      active: true,
      deletedAt: { $exists: false },
    };
    if (scopedCollegeId) uq.collegeId = scopedCollegeId;
    const found = await User.find(uq).select("_id name email collegeId");
    if (found.length !== assignedUsers.length) {
      throw new ApiError(400, "BAD_USERS", "One or more selected users are invalid or do not belong to the target tutor");
    }
    const byCol = new Map<string, any[]>();
    for (const u of found) {
      const k = String(u.collegeId ?? scopedCollegeId ?? "");
      if (!k) continue;
      byCol.set(k, [...(byCol.get(k) ?? []), u]);
    }
    groups = [...byCol.entries()].map(([cid, users]) => ({
      cid,
      users,
      specificIds: users.map(x => x._id),
    }));
  } else if (scopedCollegeId) {
    const users = await User.find({
      collegeId: scopedCollegeId,
      role: "student",
      active: true,
      deletedAt: { $exists: false },
    }).select("_id name email collegeId");
    groups = [{ cid: scopedCollegeId, users, specificIds: [] }];
  } else {
    const activeCols = await College.find({ active: true, deletedAt: { $exists: false } }).select("_id");
    for (const col of activeCols) {
      const cid = String(col._id);
      const users = await User.find({ collegeId: cid, role: "student", active: true, deletedAt: { $exists: false } }).select("_id name email collegeId");
      groups.push({ cid, users, specificIds: [] });
    }
  }

  if (!groups.length) throw new ApiError(400, "NO_TUTOR", "No active tutor found for this online class");

  let firstCreated: any = null;
  let totalRecipients = 0;
  let emailSent = 0;
  let emailSkipped = 0;
  let emailFailed = 0;
  const whenText = new Date(scheduledAt).toLocaleString();
  const baseOrigin = (req.get("origin") || env.RENDER_EXTERNAL_URL || env.CLIENT_ORIGIN.split(",")[0] || "http://localhost:5173").trim().replace(/\/$/, "");

  for (const g of groups) {
    const roomCode = crypto.randomBytes(4).toString("hex").toUpperCase();
    const oc = await OnlineClass.create({
      collegeId: g.cid,
      departmentId: req.user!.departmentId,
      title: title.trim(),
      description: description?.trim() || undefined,
      meetUrl: meetUrl?.trim() || "",
      roomCode,
      scheduledAt,
      durationMin,
      assignedUsers: g.specificIds,
      status: "scheduled",
      createdBy: req.user!.id,
      notifySentCount: notifyUsers ? g.users.length : 0,
    });
    const joinLink = meetUrl?.trim() || `${baseOrigin}/class/${String(oc._id)}`;
    if (!meetUrl?.trim()) {
      oc.meetUrl = joinLink;
      await oc.save();
    }
    if (!firstCreated) firstCreated = oc;
    totalRecipients += g.users.length;

    if (notifyUsers && g.users.length) {
      await Notification.insertMany(g.users.map(u => ({
        collegeId: g.cid,
        user: u._id,
        title: `Online Class: ${title.trim()}`,
        body: `Scheduled at ${whenText} (${durationMin} min). Join link: ${joinLink}`,
        type: "online_class",
      }))).catch(() => {});

      if (mailProvider() !== "none") {
        const html = `<div style="font-family:sans-serif;line-height:1.5">
          <h3>Online Class Invitation: ${esc(title.trim())}</h3>
          <p>${description ? esc(description.trim()) + "<br/>" : ""}<b>Scheduled:</b> ${esc(whenText)} (${durationMin} min)</p>
          <p><a href="${esc(joinLink)}" style="display:inline-block;padding:10px 18px;background:#4F46E5;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Join Live Online Class</a></p>
          <p style="font-size:12px;color:#64748b">Direct link: ${esc(joinLink)}</p>
        </div>`;
        for (const u of g.users) {
          const log = await EmailLog.create({
            collegeId: g.cid,
            user: u._id,
            to: u.email,
            subject: `Online Class: ${title.trim()}`,
            status: "queued",
          });
          try {
            const outcome = await sendMail(u.email, `Online Class: ${title.trim()}`, html);
            log.status = outcome;
            if (outcome === "sent") { (log as any).sentAt = new Date(); emailSent += 1; }
            else emailSkipped += 1;
            await log.save();
          } catch (err: any) {
            log.status = "failed";
            log.error = err?.message || "Mail delivery failed";
            await log.save();
            emailFailed += 1;
          }
        }
      } else {
        emailSkipped += g.users.length;
      }
      emitCollege(String(g.cid), "online_class:created", { id: String(oc._id), title: oc.title });
    }
  }

  await audit(req, "online_class.create", "OnlineClass", String(firstCreated._id), {
    title: firstCreated.title,
    recipients: totalRecipients,
    scopedToSelected: assignedUsers.length > 0,
  });

  const populated = await OnlineClass.findById(firstCreated._id)
    .populate("collegeId", "name code")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");

  ok(res, { item: populated, recipients: totalRecipients, emailSent, emailSkipped, emailFailed });
}));

r.patch("/:id", requireRole(...staff), validate(classSchema.partial()), ah(async (req, res) => {
  const existing = await OnlineClass.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const body: any = { ...req.body };
  delete body.collegeId;
  delete body.notifyUsers;
  const updated = await OnlineClass.findByIdAndUpdate(req.params.id, body, { new: true })
    .populate("collegeId", "name code")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  await audit(req, "online_class.update", "OnlineClass", req.params.id);
  ok(res, updated);
}));

r.delete("/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await OnlineClass.findById(req.params.id);
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await OnlineClass.findByIdAndDelete(req.params.id);
  await audit(req, "online_class.delete", "OnlineClass", req.params.id);
  ok(res, { ok: true });
}));

export default r;
