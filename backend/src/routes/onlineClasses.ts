import { Router } from "express";
import { z } from "zod";
import { ApiError, ah, audit, authenticate, ok, staff, validate } from "../lib/http.js";
import { requireRole, resolveCollegeScope, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { EmailLog, Notification, OnlineClass, User } from "../models.js";
import { mailProvider, sendMail } from "../lib/mailer.js";
import { emitCollege } from "../lib/sockets.js";

const r = Router();
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

r.use(authenticate);

const classSchema = z.object({
  collegeId: z.string().optional(),
  title: z.string().min(2, "Class title is required"),
  description: z.string().max(1500).optional(),
  meetUrl: z.string().url("Enter a valid Google Meet / meeting URL (https://...)").refine(u => /^https?:\/\//i.test(u), "URL must start with http:// or https://"),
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

r.post("/", requireRole(...staff), validate(classSchema), ah(async (req, res) => {
  const collegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!collegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "Select a tutor for this online class");

  const { title, description, meetUrl, scheduledAt, durationMin, assignedUsers, notifyUsers } = req.body;

  // Verify every assigned user belongs to target tutor tenant
  let targetUsers: any[] = [];
  if (assignedUsers.length) {
    targetUsers = await User.find({
      _id: { $in: assignedUsers },
      collegeId,
      role: "student",
      active: true,
      deletedAt: { $exists: false },
    }).select("_id name email collegeId");
    if (targetUsers.length !== assignedUsers.length) {
      throw new ApiError(400, "BAD_USERS", "One or more selected users do not belong to the target tutor");
    }
  } else {
    targetUsers = await User.find({
      collegeId,
      role: "student",
      active: true,
      deletedAt: { $exists: false },
    }).select("_id name email collegeId");
  }

  const oc = await OnlineClass.create({
    collegeId,
    departmentId: req.user!.departmentId,
    title: title.trim(),
    description: description?.trim() || undefined,
    meetUrl: meetUrl.trim(),
    scheduledAt,
    durationMin,
    assignedUsers: assignedUsers.length ? targetUsers.map(u => u._id) : [],
    status: "scheduled",
    createdBy: req.user!.id,
    notifySentCount: notifyUsers ? targetUsers.length : 0,
  });

  let emailSent = 0;
  let emailSkipped = 0;
  let emailFailed = 0;

  if (notifyUsers && targetUsers.length) {
    const whenText = new Date(scheduledAt).toLocaleString();
    await Notification.insertMany(targetUsers.map(u => ({
      collegeId,
      user: u._id,
      title: `Online Class: ${title.trim()}`,
      body: `Scheduled at ${whenText} (${durationMin} min). Join link: ${meetUrl.trim()}`,
      type: "online_class",
    }))).catch(() => {});

    if (mailProvider() !== "none") {
      const html = `<div style="font-family:sans-serif;line-height:1.5">
        <h3>Online Class Invitation: ${esc(title.trim())}</h3>
        <p>${description ? esc(description.trim()) + "<br/>" : ""}<b>Scheduled:</b> ${esc(whenText)} (${durationMin} min)</p>
        <p><a href="${esc(meetUrl.trim())}" style="display:inline-block;padding:10px 18px;background:#4F46E5;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Join Google Meet Class</a></p>
        <p style="font-size:12px;color:#64748b">Direct link: ${esc(meetUrl.trim())}</p>
      </div>`;
      for (const u of targetUsers) {
        const log = await EmailLog.create({
          collegeId,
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
      emailSkipped = targetUsers.length;
    }
    emitCollege(String(collegeId), "online_class:created", { id: String(oc._id), title: oc.title });
  }

  await audit(req, "online_class.create", "OnlineClass", String(oc._id), {
    title: oc.title,
    recipients: targetUsers.length,
    scopedToSelected: assignedUsers.length > 0,
  });

  const populated = await OnlineClass.findById(oc._id)
    .populate("collegeId", "name code")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");

  ok(res, { item: populated, recipients: targetUsers.length, emailSent, emailSkipped, emailFailed });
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
