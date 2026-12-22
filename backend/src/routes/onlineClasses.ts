import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { ApiError, ah, audit, authenticate, ok, staff, validate } from "../lib/http.js";
import { requireRole, resolveCollegeScope, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { College, EmailLog, Notification, OnlineClass, User } from "../models.js";
import { mailProvider, sendMail } from "../lib/mailer.js";
import { emitCollege } from "../lib/sockets.js";
import {
  cancelGoogleCalendarEvent,
  createGoogleMeetEvent,
  updateGoogleMeetEvent,
} from "../services/googleMeet.js";

const r = Router();
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

r.use(authenticate);

const createSchema = z.object({
  collegeId: z.string().optional(),
  title: z.string().min(2, "Class title is required"),
  subject: z.string().optional(),
  description: z.string().max(2000).optional(),
  instructions: z.string().max(2000).optional(),
  instructorId: z.string().optional(),
  instructorName: z.string().optional(),
  instructorEmail: z.string().email().optional(),
  scheduledAt: z.coerce.date(),
  endTime: z.coerce.date().optional(),
  durationMin: z.coerce.number().int().min(5).max(480).optional(),
  assignedUsers: z.array(z.string()).default([]),
  notifyUsers: z.boolean().default(true),
  createGoogleMeet: z.boolean().default(true),
  idempotencyKey: z.string().max(128).optional(),
  status: z.enum(["scheduled", "live", "completed", "cancelled"]).optional(),
}).refine(v => !v.endTime || v.endTime > v.scheduledAt, { message: "End time must be after start time" });

const patchSchema = z.object({
  title: z.string().min(2).optional(),
  subject: z.string().optional(),
  description: z.string().max(2000).optional(),
  instructions: z.string().max(2000).optional(),
  instructorName: z.string().optional(),
  instructorEmail: z.string().email().optional(),
  scheduledAt: z.coerce.date().optional(),
  endTime: z.coerce.date().optional(),
  durationMin: z.coerce.number().int().min(5).max(480).optional(),
  assignedUsers: z.array(z.string()).optional(),
  status: z.enum(["scheduled", "live", "completed", "cancelled"]).optional(),
});

function formatCalendarDesc(fields: {
  subject?: string;
  instructorName?: string;
  instructorEmail?: string;
  description?: string;
  instructions?: string;
}) {
  return [
    fields.subject ? `Subject: ${fields.subject}` : "",
    fields.instructorName ? `Instructor: ${fields.instructorName}${fields.instructorEmail ? ` (${fields.instructorEmail})` : ""}` : "",
    fields.description ? fields.description : "",
    fields.instructions ? `Instructions: ${fields.instructions}` : "",
  ].filter(Boolean).join("\n\n");
}

function buildClassEmailHtml(oc: {
  title: string;
  subject?: string;
  instructorName?: string;
  description?: string;
  instructions?: string;
  scheduledAt: Date;
  endTime?: Date;
  googleMeetUrl: string;
}, orgName: string) {
  const dateStr = new Date(oc.scheduledAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const startStr = new Date(oc.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  const endStr = oc.endTime ? new Date(oc.endTime).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "";
  return `
    <div style="font-family:Inter,system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e4e4e7;border-radius:12px;color:#18181b">
      <div style="font-size:12px;font-weight:600;color:#4f46e5;text-transform:uppercase;letter-spacing:.05em">${esc(orgName)}</div>
      <h2 style="margin:8px 0 4px;font-size:20px">${esc(oc.title)}</h2>
      ${oc.subject ? `<p style="margin:0 0 12px;color:#52525b;font-size:13px"><strong>Subject:</strong> ${esc(oc.subject)}</p>` : ""}
      <div style="background:#f4f4f5;border-radius:10px;padding:14px;margin-bottom:18px;font-size:13px;line-height:1.6">
        ${oc.instructorName ? `<div><strong>Instructor:</strong> ${esc(oc.instructorName)}</div>` : ""}
        <div><strong>Date:</strong> ${esc(dateStr)}</div>
        <div><strong>Time:</strong> ${esc(startStr)}${endStr ? ` – ${esc(endStr)}` : ""}</div>
        ${oc.description ? `<div><strong>Overview:</strong> ${esc(oc.description)}</div>` : ""}
        ${oc.instructions ? `<div><strong>Instructions:</strong> ${esc(oc.instructions)}</div>` : ""}
      </div>
      <a href="${esc(oc.googleMeetUrl)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:8px">Join Google Meet</a>
      <p style="margin:14px 0 0;font-size:12px;color:#71717a;word-break:break-all">Google Meet Link: <a href="${esc(oc.googleMeetUrl)}" style="color:#4f46e5">${esc(oc.googleMeetUrl)}</a></p>
    </div>
  `;
}

async function deliverClassInvitations(oc: any, recipientUsers: any[]) {
  let emailSent = 0;
  let emailSkipped = 0;
  let emailFailed = 0;
  const joinUrl = oc.googleMeetUrl || oc.meetUrl;
  if (!recipientUsers.length || !joinUrl) return { emailSent, emailSkipped, emailFailed };

  const whenText = `${new Date(oc.scheduledAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}, ${new Date(oc.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`;
  await Notification.insertMany(recipientUsers.map(u => ({
    collegeId: oc.collegeId?._id ?? oc.collegeId,
    user: u._id,
    title: `Online Class: ${oc.title}`,
    body: `${oc.subject ? `${oc.subject} · ` : ""}${whenText}. Join Google Meet: ${joinUrl}`,
    type: "online_class",
  }))).catch(() => {});

  const orgName = oc.collegeId?.name || "Smart Campus";
  const subject = `Online Class Invitation: ${oc.title}`;
  if (mailProvider() === "none") {
    emailSkipped = recipientUsers.length;
    return { emailSent, emailSkipped, emailFailed };
  }

  const html = buildClassEmailHtml({
    title: oc.title,
    subject: oc.subject,
    instructorName: oc.instructorName,
    description: oc.description,
    instructions: oc.instructions,
    scheduledAt: oc.scheduledAt,
    endTime: oc.endTime,
    googleMeetUrl: joinUrl,
  }, orgName);

  for (const u of recipientUsers) {
    if (!u.email) continue;
    const log = await EmailLog.create({
      collegeId: oc.collegeId?._id ?? oc.collegeId,
      user: u._id,
      to: u.email,
      subject,
      status: "queued",
    });
    try {
      const outcome = await sendMail(u.email, subject, html);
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
  return { emailSent, emailSkipped, emailFailed };
}

r.get("/dashboard", requireRole(...staff), ah(async (req, res) => {
  const q: any = { ...tenantQuery(req, { collegeId: req.query.collegeId, scopeDeptFor: [] }), deletedAt: { $exists: false } };
  const rows = await OnlineClass.find(q)
    .sort({ scheduledAt: -1 })
    .limit(300)
    .populate("assignedUsers", "_id name email")
    .populate("collegeId", "name code");

  const uniqueStudents = new Set<string>();
  for (const row of rows as any[]) {
    for (const s of row.assignedUsers ?? []) uniqueStudents.add(String(s._id ?? s));
  }

  const total = rows.length;
  const upcoming = rows.filter(r => r.status === "scheduled").length;
  const live = rows.filter(r => r.status === "live").length;
  const completed = rows.filter(r => r.status === "completed").length;
  const cancelled = rows.filter(r => r.status === "cancelled").length;

  ok(res, {
    total,
    upcoming,
    live,
    completed,
    cancelled,
    totalEnrolledStudents: uniqueStudents.size,
    upcomingSchedule: rows
      .filter(r => r.status === "scheduled" || r.status === "live")
      .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime())
      .slice(0, 6),
    recentActivity: rows.slice(0, 6),
  });
}));

r.get("/", ah(async (req, res) => {
  const u = req.user!;
  const q: any = { ...tenantQuery(req, { collegeId: req.query.collegeId, scopeDeptFor: [] }), deletedAt: { $exists: false } };
  if (req.query.status) q.status = String(req.query.status);
  if (u.role === "student") {
    q.status = { $ne: "cancelled" };
    q.$or = [{ assignedUsers: u.id }, { assignedUsers: { $size: 0 } }];
  }
  const items = await OnlineClass.find(q)
    .sort({ scheduledAt: -1 })
    .limit(200)
    .populate("collegeId", "name code")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  ok(res, items);
}));

r.get("/:id", ah(async (req, res) => {
  const oc = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } })
    .populate("collegeId", "name code")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  if (!oc) throw new ApiError(404, "NOT_FOUND", "Online class not found");
  const u = req.user!;
  if (u.role !== "super_admin" && String((oc.collegeId as any)?._id ?? oc.collegeId) !== String(u.collegeId)) {
    throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-tutor access denied");
  }
  if (u.role === "student" && oc.assignedUsers?.length && !oc.assignedUsers.some((x: any) => String(x._id ?? x) === u.id)) {
    throw new ApiError(403, "FORBIDDEN", "You are not enrolled in this online class");
  }
  ok(res, oc);
}));

r.post("/", requireRole(...staff), validate(createSchema), ah(async (req, res) => {
  const sa = req.user!.role === "super_admin";
  const scopedCollegeId = resolveCollegeScope(req, req.body.collegeId);
  if (!sa && !scopedCollegeId) throw new ApiError(400, "COLLEGE_REQUIRED", "Select a tutor for this online class");

  const {
    title, subject, description, instructions, instructorId, instructorName,
    instructorEmail, scheduledAt, assignedUsers, notifyUsers, createGoogleMeet, idempotencyKey,
  } = req.body;

  const endTime: Date = req.body.endTime
    ? new Date(req.body.endTime)
    : new Date(new Date(scheduledAt).getTime() + Number(req.body.durationMin || 60) * 60000);
  if (endTime <= scheduledAt) throw new ApiError(400, "INVALID_TIME", "End time must be after start time");
  const durationMin = Math.max(5, Math.round((endTime.getTime() - new Date(scheduledAt).getTime()) / 60000));

  const instDoc = (!instructorName?.trim() || !instructorEmail?.trim())
    ? await User.findById(instructorId || req.user!.id).select("name email")
    : null;
  const resolvedInstructorName = (instructorName || instDoc?.name || "").trim();
  const resolvedInstructorEmail = (instructorEmail || instDoc?.email || "").trim().toLowerCase();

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
      throw new ApiError(400, "BAD_USERS", "One or more selected students are outside this tutor scope or inactive");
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
    const firstCol = await College.findOne({ active: true, deletedAt: { $exists: false } }).sort({ createdAt: 1 }).select("_id");
    if (firstCol) {
      const cid = String(firstCol._id);
      const users = await User.find({ collegeId: cid, role: "student", active: true, deletedAt: { $exists: false } }).select("_id name email collegeId");
      groups = [{ cid, users, specificIds: [] }];
    }
  }

  if (!groups.length) throw new ApiError(400, "NO_TUTOR", "No active tutor found for this online class");

  // Duplicate-click guard on idempotencyKey
  if (idempotencyKey) {
    const existingDup = await OnlineClass.findOne({ collegeId: groups[0].cid, idempotencyKey, deletedAt: { $exists: false } })
      .populate("collegeId", "name code")
      .populate("instructor", "name email")
      .populate("createdBy", "name email")
      .populate("assignedUsers", "name email rollNo");
    if (existingDup) {
      return ok(res, { item: existingDup, recipients: existingDup.assignedUsers?.length ?? 0, emailSent: 0, emailSkipped: 0, emailFailed: 0 });
    }
  }

  let firstCreated: any = null;
  let totalRecipients = 0;
  let emailSent = 0;
  let emailSkipped = 0;
  let emailFailed = 0;

  for (let idx = 0; idx < groups.length; idx++) {
    const g = groups[idx];
    const reqKey = idempotencyKey ? (groups.length === 1 ? idempotencyKey : `${idempotencyKey}-${idx}`) : crypto.randomUUID();
    let googleEventId: string | undefined;
    let googleMeetUrl: string | undefined;

    if (createGoogleMeet) {
      const attendees = [
        ...(resolvedInstructorEmail ? [{ email: resolvedInstructorEmail, displayName: resolvedInstructorName }] : []),
        ...g.users.map(u => ({ email: u.email, displayName: u.name })),
      ];
      const meet = await createGoogleMeetEvent({
        title: subject ? `${title.trim()} (${subject.trim()})` : title.trim(),
        description: formatCalendarDesc({
          subject: subject?.trim(),
          instructorName: resolvedInstructorName,
          instructorEmail: resolvedInstructorEmail,
          description: description?.trim(),
          instructions: instructions?.trim(),
        }),
        attendees,
        startTime: scheduledAt,
        endTime,
        requestId: reqKey,
      });
      googleEventId = meet.googleEventId;
      googleMeetUrl = meet.googleMeetUrl;
    }

    const roomCode = crypto.randomBytes(4).toString("hex").toUpperCase();
    const oc = await OnlineClass.create({
      collegeId: g.cid,
      departmentId: req.user!.departmentId,
      title: title.trim(),
      subject: subject?.trim() || undefined,
      description: description?.trim() || undefined,
      instructions: instructions?.trim() || undefined,
      instructor: instructorId || req.user!.id,
      instructorName: resolvedInstructorName,
      instructorEmail: resolvedInstructorEmail,
      ...(googleEventId ? { googleEventId } : {}),
      ...(googleMeetUrl ? { googleMeetUrl, meetUrl: googleMeetUrl } : {}),
      idempotencyKey: reqKey,
      roomCode,
      scheduledAt,
      endTime,
      durationMin,
      assignedUsers: g.specificIds,
      status: "scheduled",
      createdBy: req.user!.id,
      notifySentCount: notifyUsers ? g.users.length : 0,
    });

    if (!firstCreated) firstCreated = oc;
    totalRecipients += g.users.length;

    if (notifyUsers && g.users.length && googleMeetUrl) {
      const popForMail = await OnlineClass.findById(oc._id).populate("collegeId", "name code");
      const stats = await deliverClassInvitations(popForMail, g.users);
      emailSent += stats.emailSent;
      emailSkipped += stats.emailSkipped;
      emailFailed += stats.emailFailed;
    }
    emitCollege(String(g.cid), "online_class:created", { id: String(oc._id), title: oc.title });
  }

  await audit(req, "online_class.create", "OnlineClass", String(firstCreated._id), {
    title: firstCreated.title,
    recipients: totalRecipients,
    hasGoogleMeet: !!firstCreated.googleMeetUrl,
  });

  const populated = await OnlineClass.findById(firstCreated._id)
    .populate("collegeId", "name code")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");

  ok(res, { item: populated, recipients: totalRecipients, emailSent, emailSkipped, emailFailed });
}));

r.patch("/:id", requireRole(...staff), validate(patchSchema), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).select("+googleEventId");
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });

  const nextStart = req.body.scheduledAt ? new Date(req.body.scheduledAt) : existing!.scheduledAt;
  const nextEnd = req.body.endTime
    ? new Date(req.body.endTime)
    : existing!.endTime || new Date(nextStart.getTime() + (req.body.durationMin || existing!.durationMin || 60) * 60000);
  if (nextEnd <= nextStart) throw new ApiError(400, "INVALID_TIME", "End time must be after start time");

  const nextDurationMin = Math.max(5, Math.round((nextEnd.getTime() - nextStart.getTime()) / 60000));
  const updateBody: any = {
    ...req.body,
    scheduledAt: nextStart,
    endTime: nextEnd,
    durationMin: nextDurationMin,
  };

  let attendeeUsers: any[] | undefined;
  if (req.body.assignedUsers) {
    const ids = [...new Set(req.body.assignedUsers as string[])];
    if (ids.length) {
      const found = await User.find({ _id: { $in: ids }, collegeId: existing!.collegeId, role: "student", active: true, deletedAt: { $exists: false } }).select("_id name email");
      if (found.length !== ids.length) throw new ApiError(403, "BAD_USERS", "Selected students are outside tutor scope");
      attendeeUsers = found;
    } else {
      attendeeUsers = [];
    }
    updateBody.assignedUsers = ids;
  }

  const nextTitle = req.body.title?.trim() ?? existing!.title;
  const nextSubject = req.body.subject !== undefined ? req.body.subject.trim() : existing!.subject;
  const nextDesc = req.body.description !== undefined ? req.body.description.trim() : existing!.description;
  const nextInstr = req.body.instructions !== undefined ? req.body.instructions.trim() : existing!.instructions;
  const nextInstName = req.body.instructorName?.trim() ?? existing!.instructorName;
  const nextInstEmail = req.body.instructorEmail?.trim() ?? existing!.instructorEmail;

  if (req.body.status === "cancelled" && existing!.status !== "cancelled") {
    await cancelGoogleCalendarEvent((existing as any).googleEventId);
  } else if ((existing as any).googleEventId && (req.body.status ?? existing!.status) !== "cancelled") {
    let attendeesForEvent: { email: string; displayName?: string }[] | undefined;
    if (attendeeUsers !== undefined) {
      attendeesForEvent = [
        ...(nextInstEmail ? [{ email: nextInstEmail, displayName: nextInstName }] : []),
        ...attendeeUsers.map(u => ({ email: u.email, displayName: u.name })),
      ];
    }
    await updateGoogleMeetEvent((existing as any).googleEventId, {
      title: nextSubject ? `${nextTitle} (${nextSubject})` : nextTitle,
      description: formatCalendarDesc({
        subject: nextSubject,
        instructorName: nextInstName,
        instructorEmail: nextInstEmail,
        description: nextDesc,
        instructions: nextInstr,
      }),
      startTime: nextStart,
      endTime: nextEnd,
      ...(attendeesForEvent ? { attendees: attendeesForEvent } : {}),
    });
  }

  const updated = await OnlineClass.findByIdAndUpdate(req.params.id, updateBody, { new: true })
    .populate("collegeId", "name code")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  await audit(req, "online_class.update", "OnlineClass", req.params.id);
  ok(res, updated);
}));

r.patch("/:id/cancel", requireRole(...staff), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).select("+googleEventId");
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  if (existing!.status === "completed") throw new ApiError(409, "COMPLETED", "Cannot cancel a completed class");
  await cancelGoogleCalendarEvent((existing as any).googleEventId);
  const updated = await OnlineClass.findByIdAndUpdate(req.params.id, { status: "cancelled" }, { new: true })
    .populate("collegeId", "name code")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  await audit(req, "online_class.cancel", "OnlineClass", req.params.id);
  ok(res, updated);
}));

r.post("/:id/enroll", requireRole(...staff), validate(z.object({
  studentIds: z.array(z.string()),
  mode: z.enum(["replace", "add", "remove"]).default("replace"),
})), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).select("+googleEventId");
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });

  const { studentIds, mode } = req.body;
  const unique = [...new Set(studentIds as string[])];
  const validStudents = unique.length
    ? await User.find({ _id: { $in: unique }, collegeId: existing!.collegeId, role: "student", active: true, deletedAt: { $exists: false } }).select("_id name email")
    : [];
  if (mode !== "remove" && validStudents.length !== unique.length) {
    throw new ApiError(403, "BAD_USERS", "One or more students are outside this tutor scope");
  }

  const prev = (existing!.assignedUsers ?? []).map(String);
  const nextIds = mode === "replace"
    ? unique
    : mode === "add"
      ? [...new Set([...prev, ...unique])]
      : prev.filter(id => !unique.includes(id));

  const nextStudents = nextIds.length
    ? await User.find({ _id: { $in: nextIds } }).select("_id name email")
    : [];

  if ((existing as any).googleEventId && existing!.status !== "cancelled") {
    await updateGoogleMeetEvent((existing as any).googleEventId, {
      attendees: [
        ...(existing!.instructorEmail ? [{ email: existing!.instructorEmail, displayName: existing!.instructorName || undefined }] : []),
        ...nextStudents.map(u => ({ email: u.email, displayName: u.name })),
      ],
    }).catch(() => {});
  }

  const updated = await OnlineClass.findByIdAndUpdate(req.params.id, { assignedUsers: nextIds }, { new: true })
    .populate("collegeId", "name code")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  await audit(req, "online_class.enroll", "OnlineClass", req.params.id, { count: nextIds.length });
  ok(res, updated);
}));

r.post("/:id/share-email", requireRole(...staff), validate(z.object({ studentIds: z.array(z.string()).optional() }).default({})), ah(async (req, res) => {
  const oc = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } })
    .populate("collegeId", "name code")
    .populate("assignedUsers", "_id name email");
  verifyResourceOwnership(req.user!, oc, { requireDeptMatch: false });
  const joinUrl = oc!.googleMeetUrl || oc!.meetUrl;
  if (!joinUrl) throw new ApiError(400, "NO_MEET_LINK", "This online class does not have a Google Meet link.");

  let recipients: any[] = [];
  if (req.body.studentIds?.length) {
    recipients = await User.find({
      _id: { $in: req.body.studentIds },
      collegeId: (oc!.collegeId as any)?._id ?? oc!.collegeId,
      role: "student",
      active: true,
      deletedAt: { $exists: false },
    }).select("_id name email");
  } else if (oc!.assignedUsers?.length) {
    recipients = oc!.assignedUsers as any[];
  } else {
    recipients = await User.find({
      collegeId: (oc!.collegeId as any)?._id ?? oc!.collegeId,
      role: "student",
      active: true,
      deletedAt: { $exists: false },
    }).select("_id name email");
  }

  const stats = await deliverClassInvitations(oc, recipients);
  await audit(req, "online_class.share_email", "OnlineClass", req.params.id, { recipients: recipients.length, ...stats });
  ok(res, { recipients: recipients.length, googleMeetUrl: joinUrl, ...stats });
}));

r.delete("/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).select("+googleEventId");
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await cancelGoogleCalendarEvent((existing as any).googleEventId);
  await OnlineClass.findByIdAndUpdate(req.params.id, { deletedAt: new Date(), status: "cancelled" });
  await audit(req, "online_class.delete", "OnlineClass", req.params.id);
  ok(res, { ok: true });
}));

export default r;
