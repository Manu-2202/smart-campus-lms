import { Server } from "socket.io";
import http from "node:http";
import jwt from "jsonwebtoken";
import { env } from "../env.js";
import { Attempt, Interview, OnlineClass, User } from "../models.js";
import { normalizeRole } from "./http.js";

let io: Server | null = null;

type LiveCamEntry = {
  socketId: string;
  userId: string;
  name: string;
  rollNo?: string;
  collegeId: string;
  departmentId?: string;
  kind: "exam" | "interview";
  sessionId: string;
  title: string;
  startedAt: string;
};

const liveCams = new Map<string, LiveCamEntry>();

function canStaffWatch(u: { id: string; role: string; collegeId?: string; departmentId?: string }, cam: LiveCamEntry) {
  if (!["super_admin", "college_admin", "hod", "faculty"].includes(u.role)) return false;
  if (u.role === "super_admin") return true;
  if (String(u.collegeId ?? "") !== cam.collegeId) return false;
  if ((u.role === "hod" || u.role === "faculty") && u.departmentId && cam.departmentId && String(u.departmentId) !== cam.departmentId) {
    return false;
  }
  return true;
}

export function initSockets(server: http.Server) {
  const origins = [
    ...env.CLIENT_ORIGIN.split(",").map(s => s.trim().replace(/\/$/, "")).filter(Boolean),
    ...(env.RENDER_EXTERNAL_URL ? [env.RENDER_EXTERNAL_URL.trim().replace(/\/$/, "")] : []),
  ];
  io = new Server(server, { cors: { origin: origins.length <= 1 ? (origins[0] || true) : origins, credentials: true } });
  io.use(async (socket, next) => {
    try {
      const raw = socket.handshake.headers.cookie ?? "";
      const sid = raw.split(";").map(s => s.trim()).find(s => s.startsWith("sid="))?.slice(4);
      const p = jwt.verify(decodeURIComponent(sid ?? ""), env.JWT_SECRET) as { sub: string; sid?: string };
      const u = await User.findById(p.sub).select("name rollNo active role deletedAt collegeId departmentId activeSessionId");
      if (!u || !u.active || u.deletedAt) return next(new Error("unauthorized"));
      if (!u.activeSessionId || !p.sid || String(p.sid) !== String(u.activeSessionId)) {
        return next(new Error("session_replaced"));
      }
      const role = normalizeRole(u.role);
      (socket.data as any).sessionId = p.sid;
      (socket.data as any).user = {
        id: String(u._id),
        name: u.name,
        rollNo: u.rollNo,
        role,
        collegeId: u.collegeId ? String(u.collegeId) : undefined,
        departmentId: u.departmentId ? String(u.departmentId) : undefined,
      };
      next();
    } catch { next(new Error("unauthorized")); }
  });
  io.on("connection", (s) => {
    const u = (s.data as any).user;
    s.join(`user:${u.id}`);
    if (u.collegeId) s.join(`college:${u.collegeId}`);
    if (u.role === "super_admin") s.join("monitor:global");
    else if (u.role === "college_admin" && u.collegeId) s.join(`monitor:college:${u.collegeId}`);
    else if ((u.role === "hod" || u.role === "faculty") && u.collegeId && u.departmentId) {
      s.join(`monitor:dept:${u.collegeId}:${u.departmentId}`);
    }
    // Advisory only: the REST API stays authoritative for timers and state.
    s.on("sync", (cb) => typeof cb === "function" && cb(Date.now()));

    // WebRTC Virtual Interview signaling (strictly verified per tenant & participant)
    s.on("interview:join", async (interviewId: string, cb?: (r: any) => void) => {
      try {
        const iv = await Interview.findOne({ _id: interviewId, deletedAt: { $exists: false } }).select("collegeId candidate interviewer status");
        if (!iv) return cb?.({ ok: false, error: "Not found" });
        if (iv.status === "terminated") return cb?.({ ok: false, error: "Terminated" });
        if (u.role !== "super_admin" && String(iv.collegeId) !== String(u.collegeId)) return cb?.({ ok: false, error: "Forbidden" });
        const allowed = u.role === "super_admin" || u.role === "college_admin" || String(iv.candidate) === u.id || String(iv.interviewer) === u.id;
        if (!allowed) return cb?.({ ok: false, error: "Forbidden" });
        const room = `interview:${interviewId}`;
        await s.join(room);
        (s.data as any).interviewRoom = room;
        s.to(room).emit("interview:peer-joined", { userId: u.id, role: String(iv.candidate) === u.id ? "candidate" : "interviewer" });
        cb?.({ ok: true });
      } catch { cb?.({ ok: false, error: "Error joining room" }); }
    });

    const relay = (ev: string) => {
      s.on(ev, (data: any) => {
        const room = `interview:${data?.interviewId}`;
        if ((s.data as any).interviewRoom === room) s.to(room).emit(ev, { ...data, from: u.id });
      });
    };
    relay("webrtc:ready");
    relay("webrtc:offer");
    relay("webrtc:answer");
    relay("webrtc:ice");
    relay("interview:media-state");
    relay("interview:hand");

    s.on("interview:chat", (d: { interviewId: string; text: string }) => {
      const room = `interview:${d?.interviewId}`;
      if ((s.data as any).interviewRoom === room && d?.text?.trim()) {
        io?.to(room).emit("interview:chat", {
          id: Date.now() + "-" + Math.random().toString(36).slice(2, 6),
          name: u.name,
          role: u.role,
          text: d.text.trim().slice(0, 500),
          at: new Date().toISOString(),
        });
      }
    });

    // Live Camera Monitoring (WebRTC peer-to-peer stream to authorized staff; zero recording/storage)
    s.on("cam:register", async (payload: { kind: "exam" | "interview"; sessionId: string }, cb?: (r: any) => void) => {
      try {
        if (!payload?.sessionId) return cb?.({ ok: false });
        let entry: LiveCamEntry | null = null;
        if (payload.kind === "exam") {
          const att = await Attempt.findOne({ _id: payload.sessionId, student: u.id, status: "in_progress" })
            .populate("exam", "title");
          if (!att) return cb?.({ ok: false });
          entry = {
            socketId: s.id,
            userId: u.id,
            name: u.name,
            rollNo: u.rollNo,
            collegeId: String(att.collegeId),
            departmentId: att.departmentId ? String(att.departmentId) : undefined,
            kind: "exam",
            sessionId: String(att._id),
            title: (att.exam as any)?.title ?? "Examination",
            startedAt: att.startedAt ? new Date(att.startedAt).toISOString() : new Date().toISOString(),
          };
        } else if (payload.kind === "interview") {
          const iv = await Interview.findOne({
            _id: payload.sessionId,
            candidate: u.id,
            status: { $in: ["scheduled", "in_progress"] },
            deletedAt: { $exists: false },
          });
          if (!iv) return cb?.({ ok: false });
          entry = {
            socketId: s.id,
            userId: u.id,
            name: u.name,
            rollNo: u.rollNo,
            collegeId: String(iv.collegeId),
            departmentId: iv.departmentId ? String(iv.departmentId) : undefined,
            kind: "interview",
            sessionId: String(iv._id),
            title: iv.title,
            startedAt: iv.startedAt ? new Date(iv.startedAt).toISOString() : new Date().toISOString(),
          };
        }
        if (!entry) return cb?.({ ok: false });
        liveCams.set(s.id, entry);
        emitMonitor("cams:changed", { socketId: s.id, action: "up" }, { collegeId: entry.collegeId, departmentId: entry.departmentId });
        cb?.({ ok: true });
      } catch {
        cb?.({ ok: false });
      }
    });

    s.on("cam:unregister", () => {
      const prev = liveCams.get(s.id);
      if (prev) {
        liveCams.delete(s.id);
        emitMonitor("cams:changed", { socketId: s.id, action: "down" }, { collegeId: prev.collegeId, departmentId: prev.departmentId });
      }
    });

    s.on("cams:list", (filter: { collegeId?: string } | undefined, cb?: (list: LiveCamEntry[]) => void) => {
      if (typeof cb !== "function") return;
      if (!["super_admin", "college_admin", "hod", "faculty"].includes(u.role)) return cb([]);
      const list: LiveCamEntry[] = [];
      for (const cam of liveCams.values()) {
        if (!canStaffWatch(u, cam)) continue;
        if (u.role === "super_admin" && filter?.collegeId && cam.collegeId !== filter.collegeId) continue;
        list.push(cam);
      }
      cb(list);
    });

    s.on("cam:request", (data: { targetSocketId: string }) => {
      const cam = liveCams.get(data?.targetSocketId);
      if (!cam || !canStaffWatch(u, cam)) return;
      io?.to(cam.socketId).emit("cam:request", { watcherSocketId: s.id });
    });

    s.on("cam:offer", (data: { to: string; sdp: any; sessionId?: string }) => {
      const cam = liveCams.get(s.id);
      if (!cam || !data?.to) return;
      const target = io?.sockets.sockets.get(data.to);
      const tu = (target?.data as any)?.user;
      if (!tu || !canStaffWatch(tu, cam)) return;
      io?.to(data.to).emit("cam:offer", { from: s.id, sdp: data.sdp, sessionId: cam.sessionId });
    });

    s.on("cam:answer", (data: { to: string; sdp: any }) => {
      const cam = liveCams.get(data?.to);
      if (!cam || !canStaffWatch(u, cam)) return;
      io?.to(cam.socketId).emit("cam:answer", { from: s.id, sdp: data.sdp });
    });

    s.on("cam:ice", (data: { to: string; candidate: any }) => {
      if (!data?.to || !data?.candidate) return;
      // Only allow relaying between an active cam socket and an authorized staff watcher
      const asCam = liveCams.get(s.id);
      if (asCam) {
        const target = io?.sockets.sockets.get(data.to);
        const tu = (target?.data as any)?.user;
        if (tu && canStaffWatch(tu, asCam)) io?.to(data.to).emit("cam:ice", { from: s.id, candidate: data.candidate });
        return;
      }
      const targetCam = liveCams.get(data.to);
      if (targetCam && canStaffWatch(u, targetCam)) {
        io?.to(targetCam.socketId).emit("cam:ice", { from: s.id, candidate: data.candidate });
      }
    });

    // Live Online Classroom multi-peer WebRTC signaling
    s.on("class:join", async (classId: string, cb?: (r: any) => void) => {
      try {
        const oc = await OnlineClass.findById(classId).lean();
        if (!oc || oc.status === "cancelled") return cb?.({ ok: false });
        const isAssignedStu = u.role === "student" && Array.isArray(oc.assignedUsers) && oc.assignedUsers.some(id => String(id) === u.id);
        if (u.role !== "super_admin" && !isAssignedStu && String(oc.collegeId) !== String(u.collegeId)) return cb?.({ ok: false });
        if (u.role === "student" && Array.isArray(oc.assignedUsers) && oc.assignedUsers.length > 0 && !isAssignedStu) {
          return cb?.({ ok: false });
        }
        const room = `class:${classId}`;
        // Replace any stale/duplicate socket for the same user account in this room
        for (const sid of [...(io?.sockets.adapter.rooms.get(room) ?? [])]) {
          if (sid === s.id) continue;
          const sock = io?.sockets.sockets.get(sid);
          const pu = (sock?.data as any)?.user;
          if (sock && pu && String(pu.id) === String(u.id)) {
            sock.leave(room);
            io?.to(room).emit("class:peer-left", { socketId: sid });
          }
        }
        s.join(room);
        if (!(s.data as any).classMedia) (s.data as any).classMedia = { mic: true, cam: true, sharing: false, hand: false };
        const seenUserIds = new Set<string>([String(u.id)]);
        const peers: { socketId: string; userId: string; name: string; role: string; mic: boolean; cam: boolean; sharing: boolean; hand: boolean }[] = [];
        for (const sid of io?.sockets.adapter.rooms.get(room) ?? []) {
          if (sid === s.id) continue;
          const sock = io?.sockets.sockets.get(sid);
          const pu = (sock?.data as any)?.user;
          if (pu && !seenUserIds.has(String(pu.id))) {
            seenUserIds.add(String(pu.id));
            const m = (sock?.data as any)?.classMedia ?? { mic: true, cam: true, sharing: false, hand: false };
            peers.push({ socketId: sid, userId: pu.id, name: pu.name, role: pu.role, mic: !!m.mic, cam: !!m.cam, sharing: !!m.sharing, hand: !!m.hand });
          }
        }
        const curM = (s.data as any).classMedia;
        s.to(room).emit("class:peer-joined", { socketId: s.id, userId: u.id, name: u.name, role: u.role, mic: !!curM.mic, cam: !!curM.cam, sharing: !!curM.sharing, hand: !!curM.hand });
        cb?.({ ok: true, peers });
      } catch {
        cb?.({ ok: false });
      }
    });

    s.on("class:leave", (classId: string) => {
      s.leave(`class:${classId}`);
      s.to(`class:${classId}`).emit("class:peer-left", { socketId: s.id });
    });

    s.on("class:offer", (d: { to: string; sdp: any; classId: string }) => {
      if (d?.to) io?.to(d.to).emit("class:offer", { from: s.id, userId: u.id, name: u.name, role: u.role, sdp: d.sdp });
    });
    s.on("class:answer", (d: { to: string; sdp: any }) => {
      if (d?.to) io?.to(d.to).emit("class:answer", { from: s.id, sdp: d.sdp });
    });
    s.on("class:ice", (d: { to: string; candidate: any }) => {
      if (d?.to) io?.to(d.to).emit("class:ice", { from: s.id, candidate: d.candidate });
    });
    s.on("class:media-state", (d: { classId: string; mic: boolean; cam: boolean; sharing?: boolean }) => {
      (s.data as any).classMedia = { ...((s.data as any).classMedia ?? {}), mic: !!d.mic, cam: !!d.cam, sharing: !!d.sharing };
      if (d?.classId) s.to(`class:${d.classId}`).emit("class:media-state", { socketId: s.id, mic: !!d.mic, cam: !!d.cam, sharing: !!d.sharing });
    });
    s.on("class:hand", (d: { classId: string; raised: boolean }) => {
      (s.data as any).classMedia = { ...((s.data as any).classMedia ?? {}), hand: !!d.raised };
      if (d?.classId) io?.to(`class:${d.classId}`).emit("class:hand", { socketId: s.id, raised: !!d.raised });
    });
    s.on("class:end", async (classId: string) => {
      try {
        if (!classId || !["super_admin", "college_admin", "hod", "faculty"].includes(u.role)) return;
        const oc = await OnlineClass.findById(classId).select("collegeId").lean();
        if (!oc) return;
        if (u.role !== "super_admin" && String(oc.collegeId) !== String(u.collegeId)) return;
        io?.to(`class:${classId}`).emit("class:ended", { by: u.name });
      } catch { /* ignore */ }
    });
    s.on("class:chat", (d: { classId: string; text: string }) => {
      if (d?.classId && d?.text?.trim()) {
        io?.to(`class:${d.classId}`).emit("class:chat", {
          id: Date.now() + "-" + Math.random().toString(36).slice(2, 6),
          name: u.name,
          role: u.role,
          text: d.text.trim().slice(0, 500),
          at: new Date().toISOString(),
        });
      }
    });

    s.on("disconnecting", () => {
      for (const room of s.rooms) {
        if (room.startsWith("class:")) s.to(room).emit("class:peer-left", { socketId: s.id });
      }
    });

    s.on("disconnect", () => {
      const prev = liveCams.get(s.id);
      if (prev) {
        liveCams.delete(s.id);
        emitMonitor("cams:changed", { socketId: s.id, action: "down" }, { collegeId: prev.collegeId, departmentId: prev.departmentId });
      }
    });
  });

  // Auto-close abandoned live classes whose scheduled end + 12 minutes passed with 0 active participants
  setInterval(async () => {
    try {
      const now = Date.now();
      const liveRows = await OnlineClass.find({
        status: "live",
        deletedAt: { $exists: false },
      }).select("_id scheduledAt endTime durationMin").limit(50).lean();
      for (const c of liveRows) {
        const endTs = c.endTime
          ? new Date(c.endTime).getTime()
          : new Date(c.scheduledAt).getTime() + (c.durationMin || 60) * 60_000;
        if (now < endTs + 12 * 60_000) continue;
        const roomSize = io?.sockets.adapter.rooms.get(`class:${String(c._id)}`)?.size ?? 0;
        if (roomSize === 0) {
          await OnlineClass.updateOne({ _id: c._id, status: "live" }, { $set: { status: "completed" } });
        }
      }
    } catch { /* ignore sweeper error */ }
  }, 30_000).unref();
}

export const emitMonitor = (ev: string, payload: unknown, tenant?: { collegeId?: string; departmentId?: string }) => {
  if (!io) return;
  let target = io.to("monitor:global");
  if (tenant?.collegeId) target = target.to(`monitor:college:${tenant.collegeId}`);
  if (tenant?.collegeId && tenant?.departmentId) target = target.to(`monitor:dept:${tenant.collegeId}:${tenant.departmentId}`);
  target.emit(ev, payload);
};

export const emitUser = (userId: string, ev: string, payload: unknown) => io?.to(`user:${userId}`).emit(ev, payload);
export const kickReplacedSessions = (userId: string, activeSessionId: string, payload: { device?: string; message: string }) => {
  if (!io) return;
  for (const sid of [...(io.sockets.adapter.rooms.get(`user:${userId}`) ?? [])]) {
    const sock = io.sockets.sockets.get(sid);
    if (!sock) continue;
    if (String((sock.data as any).sessionId ?? "") !== String(activeSessionId)) {
      sock.emit("session:replaced", payload);
      setTimeout(() => { try { sock.disconnect(true); } catch { /* ignore */ } }, 250);
    }
  }
};
export const emitCollege = (collegeId: string, ev: string, payload: unknown) => io?.to(`college:${collegeId}`).emit(ev, payload);
export const emitInterview = (interviewId: string, ev: string, payload: unknown) => io?.to(`interview:${interviewId}`).emit(ev, payload);
