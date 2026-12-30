import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import express, { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { env } from "../env.js";
import { ApiError, ah, audit, authenticate, ok, staff, validate } from "../lib/http.js";
import { requireRole, resolveCollegeScope, tenantQuery, verifyResourceOwnership } from "../lib/authz.js";
import { College, EmailLog, Notification, OnlineClass, User, oid } from "../models.js";
import { mailProvider, sendMail } from "../lib/mailer.js";
import { emitCollege } from "../lib/sockets.js";
import { downloadUrl, putObject, storageEnabled } from "../lib/storage.js";
import {
  cancelGoogleCalendarEvent,
  createGoogleMeetEvent,
  updateGoogleMeetEvent,
} from "../services/googleMeet.js";

const r = Router();
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const RECORDINGS_DIR = path.resolve(process.cwd(), "uploads", "class-recordings");
const firstClientOrigin = () => env.CLIENT_ORIGIN.split(",").map(s => s.trim().replace(/\/$/, "")).find(Boolean) || "";
const resolvePublicOrigin = (req?: express.Request) => {
  const hdrOrigin = typeof req?.headers?.origin === "string" ? req.headers.origin.trim().replace(/\/$/, "") : "";
  if (hdrOrigin && /^https?:\/\//i.test(hdrOrigin)) return hdrOrigin;
  const refHdr = typeof req?.headers?.referer === "string" ? req.headers.referer.trim() : "";
  if (refHdr) {
    try { return new URL(refHdr).origin; } catch { /* ignore */ }
  }
  if (env.RENDER_EXTERNAL_URL) return env.RENDER_EXTERNAL_URL.trim().replace(/\/$/, "");
  return firstClientOrigin();
};
const recordingBucket = () => {
  if (!mongoose.connection.db) throw new ApiError(503, "DB_UNAVAILABLE", "Database connection unavailable");
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "classRecordings" });
};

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
  createGoogleMeet: z.boolean().default(false),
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
  joinUrl: string;
  isGoogleMeet: boolean;
}, orgName: string) {
  const dateStr = new Date(oc.scheduledAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const startStr = new Date(oc.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  const endStr = oc.endTime ? new Date(oc.endTime).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "";
  const ctaLabel = "Join Live Class in LMS";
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
      <a href="${esc(oc.joinUrl)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:8px">${ctaLabel}</a>
      <p style="margin:14px 0 0;font-size:12px;color:#71717a;word-break:break-all">Live Classroom Link: <a href="${esc(oc.joinUrl)}" style="color:#4f46e5">${esc(oc.joinUrl)}</a></p>
    </div>
  `;
}

async function deliverClassInvitations(oc: any, recipientUsers: any[], baseOrigin?: string) {
  let emailSent = 0;
  let emailSkipped = 0;
  let emailFailed = 0;
  const origin = baseOrigin || resolvePublicOrigin();
  const joinUrl = origin ? `${origin}/class/${oc._id}` : `/class/${oc._id}`;
  if (!recipientUsers.length) return { emailSent, emailSkipped, emailFailed, joinUrl };

  const whenText = `${new Date(oc.scheduledAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}, ${new Date(oc.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`;
  await Notification.insertMany(recipientUsers.map(u => ({
    collegeId: oc.collegeId?._id ?? oc.collegeId,
    user: u._id,
    title: `Online Class: ${oc.title}`,
    body: `${oc.subject ? `${oc.subject} · ` : ""}${whenText}. Join live class: ${joinUrl}`,
    type: "online_class",
  }))).catch(() => {});

  const orgName = oc.collegeId?.name || "Smart Campus";
  const subject = `Online Class Invitation: ${oc.title}`;
  if (mailProvider() === "none") {
    emailSkipped = recipientUsers.length;
    return { emailSent, emailSkipped, emailFailed, joinUrl };
  }

  const html = buildClassEmailHtml({
    title: oc.title,
    subject: oc.subject,
    instructorName: oc.instructorName,
    description: oc.description,
    instructions: oc.instructions,
    scheduledAt: oc.scheduledAt,
    endTime: oc.endTime,
    joinUrl,
    isGoogleMeet: false,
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
  const q: any = { deletedAt: { $exists: false } };
  if (req.query.status) q.status = String(req.query.status);
  if (u.role === "student") {
    const stuOid = oid(String(u.id));
    q.status = { $ne: "cancelled" };
    const openTutorCond = u.collegeId
      ? [
          {
            collegeId: oid(String(u.collegeId)),
            $or: [{ assignedUsers: { $size: 0 } }, { assignedUsers: { $exists: false } }],
          },
          {
            recordingPublished: true,
            publishedCollegeIds: oid(String(u.collegeId)),
            $or: [{ publishedUserIds: { $size: 0 } }, { publishedUserIds: { $exists: false } }],
          },
        ]
      : [];
    q.$or = [
      { assignedUsers: stuOid },
      { publishedUserIds: stuOid },
      ...openTutorCond,
    ];
  } else {
    Object.assign(q, tenantQuery(req, { collegeId: req.query.collegeId, scopeDeptFor: [] }));
  }
  const items = await OnlineClass.find(q)
    .sort({ scheduledAt: -1 })
    .limit(200)
    .populate("collegeId", "name code")
    .populate("publishedCollegeIds", "name code")
    .populate("publishedUserIds", "name email rollNo")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  ok(res, items);
}));

function sortRecordingsLIFO(docs: any[]) {
  return docs
    .map((raw: any) => {
      const d = typeof raw?.toObject === "function" ? raw.toObject() : { ...raw };
      const recs = Array.isArray(d.recordings) ? [...d.recordings] : [];
      recs.sort((a: any, b: any) => new Date(b?.recordedAt || 0).getTime() - new Date(a?.recordedAt || 0).getTime());
      d.recordings = recs;
      return d;
    })
    .sort((a: any, b: any) => {
      const aTs = new Date(a.recordings?.[0]?.recordedAt || a.publishedAt || a.updatedAt || a.scheduledAt || 0).getTime();
      const bTs = new Date(b.recordings?.[0]?.recordedAt || b.publishedAt || b.updatedAt || b.scheduledAt || 0).getTime();
      return bTs - aTs;
    });
}

// Staff Publish Class list: all classes that have auto-recordings (Last Come First Served)
r.get("/recordings/list", requireRole(...staff), ah(async (req, res) => {
  const q: any = {
    ...tenantQuery(req, { collegeId: req.query.collegeId, scopeDeptFor: [] }),
    "recordings.0": { $exists: true },
    deletedAt: { $exists: false },
  };
  const items = await OnlineClass.find(q)
    .sort({ updatedAt: -1 })
    .limit(200)
    .populate("collegeId", "name code")
    .populate("publishedCollegeIds", "name code")
    .populate("publishedUserIds", "name email rollNo")
    .populate("instructor", "name email")
    .populate("recordings.recordedBy", "name email");
  ok(res, sortRecordingsLIFO(items));
}));

// User / Student Published Class Recordings list (Last Come First Served, college + targeted students)
r.get("/recordings/published", ah(async (req, res) => {
  const u = req.user!;
  const baseFilter: any = {
    deletedAt: { $exists: false },
    recordingPublished: true,
    "recordings.0": { $exists: true },
  };
  if (u.role === "super_admin") {
    if (req.query.collegeId) {
      const cid = oid(String(req.query.collegeId));
      baseFilter.$or = [{ collegeId: cid }, { publishedCollegeIds: cid }];
    }
  } else if (u.role === "student") {
    const studentUid = oid(String(u.id));
    const cid = u.collegeId ? oid(String(u.collegeId)) : null;
    const openPubCond = cid
      ? [{
          $and: [
            { $or: [{ publishedUserIds: { $exists: false } }, { publishedUserIds: { $size: 0 } }] },
            {
              $or: [
                { publishedCollegeIds: cid },
                { collegeId: cid, $or: [{ assignedUsers: studentUid }, { assignedUsers: { $size: 0 } }, { assignedUsers: { $exists: false } }] },
              ],
            },
          ],
        }]
      : [];
    baseFilter.$or = [
      { publishedUserIds: studentUid },
      {
        assignedUsers: studentUid,
        $or: [{ publishedUserIds: { $exists: false } }, { publishedUserIds: { $size: 0 } }],
      },
      ...openPubCond,
    ];
  } else {
    if (!u.collegeId) return ok(res, []);
    const cid = oid(String(u.collegeId));
    baseFilter.$or = [{ collegeId: cid }, { publishedCollegeIds: cid }];
  }
  const items = await OnlineClass.find(baseFilter)
    .sort({ publishedAt: -1, updatedAt: -1 })
    .limit(200)
    .populate("collegeId", "name code")
    .populate("publishedCollegeIds", "name code")
    .populate("publishedUserIds", "name email rollNo")
    .populate("instructor", "name email");
  ok(res, sortRecordingsLIFO(items));
}));

r.get("/:id", ah(async (req, res) => {
  const oc = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } })
    .populate("collegeId", "name code")
    .populate("publishedCollegeIds", "name code")
    .populate("instructor", "name email")
    .populate("createdBy", "name email")
    .populate("assignedUsers", "name email rollNo");
  if (!oc) throw new ApiError(404, "NOT_FOUND", "Online class not found");
  const u = req.user!;
  const isAssignedStudent = u.role === "student" && (oc.assignedUsers ?? []).some((x: any) => String(x._id ?? x) === u.id);
  if (u.role !== "super_admin" && !isAssignedStudent && String((oc.collegeId as any)?._id ?? oc.collegeId) !== String(u.collegeId)) {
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
    if (!byCol.size && sa) {
      const fallbackCol = await College.findOne({ active: true, deletedAt: { $exists: false } }).sort({ createdAt: 1 }).select("_id");
      if (fallbackCol) byCol.set(String(fallbackCol._id), found);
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
      publishedCollegeIds: [g.cid],
      recordingPublished: false,
      status: "scheduled",
      createdBy: req.user!.id,
      notifySentCount: notifyUsers ? g.users.length : 0,
    });

    if (!firstCreated) firstCreated = oc;
    totalRecipients += g.users.length;

    if (notifyUsers && g.users.length) {
      const popForMail = await OnlineClass.findById(oc._id).populate("collegeId", "name code");
      // Send invitation emails asynchronously so creating the LMS class never hangs or times out
      void deliverClassInvitations(popForMail, g.users, resolvePublicOrigin(req)).catch(() => {});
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
  const studentFilter: any = {
    _id: { $in: unique },
    role: "student",
    active: true,
    deletedAt: { $exists: false },
  };
  if (req.user!.role !== "super_admin") {
    studentFilter.collegeId = existing!.collegeId;
  }
  const validStudents = unique.length
    ? await User.find(studentFilter).select("_id name email")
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
  const rawOc = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, rawOc, { requireDeptMatch: false });
  const oc = await OnlineClass.findById(rawOc!._id)
    .populate("collegeId", "name code")
    .populate("assignedUsers", "_id name email");
  const origin = resolvePublicOrigin(req);
  const joinUrl = origin ? `${origin}/class/${String(oc!._id)}` : `/class/${String(oc!._id)}`;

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

  const stats = await deliverClassInvitations(oc, recipients, origin);
  await audit(req, "online_class.share_email", "OnlineClass", req.params.id, { recipients: recipients.length, ...stats });
  ok(res, { recipients: recipients.length, classUrl: joinUrl, ...stats });
}));

r.delete("/:id", requireRole(...staff), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } }).select("+googleEventId");
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  await cancelGoogleCalendarEvent((existing as any).googleEventId);
  await OnlineClass.findByIdAndUpdate(req.params.id, { deletedAt: new Date(), status: "cancelled" });
  await audit(req, "online_class.delete", "OnlineClass", req.params.id);
  ok(res, { ok: true });
}));

// Auto-save / upload live class recording (.webm / .mp4 / .mkv)
r.post("/:id/recording", requireRole(...staff), express.raw({ type: () => true, limit: "200mb" }), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });

  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buf.length) throw new ApiError(400, "EMPTY_RECORDING", "Recording file is empty");

  const rawName = String(req.query.filename || `${existing!.title || "class"}-recording.webm`);
  const cleanName = path.basename(rawName).replace(/[^\w.\- ]/g, "_").trim() || "recording.webm";
  const ext = path.extname(cleanName).toLowerCase() || ".webm";
  const durationSec = Math.max(0, Math.round(Number(req.query.durationSec || 0)));
  const sessionKey = req.query.sessionKey ? String(req.query.sessionKey).trim().slice(0, 64) : "";
  const contentType = ext === ".mp4" ? "video/mp4" : "video/webm";

  let key = "";
  if (storageEnabled) {
    key = `class-recordings/${String(existing!.collegeId)}/${crypto.randomUUID()}-${cleanName.replace(/\s+/g, "_")}`;
    await putObject(key, buf, contentType);
  } else {
    const bucket = recordingBucket();
    const storedName = `${crypto.randomUUID()}-${cleanName.replace(/\s+/g, "_")}`;
    const gridId = await new Promise<mongoose.Types.ObjectId>((resolve, reject) => {
      const up = bucket.openUploadStream(storedName, {
        contentType,
        metadata: { classId: String(existing!._id), collegeId: String(existing!.collegeId), originalName: cleanName },
      });
      up.on("finish", () => resolve(up.id as mongoose.Types.ObjectId));
      up.on("error", reject);
      up.end(buf);
    });
    key = `gridfs:${String(gridId)}`;
  }

  const defaultColleges = existing!.publishedCollegeIds?.length ? existing!.publishedCollegeIds : [existing!.collegeId];
  const existingRec = sessionKey ? (existing!.recordings ?? []).find((x: any) => x.sessionKey === sessionKey) : undefined;

  let recEntry: any;
  let updated: any;
  if (existingRec) {
    const oldKey = String((existingRec as any).key || "");
    updated = await OnlineClass.findOneAndUpdate(
      { _id: req.params.id, "recordings._id": (existingRec as any)._id },
      {
        $set: {
          "recordings.$.name": cleanName,
          "recordings.$.key": key,
          "recordings.$.durationSec": durationSec,
          "recordings.$.sizeBytes": buf.length,
          "recordings.$.recordedAt": new Date(),
          publishedCollegeIds: defaultColleges,
        },
      },
      { new: true }
    )
      .populate("collegeId", "name code")
      .populate("publishedCollegeIds", "name code")
      .populate("instructor", "name email");
    recEntry = (updated?.recordings ?? []).find((x: any) => String(x._id) === String((existingRec as any)._id)) ?? existingRec;
    if (oldKey && oldKey !== key && oldKey.startsWith("gridfs:")) {
      const oldFid = oldKey.slice(7);
      if (mongoose.isValidObjectId(oldFid)) {
        await recordingBucket().delete(new mongoose.Types.ObjectId(oldFid)).catch(() => {});
      }
    }
  } else {
    const recId = oid(crypto.randomBytes(12).toString("hex"));
    const playbackUrl = `/api/online-classes/${String(existing!._id)}/recording/${String(recId)}`;
    recEntry = {
      _id: recId,
      ...(sessionKey ? { sessionKey } : {}),
      name: cleanName,
      key,
      url: playbackUrl,
      durationSec,
      sizeBytes: buf.length,
      recordedAt: new Date(),
      recordedBy: oid(req.user!.id),
    };
    updated = await OnlineClass.findByIdAndUpdate(
      req.params.id,
      {
        $push: { recordings: recEntry },
        $set: { publishedCollegeIds: defaultColleges },
      },
      { new: true }
    )
      .populate("collegeId", "name code")
      .populate("publishedCollegeIds", "name code")
      .populate("instructor", "name email");
  }

  await audit(req, "online_class.recording_saved", "OnlineClass", req.params.id, { sizeBytes: buf.length, durationSec });
  ok(res, { recording: recEntry, item: updated });
}));

// Stream recording cleanly for authorized users/staff (supports HTTP 206 byte range scrubbing)
r.get("/:id/recording/:recId", ah(async (req, res) => {
  const oc = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  if (!oc) throw new ApiError(404, "NOT_FOUND", "Online class not found");

  const u = req.user!;
  const uCid = u.collegeId ? String(u.collegeId) : "";
  const homeCid = String(oc.collegeId);
  const inPublishedCol = (oc.publishedCollegeIds ?? []).some(c => String(c) === uCid);

  if (u.role === "super_admin") {
    // allowed
  } else if (["college_admin", "hod", "faculty"].includes(u.role)) {
    if (uCid !== homeCid && !(oc.recordingPublished && inPublishedCol)) {
      throw new ApiError(403, "TENANT_FORBIDDEN", "Cross-tutor recording access denied");
    }
  } else {
    // Student
    if (!oc.recordingPublished) throw new ApiError(403, "FORBIDDEN", "Class recording is not published yet");
    const isPubUser = (oc.publishedUserIds ?? []).some(x => String(x) === u.id);
    const isAssigned = (oc.assignedUsers ?? []).some(x => String(x) === u.id);
    if (!isPubUser) {
      if (oc.publishedUserIds?.length) {
        throw new ApiError(403, "FORBIDDEN", "This recording was published to selected students only");
      }
      if (!isAssigned && uCid !== homeCid && !inPublishedCol) {
        throw new ApiError(403, "TENANT_FORBIDDEN", "Recording not shared with your tutor");
      }
      if (!isAssigned && !inPublishedCol && oc.assignedUsers?.length) {
        throw new ApiError(403, "FORBIDDEN", "You are not enrolled in this class");
      }
    }
  }

  const rec = (oc.recordings ?? []).find((x: any) => String(x._id) === req.params.recId) ?? (oc.recordings ?? [])[0];
  if (!rec || !rec.key) throw new ApiError(404, "NOT_FOUND", "Recording not found");

  if (rec.key.startsWith("gridfs:")) {
    const rawId = rec.key.slice(7);
    if (!mongoose.isValidObjectId(rawId)) throw new ApiError(404, "NOT_FOUND", "Recording not found");
    const fid = new mongoose.Types.ObjectId(rawId);
    const bucket = recordingBucket();
    const files = await bucket.find({ _id: fid }).limit(1).toArray();
    if (!files.length) throw new ApiError(404, "NOT_FOUND", "Recording file missing");
    const fileDoc = files[0];
    const mime = fileDoc.contentType || (String(fileDoc.filename).endsWith(".mp4") ? "video/mp4" : "video/webm");
    const total = fileDoc.length;
    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": mime,
      });
      bucket.openDownloadStream(fid, { start, end: end + 1 }).pipe(res);
    } else {
      res.writeHead(200, {
        "Content-Length": total,
        "Content-Type": mime,
        "Accept-Ranges": "bytes",
      });
      bucket.openDownloadStream(fid).pipe(res);
    }
    return;
  }

  if (!rec.key.startsWith("local:")) {
    const signed = await downloadUrl(String(rec.key), 3600);
    if (!signed) throw new ApiError(404, "NOT_FOUND", "Recording URL unavailable");
    return res.redirect(signed);
  }

  const safe = path.basename(String(rec.key).slice(6));
  const full = path.join(RECORDINGS_DIR, safe);
  const stat = await fs.stat(full).catch(() => { throw new ApiError(404, "NOT_FOUND", "Recording file missing"); });
  const ext = path.extname(safe).toLowerCase();
  const mime = ext === ".mp4" ? "video/mp4" : "video/webm";
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": mime,
    });
    fsSync.createReadStream(full, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      "Content-Length": stat.size,
      "Content-Type": mime,
      "Accept-Ranges": "bytes",
    });
    fsSync.createReadStream(full).pipe(res);
  }
}));

// Publish / unpublish class recording (defaults to created college; Super Admin may also select remaining colleges; optional specific student selection)
r.patch("/:id/publish-recording", requireRole(...staff), validate(z.object({
  published: z.boolean(),
  targetCollegeIds: z.array(z.string()).optional(),
  targetUserIds: z.array(z.string()).optional(),
})), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });

  if (!existing!.recordings?.length) {
    throw new ApiError(400, "NO_RECORDING", "Record the class first before publishing");
  }

  const homeCid = String(existing!.collegeId);
  let targetIds: string[] = [homeCid];

  if (req.user!.role === "super_admin" && Array.isArray(req.body.targetCollegeIds)) {
    const extraIds = [...new Set<string>(req.body.targetCollegeIds.map((id: unknown) => String(id)))].filter(Boolean);
    if (extraIds.length) {
      const validCols = await College.find({ _id: { $in: extraIds }, deletedAt: { $exists: false } }).select("_id");
      const validSet = new Set(validCols.map(c => String(c._id)));
      targetIds = [...new Set<string>([homeCid, ...extraIds.filter(id => validSet.has(id))])];
    }
  }

  // Optional universal-search student targeting (empty array resets to college-wide)
  let validUserIds: string[] = (existing!.publishedUserIds ?? []).map(x => String(x));
  if (Array.isArray(req.body.targetUserIds)) {
    const rawUserIds = [...new Set<string>(req.body.targetUserIds.map((id: unknown) => String(id)))].filter(Boolean);
    if (rawUserIds.length) {
      const userFilter: any = {
        _id: { $in: rawUserIds },
        role: "student",
        active: true,
        deletedAt: { $exists: false },
      };
      if (req.user!.role !== "super_admin") {
        userFilter.collegeId = existing!.collegeId;
      }
      const matchedUsers = await User.find(userFilter).select("_id collegeId");
      validUserIds = matchedUsers.map(u => String(u._id));
      if (req.user!.role === "super_admin") {
        for (const mu of matchedUsers) {
          if (mu.collegeId) targetIds.push(String(mu.collegeId));
        }
        targetIds = [...new Set<string>(targetIds)];
      }
    } else {
      validUserIds = [];
    }
  }

  const wasPublished = !!existing!.recordingPublished;
  const updated = await OnlineClass.findByIdAndUpdate(
    req.params.id,
    {
      $set: {
        recordingPublished: req.body.published,
        publishedCollegeIds: targetIds.map(id => oid(id)),
        publishedUserIds: validUserIds.map(id => oid(id)),
        ...(req.body.published ? { publishedAt: new Date() } : {}),
      },
    },
    { new: true }
  )
    .populate("collegeId", "name code")
    .populate("publishedCollegeIds", "name code")
    .populate("publishedUserIds", "name email rollNo")
    .populate("instructor", "name email");

  if (req.body.published && !wasPublished) {
    const targets = validUserIds.length
      ? await User.find({ _id: { $in: validUserIds }, active: true, deletedAt: { $exists: false } }).select("_id collegeId")
      : await User.find({
          collegeId: { $in: targetIds },
          role: "student",
          active: true,
          deletedAt: { $exists: false },
        }).select("_id collegeId");
    if (targets.length) {
      await Notification.insertMany(targets.map(t => ({
        collegeId: t.collegeId,
        user: t._id,
        title: `Recorded Class Published: ${existing!.title}`,
        body: `Watch the recorded session under Online Classes -> Recorded Classes.`,
        type: "online_class",
      }))).catch(() => {});
    }
  }

  await audit(req, "online_class.publish_recording", "OnlineClass", req.params.id, {
    published: req.body.published,
    targetCollegeIds: targetIds,
  });
  ok(res, updated);
}));

r.delete("/:id/recording/:recId", requireRole(...staff), ah(async (req, res) => {
  const existing = await OnlineClass.findOne({ _id: req.params.id, deletedAt: { $exists: false } });
  verifyResourceOwnership(req.user!, existing, { requireDeptMatch: false });
  const rec = (existing!.recordings ?? []).find((x: any) => String(x._id) === req.params.recId);
  const updated = await OnlineClass.findByIdAndUpdate(
    req.params.id,
    { $pull: { recordings: { _id: oid(req.params.recId) } } },
    { new: true }
  )
    .populate("collegeId", "name code")
    .populate("publishedCollegeIds", "name code");
  if (rec?.key?.startsWith("gridfs:")) {
    const rawId = rec.key.slice(7);
    if (mongoose.isValidObjectId(rawId)) {
      await recordingBucket().delete(new mongoose.Types.ObjectId(rawId)).catch(() => {});
    }
  } else if (rec?.key?.startsWith("local:")) {
    await fs.unlink(path.join(RECORDINGS_DIR, path.basename(rec.key.slice(6)))).catch(() => {});
  }
  if (!updated?.recordings?.length && updated?.recordingPublished) {
    await OnlineClass.updateOne({ _id: req.params.id }, { $set: { recordingPublished: false } });
  }
  ok(res, updated);
}));

export default r;
