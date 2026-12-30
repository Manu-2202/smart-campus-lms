import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import argon2 from "argon2";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-secret-minimum-32-characters-long-12345";
process.env.MONGO_URI = "mongodb://localhost:27017/smartcampus_test";
process.env.CLIENT_ORIGIN = "http://localhost:5173";

const { app } = await import("../src/app.js");
const { connection } = await import("../src/lib/queue.js");
const { hasPermission, verifyResourceOwnership } = await import("../src/lib/authz.js");
const {
  College, Department, User, Subject, Video, Question, Exam, Attempt, FileAsset,
} = await import("../src/models.js");

let server: http.Server;
let baseUrl = "";

class Client {
  cookies = new Map<string, string>();
  csrf = "";

  async req(method: string, path: string, body?: unknown, raw?: { buf: Buffer; type: string }) {
    if (method !== "GET" && !this.csrf) {
      await this.req("GET", "/api/auth/csrf");
    }
    const headers: Record<string, string> = {};
    if (this.cookies.size) headers["Cookie"] = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    if (method !== "GET") {
      headers["x-csrf-token"] = this.csrf;
      if (raw) headers["Content-Type"] = raw.type;
      else if (body !== undefined) headers["Content-Type"] = "application/json";
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: raw ? (raw.buf as any) : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookies = (res.headers as any).getSetCookie?.() ?? [];
    for (const sc of setCookies) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const k = pair.slice(0, eq).trim();
        const v = pair.slice(eq + 1).trim();
        this.cookies.set(k, v);
        if (k === "csrf") this.csrf = v;
      }
    }
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* binary/pdf */ }
    return { status: res.status, json, text };
  }

  async login(email: string, password: string) {
    const r = await this.req("POST", "/api/auth/login", { email, password });
    assert.equal(r.status, 200, `Login failed for ${email}: ${r.text}`);
    return r.json.data;
  }
}

let colA: any, colB: any, cseA: any, eceA: any, cseB: any;
let stuA: any, stuB: any, stuA2: any;
let vidA: any, matKeyA = "", examA: any;

before(async () => {
  await mongoose.connect(process.env.MONGO_URI!);
  await mongoose.connection.db!.dropDatabase();

  const pw = await argon2.hash("TestPass1234!", { type: argon2.argon2id });
  colA = await College.create({ name: "College Alpha", code: "COLA", active: true });
  colB = await College.create({ name: "College Beta", code: "COLB", active: true });

  cseA = await Department.create({ collegeId: colA._id, name: "CSE A", code: "CSEA" });
  eceA = await Department.create({ collegeId: colA._id, name: "ECE A", code: "ECEA" });
  cseB = await Department.create({ collegeId: colB._id, name: "CSE B", code: "CSEB" });

  await User.create({ name: "Super", email: "super@lms.test", role: "super_admin", passwordHash: pw });
  await User.create({ name: "Admin A", email: "adminA@lms.test", role: "college_admin", collegeId: colA._id, passwordHash: pw });
  await User.create({ name: "Admin B", email: "adminB@lms.test", role: "college_admin", collegeId: colB._id, passwordHash: pw });
  await User.create({ name: "HOD CSE A", email: "hod.cse@lms.test", role: "hod", collegeId: colA._id, departmentId: cseA._id, passwordHash: pw });
  await User.create({ name: "Faculty A", email: "facA@lms.test", role: "faculty", collegeId: colA._id, departmentId: cseA._id, passwordHash: pw });
  stuA = await User.create({ name: "Student A1", email: "stuA1@lms.test", role: "student", rollNo: "A01", collegeId: colA._id, departmentId: cseA._id, year: 1, passwordHash: pw });
  stuA2 = await User.create({ name: "Student A2", email: "stuA2@lms.test", role: "student", rollNo: "A02", collegeId: colA._id, departmentId: cseA._id, year: 1, passwordHash: pw });
  stuB = await User.create({ name: "Student B1", email: "stuB1@lms.test", role: "student", rollNo: "B01", collegeId: colB._id, departmentId: cseB._id, year: 1, passwordHash: pw });

  const subA = await Subject.create({ collegeId: colA._id, departmentId: cseA._id, name: "DSA", code: "CS201" });
  vidA = await Video.create({ collegeId: colA._id, departmentId: cseA._id, subjectId: subA._id, title: "Alpha Lecture", storageKey: "https://example.com/a.mp4", published: true });

  const q1 = await Question.create({
    collegeId: colA._id, departmentId: cseA._id, type: "mcq", text: "2+2?",
    options: [{ id: "o1", text: "3", isCorrect: false }, { id: "o2", text: "4", isCorrect: true }], marks: 2, published: true,
  });
  const q2 = await Question.create({
    collegeId: colA._id, departmentId: cseA._id, type: "programming", text: "Sum",
    marks: 5, published: true, testCases: [{ input: "1 2\n", expected: "3", hidden: false }, { input: "5 5\n", expected: "10", hidden: true }],
  });
  examA = await Exam.create({
    collegeId: colA._id, departmentId: cseA._id, title: "Alpha Exam",
    startTime: new Date(Date.now() - 60000), endTime: new Date(Date.now() + 3600000),
    durationMin: 30, questions: [q1._id, q2._id], eligibleStudents: [stuA._id, stuA2._id],
    policy: { requireCamera: false, requireMic: false }, published: true,
  });

  server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, () => resolve()));
  const addr = server.address() as any;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  connection.disconnect();
  await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});

test("Unit: hasPermission and verifyResourceOwnership enforce hierarchy and deny-by-default", () => {
  assert.equal(hasPermission(undefined, "exam:take"), false);
  assert.equal(hasPermission({ id: "1", role: "super_admin", permissions: [] }, "college:manage"), true);
  assert.equal(hasPermission({ id: "2", role: "college_admin", collegeId: "c1", permissions: [] }, "college:manage"), false);
  assert.equal(hasPermission({ id: "3", role: "student", collegeId: "c1", departmentId: "d1", permissions: [] }, "exam:create"), false);

  assert.throws(
    () => verifyResourceOwnership({ id: "2", role: "college_admin", collegeId: "c1", permissions: [] }, { collegeId: "c2" }),
    (e: any) => e.status === 403 && e.code === "TENANT_FORBIDDEN"
  );
  assert.throws(
    () => verifyResourceOwnership({ id: "4", role: "hod", collegeId: "c1", departmentId: "d1", permissions: [] }, { collegeId: "c1", departmentId: "d2" }),
    (e: any) => e.status === 403 && e.code === "DEPT_FORBIDDEN"
  );
});

test("Security: Super Admin can access College A and College B; College Admin cannot", async () => {
  const sa = new Client(); await sa.login("super@lms.test", "TestPass1234!");
  const cols = await sa.req("GET", "/api/colleges");
  assert.equal(cols.status, 200);
  assert.equal(cols.json.data.length, 2);

  const admA = new Client(); await admA.login("adminA@lms.test", "TestPass1234!");
  assert.equal((await admA.req("GET", "/api/colleges")).status, 403);
  assert.equal((await admA.req("GET", `/api/admin/departments?collegeId=${colB._id}`)).status, 403);
  assert.equal((await admA.req("GET", `/api/results/analytics?collegeId=${colB._id}`)).status, 403);

  // Attempting to tamper collegeId in POST body is rejected
  const spoof = await admA.req("POST", "/api/admin/departments", { collegeId: String(colB._id), name: "Hacked", code: "HCK" });
  assert.equal(spoof.status, 403);
});

test("Security: College A CSE HOD cannot access ECE department or College B", async () => {
  const hod = new Client(); await hod.login("hod.cse@lms.test", "TestPass1234!");
  const depts = await hod.req("GET", "/api/admin/departments");
  assert.equal(depts.status, 200);
  assert.equal(depts.json.data.length, 1);
  assert.equal(depts.json.data[0].code, "CSEA");

  // Direct API request to create a user in ECE or as college_admin is rejected
  assert.equal((await hod.req("POST", "/api/admin/users", { name: "Test Faculty", email: "x1@lms.test", password: "Password123!", role: "faculty", departmentId: String(eceA._id) })).status, 403);
  assert.equal((await hod.req("POST", "/api/admin/users", { name: "Test Admin", email: "x2@lms.test", password: "Password123!", role: "college_admin", departmentId: String(cseA._id) })).status, 403);
  assert.equal((await hod.req("GET", `/api/admin/users?departmentId=${eceA._id}`)).status, 403);
});

test("Security: College A Faculty cannot assign College B students or access College B data", async () => {
  const fac = new Client(); await fac.login("facA@lms.test", "TestPass1234!");
  const assignForeign = await fac.req("PUT", `/api/examinations/${examA._id}/assign`, { userIds: [String(stuB._id)], mode: "add" });
  assert.equal(assignForeign.status, 403);
  assert.equal((await fac.req("GET", `/api/admin/users?collegeId=${colB._id}`)).status, 403);

  // Super Admin can search users across all tutors (including by tutor/college name) and assign across tutors
  const sa = new Client(); await sa.login("super@lms.test", "TestPass1234!");
  const saSearch = await sa.req("GET", "/api/admin/users?role=student&search=BETA");
  assert.equal(saSearch.status, 200);
  assert.ok(saSearch.json.data.some((u: any) => String(u._id) === String(stuB._id)));
  assert.equal((await sa.req("PUT", `/api/examinations/${examA._id}/assign`, { userIds: [String(stuB._id)], mode: "add" })).status, 200);
  const stuBc = new Client(); await stuBc.login("stuB1@lms.test", "TestPass1234!");
  const availB = await stuBc.req("GET", "/api/examinations/available");
  assert.ok(availB.json.data.some((e: any) => String(e._id) === String(examA._id)));
  // Restore examA eligibility to original state
  assert.equal((await sa.req("PUT", `/api/examinations/${examA._id}/assign`, { userIds: [String(stuB._id)], mode: "remove" })).status, 200);
});

test("Security: Unauthorized video and uploaded PDF URLs do not expose College A files to College B", async () => {
  const fac = new Client(); await fac.login("facA@lms.test", "TestPass1234!");
  const up = await fac.req("POST", "/api/videos/materials/upload?filename=notes.pdf", undefined, { buf: Buffer.from("%PDF-1.4 test"), type: "application/pdf" });
  assert.equal(up.status, 200);
  matKeyA = up.json.data.url;
  assert.ok(matKeyA.startsWith("/api/videos/materials/file/"));

  const cB = new Client(); await cB.login("stuB1@lms.test", "TestPass1234!");
  assert.equal((await cB.req("GET", `/api/videos/${vidA._id}/play`)).status, 403);
  assert.equal((await cB.req("GET", matKeyA)).status, 403);

  const cA = new Client(); await cA.login("stuA1@lms.test", "TestPass1234!");
  assert.equal((await cA.req("GET", `/api/videos/${vidA._id}/play`)).status, 200);
  assert.equal((await cA.req("GET", matKeyA)).status, 200);
});

test("Security: Student A cannot access Student B attempt, cannot escalate role, and exam hides keys/hidden tests", async () => {
  const c1 = new Client(); await c1.login("stuA1@lms.test", "TestPass1234!");
  const c2 = new Client(); await c2.login("stuA2@lms.test", "TestPass1234!");

  // Role escalation via profile PATCH is ignored/rejected
  await c1.req("PATCH", "/api/auth/profile", { name: "Student A1 Updated", role: "super_admin", collegeId: String(colB._id) });
  const me = await c1.req("GET", "/api/auth/me");
  assert.equal(me.json.data.role, "student");
  assert.equal(me.json.data.collegeId, String(colA._id));

  // Start exam as Student A1
  const start = await c1.req("POST", `/api/examinations/${examA._id}/start`, {});
  assert.equal(start.status, 200);
  const attemptId = start.json.data.attemptId;

  // Student A2 cannot read or submit Student A1's attempt
  assert.equal((await c2.req("GET", `/api/examinations/attempts/${attemptId}`)).status, 403);
  assert.equal((await c2.req("POST", `/api/examinations/attempts/${attemptId}/submit`, {})).status, 403);

  // Answer keys (isCorrect) and hidden test cases must NOT be exposed
  const state = await c1.req("GET", `/api/examinations/attempts/${attemptId}`);
  assert.equal(state.status, 200);
  const mcq = state.json.data.questions.find((q: any) => q.type === "mcq");
  const code = state.json.data.questions.find((q: any) => q.type === "programming");
  assert.equal(mcq.options.some((o: any) => "isCorrect" in o), false);
  assert.equal(code.samples.length, 1);
  assert.equal(code.totalTestCases, 2);

  // Idempotent submission
  const sub1 = await c1.req("POST", `/api/examinations/attempts/${attemptId}/submit`, {});
  const sub2 = await c1.req("POST", `/api/examinations/attempts/${attemptId}/submit`, {});
  assert.equal(sub1.json.data.already, false);
  assert.equal(sub2.json.data.already, true);
  assert.equal(await Attempt.countDocuments({ _id: attemptId, status: "submitted" }), 1);
  void FileAsset;
});

test("Proctoring: Webcam/Mic consent, disconnect/multiple_faces tracking, NO screen recording, and immediate mobile phone termination + blocked re-entry", async () => {
  const admA = new Client(); await admA.login("adminA@lms.test", "TestPass1234!");
  const facA = new Client(); await facA.login("facA@lms.test", "TestPass1234!");
  const stu2 = new Client(); await stu2.login("stuA2@lms.test", "TestPass1234!");

  // Admin creates a monitored exam; attempting to set requireScreen: true is always stripped to false
  const created = await facA.req("POST", "/api/examinations", {
    title: "Proctored Coding Round",
    startTime: new Date(Date.now() - 60000).toISOString(),
    endTime: new Date(Date.now() + 3600000).toISOString(),
    durationMin: 45,
    maxAttempts: 3,
    questions: examA.questions.map(String),
    eligibleStudents: [String(stuA2._id)],
    policy: { requireCamera: true, requireMic: true, requireScreen: true },
    published: true,
  });
  assert.equal(created.status, 200);
  const monExamId = created.json.data._id;
  // Server derives durationMin strictly from (endTime - startTime)
  assert.equal(created.json.data.durationMin, 61);
  assert.equal(created.json.data.policy.requireScreen, false);
  assert.equal(created.json.data.policy.requireCamera, true);
  assert.equal(created.json.data.policy.requireMic, true);

  // Consent is required to start webcam/mic monitored exam
  const noConsent = await stu2.req("POST", `/api/examinations/${monExamId}/start`, { consent: false });
  assert.equal(noConsent.status, 400);

  const started = await stu2.req("POST", `/api/examinations/${monExamId}/start`, { consent: true });
  assert.equal(startStatusOk(started.status), true);
  const monAttemptId = started.json.data.attemptId;

  // Camera disconnect, restore, mic revoke, and multiple faces are logged without terminating
  const camLost = await stu2.req("POST", `/api/proctoring/attempts/${monAttemptId}/events`, { eventId: "evt-cam-001", type: "camera_lost" });
  assert.equal(camLost.status, 200);
  assert.equal(camLost.json.data.action, "none");

  const multi = await stu2.req("POST", `/api/proctoring/attempts/${monAttemptId}/events`, { eventId: "evt-multi-001", type: "multiple_faces" });
  assert.equal(multi.status, 200);
  assert.equal(multi.json.data.action, "none");

  const micRev = await stu2.req("POST", `/api/proctoring/attempts/${monAttemptId}/events`, { eventId: "evt-mic-001", type: "mic_revoked" });
  assert.equal(micRev.status, 200);

  // Mobile phone detected triggers IMMEDIATE termination on first detection
  const phoneEv = await stu2.req("POST", `/api/proctoring/attempts/${monAttemptId}/events`, {
    eventId: "evt-phone-001",
    type: "possible_phone",
    meta: { confidence: 0.89 },
  });
  assert.equal(phoneEv.status, 200);
  assert.equal(phoneEv.json.data.action, "terminated");
  assert.equal(phoneEv.json.data.terminationReason, "Terminated – Mobile Phone Detected");

  // Re-entering the same exam is permanently blocked even though maxAttempts=3
  const rejoin = await stu2.req("POST", `/api/examinations/${monExamId}/start`, { consent: true });
  assert.equal(rejoin.status, 403);
  assert.equal(rejoin.json.error.code, "TERMINATED");

  // Admin Monitor shows terminated session + mobileDetected=true
  const termSessions = await admA.req("GET", "/api/proctoring/sessions?mode=examination&filter=terminated");
  assert.equal(termSessions.status, 200);
  const rec = termSessions.json.data.find((s: any) => s.title === "Proctored Coding Round");
  assert.ok(rec);
  assert.equal(rec.status, "terminated");
  assert.equal(rec.mobileDetected, true);
  assert.equal(rec.terminationReason, "Terminated – Mobile Phone Detected");
  assert.ok(rec.suspiciousCount >= 4);
});

function startStatusOk(status: number) { return status === 200; }

test("Virtual Interview: Schedule, Join, Identity Verification, Evaluation, Mobile Termination, and Monitor Filters", async () => {
  const admA = new Client(); await admA.login("adminA@lms.test", "TestPass1234!");
  const admB = new Client(); await admB.login("adminB@lms.test", "TestPass1234!");
  const stu1 = new Client(); await stu1.login("stuA1@lms.test", "TestPass1234!");
  const stuB1 = new Client(); await stuB1.login("stuB1@lms.test", "TestPass1234!");

  const schedStart = new Date(Date.now() - 60000).toISOString();
  const schedEnd = new Date(Date.now() + 3600000).toISOString();

  // Schedule Interview 1 (completed flow)
  const iv1Res = await admA.req("POST", "/api/interviews", {
    title: "Technical Round 1",
    candidateId: String(stuA._id),
    scheduledAt: schedStart,
    endTime: schedEnd,
    durationMin: 30,
  });
  assert.equal(iv1Res.status, 200);
  const iv1Id = iv1Res.json.data._id;

  // Tenant isolation: College B admin/student cannot view or join College A interview
  assert.equal((await admB.req("GET", `/api/interviews/${iv1Id}`)).status, 403);
  assert.equal((await stuB1.req("POST", `/api/interviews/${iv1Id}/join`, { consent: true })).status, 403);

  // Candidate joins without consent -> 400; with consent -> 200 in_progress
  assert.equal((await stu1.req("POST", `/api/interviews/${iv1Id}/join`, { consent: false })).status, 400);
  const j1 = await stu1.req("POST", `/api/interviews/${iv1Id}/join`, { consent: true });
  assert.equal(j1.status, 200);
  assert.equal(j1.json.data.interview.status, "in_progress");

  // Interviewer verifies candidate identity and completes with rating/feedback
  const ver = await admA.req("POST", `/api/interviews/${iv1Id}/identity`, { verified: true });
  assert.equal(ver.status, 200);
  assert.equal(ver.json.data.identityVerified, true);

  const comp = await admA.req("POST", `/api/interviews/${iv1Id}/complete`, {
    feedback: "Strong algorithms and communication.",
    rating: 5,
    recommendation: "strong_hire",
  });
  assert.equal(comp.status, 200);
  assert.equal(comp.json.data.status, "completed");

  // Schedule Interview 2 (enforces examination-style mobile-phone & tab-switch restrictions + blocks re-entry)
  const iv2Res = await admA.req("POST", "/api/interviews", {
    title: "Technical Round 2",
    candidateId: String(stuA._id),
    scheduledAt: schedStart,
    endTime: schedEnd,
    durationMin: 30,
  });
  assert.equal(iv2Res.status, 200);
  const iv2Id = iv2Res.json.data._id;

  assert.equal((await stu1.req("POST", `/api/interviews/${iv2Id}/join`, { consent: true })).status, 200);
  const tb = await stu1.req("POST", `/api/interviews/${iv2Id}/events`, {
    eventId: "iv-tab-1",
    type: "tab_switch",
  });
  assert.equal(tb.status, 200);
  assert.equal(tb.json.data.action, "warning");

  const ph = await stu1.req("POST", `/api/interviews/${iv2Id}/events`, {
    eventId: "iv-phone-1",
    type: "possible_phone",
    meta: { confidence: 0.91 },
  });
  assert.equal(ph.status, 200);
  assert.equal(ph.json.data.action, "terminated");

  // Candidate cannot re-enter terminated interview
  const rejoinIv2 = await stu1.req("POST", `/api/interviews/${iv2Id}/join`, { consent: true });
  assert.equal(rejoinIv2.status, 403);

  // Monitor filters work for completed interviews
  const compList = await admA.req("GET", "/api/proctoring/sessions?mode=interview&filter=completed");
  assert.equal(compList.status, 200);
  assert.ok(compList.json.data.some((s: any) => s.title === "Technical Round 1" && s.status === "completed"));

  // Google Meet status & unconfigured guard (must never return secrets or fake Meet URLs)
  assert.equal((await stu1.req("GET", "/api/interviews/google/status")).status, 403);
  const gStat = await admA.req("GET", "/api/interviews/google/status");
  assert.equal(gStat.status, 200);
  assert.equal(gStat.json.data.clientSecret, undefined);
  assert.equal(gStat.json.data.refreshToken, undefined);

  // Virtual interviews always use the built-in LMS room cleanly even if createGoogleMeet: true is sent without Google OAuth
  const lmsOnlyRes = await admA.req("POST", "/api/interviews", {
    title: "Built-In LMS Room Test",
    candidateName: "External Candidate",
    candidateEmail: "ext@example.com",
    scheduledAt: schedStart,
    endTime: schedEnd,
    createGoogleMeet: true,
  });
  assert.equal(lmsOnlyRes.status, 200);
  assert.equal(lmsOnlyRes.json.data.googleEventId, undefined);
  assert.equal(lmsOnlyRes.json.data.googleMeetUrl, undefined);

  // Interview cancellation and cross-college email-share tenant isolation
  const iv3Res = await admA.req("POST", "/api/interviews", {
    title: "Cancel & Tenant Check Round",
    candidateName: "Jane Candidate",
    candidateEmail: "jane@example.com",
    scheduledAt: schedStart,
    endTime: schedEnd,
  });
  assert.equal(iv3Res.status, 200);
  assert.equal(iv3Res.json.data.googleEventId, undefined);
  const iv3Id = iv3Res.json.data._id;

  assert.equal((await admB.req("PATCH", `/api/interviews/${iv3Id}/cancel`, {})).status, 403);
  assert.equal((await admB.req("POST", `/api/interviews/${iv3Id}/share-email`, {})).status, 403);
  const canRes = await admA.req("PATCH", `/api/interviews/${iv3Id}/cancel`, {});
  assert.equal(canRes.status, 200);
  assert.equal(canRes.json.data.status, "cancelled");
});

test("Online Classes: Shared Google Meet guard, Student Enrollment, Edit/Cancel, and Cross-College Isolation", async () => {
  const admA = new Client(); await admA.login("adminA@lms.test", "TestPass1234!");
  const admB = new Client(); await admB.login("adminB@lms.test", "TestPass1234!");
  const stu1 = new Client(); await stu1.login("stuA1@lms.test", "TestPass1234!");
  const stuB1 = new Client(); await stuB1.login("stuB1@lms.test", "TestPass1234!");
  const startDt = new Date(Date.now() + 3600_000).toISOString();
  const endDt = new Date(Date.now() + 7200_000).toISOString();

  // Shared Google Meet guard (when refresh token is not configured in test env, returns 503 GOOGLE_NOT_CONFIGURED)
  const gStat = await admA.req("GET", "/api/interviews/google/status");
  assert.equal(gStat.status, 200);
  if (!gStat.json.data.configured) {
    const ocFail = await admA.req("POST", "/api/online-classes", {
      title: "DSA Google Meet Class",
      subject: "Algorithms",
      instructorName: "Prof. Ada",
      instructorEmail: "ada@collegea.edu",
      scheduledAt: startDt,
      endTime: endDt,
      assignedUsers: [String(stuA._id)],
      createGoogleMeet: true,
    });
    assert.equal(ocFail.status, 503);
    assert.equal(ocFail.json.error.code, "GOOGLE_NOT_CONFIGURED");
  }

  // Create Online Class (non-Meet baseline for persistence/tenant/enrollment verification)
  const ocRes = await admA.req("POST", "/api/online-classes", {
    title: "Algorithms Workshop",
    subject: "Computer Science",
    instructorName: "Prof. Ada",
    instructorEmail: "ada@collegea.edu",
    scheduledAt: startDt,
    endTime: endDt,
    assignedUsers: [String(stuA._id)],
    createGoogleMeet: false,
    notifyUsers: false,
  });
  assert.equal(ocRes.status, 200);
  const ocId = ocRes.json.data.item._id;
  assert.equal(ocRes.json.data.item.googleEventId, undefined);
  assert.equal(ocRes.json.data.item.subject, "Computer Science");

  // Tenant isolation: College B admin/student cannot view, edit, enroll, or cancel College A class
  assert.equal((await admB.req("GET", `/api/online-classes/${ocId}`)).status, 403);
  assert.equal((await stuB1.req("GET", `/api/online-classes/${ocId}`)).status, 403);
  assert.equal((await admB.req("PATCH", `/api/online-classes/${ocId}`, { title: "Hijacked" })).status, 403);
  assert.equal((await admB.req("PATCH", `/api/online-classes/${ocId}/cancel`, {})).status, 403);

  // Enrolled Student A can view the class in their list and directly
  const stuListA = await stu1.req("GET", "/api/online-classes");
  assert.equal(stuListA.status, 200);
  assert.ok(stuListA.json.data.some((x: any) => String(x._id) === ocId));
  const stuView = await stu1.req("GET", `/api/online-classes/${ocId}`);
  assert.equal(stuView.status, 200);
  assert.equal(stuView.json.data.title, "Algorithms Workshop");

  // Super Admin can enroll cross-tutor student (stuB) and stuB immediately sees & accesses it
  const sa = new Client(); await sa.login("super@lms.test", "TestPass1234!");
  assert.equal((await sa.req("POST", `/api/online-classes/${ocId}/enroll`, { studentIds: [String(stuA._id), String(stuB._id)], mode: "replace" })).status, 200);
  const stuListB = await stuB1.req("GET", "/api/online-classes");
  assert.ok(stuListB.json.data.some((x: any) => String(x._id) === ocId));
  assert.equal((await stuB1.req("GET", `/api/online-classes/${ocId}`)).status, 200);
  // Restore to stuA only before recording publish tests
  await admA.req("POST", `/api/online-classes/${ocId}/enroll`, { studentIds: [String(stuA._id)], mode: "replace" });

  // Dashboard metrics reflect real MongoDB data
  const dashRes = await admA.req("GET", "/api/online-classes/dashboard");
  assert.equal(dashRes.status, 200);
  assert.ok(dashRes.json.data.total >= 1);
  assert.ok(dashRes.json.data.totalEnrolledStudents >= 1);

  // Edit title/status and manage enrollments + cancel
  const updRes = await admA.req("PATCH", `/api/online-classes/${ocId}`, {
    title: "Algorithms Workshop v2",
    status: "live",
  });
  assert.equal(updRes.status, 200);
  assert.equal(updRes.json.data.title, "Algorithms Workshop v2");
  assert.equal(updRes.json.data.status, "live");

  const enrRes = await admA.req("POST", `/api/online-classes/${ocId}/enroll`, {
    studentIds: [String(stuB._id)],
    mode: "replace",
  });
  assert.equal(enrRes.status, 403); // Cross-college student rejected

  // Recording upload, Publish Class default-college & Super Admin multi-college publish
  const recUp = await admA.req(
    "POST",
    `/api/online-classes/${ocId}/recording?durationSec=10&filename=lecture.webm&sessionKey=live-sess-1`,
    undefined,
    { buf: Buffer.from("WEBM_MOCK_PARTIAL"), type: "video/webm;codecs=vp8,opus" }
  );
  assert.equal(recUp.status, 200);
  const recId = recUp.json.data.recording._id;
  assert.ok(recId);

  // Checkpoint update with the same sessionKey updates the same recording in-place rather than creating duplicates
  const recUpCheckpoint = await admA.req(
    "POST",
    `/api/online-classes/${ocId}/recording?durationSec=42&filename=lecture.webm&sessionKey=live-sess-1`,
    undefined,
    { buf: Buffer.from("WEBM_MOCK_RECORDING_BYTES"), type: "video/webm;codecs=vp8,opus" }
  );
  assert.equal(recUpCheckpoint.status, 200);
  assert.equal(String(recUpCheckpoint.json.data.recording._id), String(recId));
  assert.equal(recUpCheckpoint.json.data.item.recordings.length, 1);

  // Admin A sees it in Publish Class; Admin B cannot
  const listA = await admA.req("GET", "/api/online-classes/recordings/list");
  assert.equal(listA.status, 200);
  assert.ok(listA.json.data.some((x: any) => String(x._id) === ocId));
  const listB = await admB.req("GET", "/api/online-classes/recordings/list");
  assert.equal(listB.status, 200);
  assert.ok(!listB.json.data.some((x: any) => String(x._id) === ocId));

  // Admin A publishes -> defaults strictly to College A (even if targetCollegeIds includes College B!)
  const pubA = await admA.req("PATCH", `/api/online-classes/${ocId}/publish-recording`, {
    published: true,
    targetCollegeIds: [String(colB._id)],
  });
  assert.equal(pubA.status, 200);
  assert.equal(pubA.json.data.recordingPublished, true);
  assert.equal(pubA.json.data.publishedCollegeIds.length, 1);
  assert.equal(String(pubA.json.data.publishedCollegeIds[0]._id ?? pubA.json.data.publishedCollegeIds[0]), String(colA._id));

  // Student A sees published recording; Student B is still blocked (403 on stream & excluded from published list)
  const stuPubA = await stu1.req("GET", "/api/online-classes/recordings/published");
  assert.equal(stuPubA.status, 200);
  assert.ok(stuPubA.json.data.some((x: any) => String(x._id) === ocId));
  const stuPubB1 = await stuB1.req("GET", "/api/online-classes/recordings/published");
  assert.equal(stuPubB1.status, 200);
  assert.ok(!stuPubB1.json.data.some((x: any) => String(x._id) === ocId));
  assert.equal((await stuB1.req("GET", `/api/online-classes/${ocId}/recording/${recId}`)).status, 403);

  // Super Admin selects remaining College B too -> Student B now sees & streams the recording cleanly
  const pubSA = await sa.req("PATCH", `/api/online-classes/${ocId}/publish-recording`, {
    published: true,
    targetCollegeIds: [String(colB._id)],
  });
  assert.equal(pubSA.status, 200);
  assert.equal(pubSA.json.data.publishedCollegeIds.length, 2);
  const stuPubB2 = await stuB1.req("GET", "/api/online-classes/recordings/published");
  assert.equal(stuPubB2.status, 200);
  assert.ok(stuPubB2.json.data.some((x: any) => String(x._id) === ocId));
  assert.equal((await stuB1.req("GET", `/api/online-classes/${ocId}/recording/${recId}`)).status, 200);

  // Upload a second newer recording -> verify Last Come First Served (LIFO) ordering on recordings
  const recUp2 = await admA.req(
    "POST",
    `/api/online-classes/${ocId}/recording?durationSec=15&filename=part2.webm`,
    undefined,
    { buf: Buffer.from("WEBM_NEWER_CLIP_BYTES"), type: "video/webm;codecs=vp8,opus" }
  );
  assert.equal(recUp2.status, 200);
  const recId2 = recUp2.json.data.recording._id;
  const listA2 = await admA.req("GET", "/api/online-classes/recordings/list");
  assert.equal(listA2.status, 200);
  const ocRecs = listA2.json.data.find((x: any) => String(x._id) === ocId)?.recordings ?? [];
  assert.equal(ocRecs.length, 2);
  assert.equal(String(ocRecs[0]._id), String(recId2));

  // Targeted universal-search publish -> only selected student (stuB) can view & stream when targetUserIds is set
  const pubTargeted = await sa.req("PATCH", `/api/online-classes/${ocId}/publish-recording`, {
    published: true,
    targetUserIds: [String(stuB._id)],
  });
  assert.equal(pubTargeted.status, 200);
  const stuAPubBlocked = await stu1.req("GET", "/api/online-classes/recordings/published");
  assert.ok(!stuAPubBlocked.json.data.some((x: any) => String(x._id) === ocId));
  assert.equal((await stu1.req("GET", `/api/online-classes/${ocId}/recording/${recId}`)).status, 403);
  const stuBPubOk = await stuB1.req("GET", "/api/online-classes/recordings/published");
  assert.ok(stuBPubOk.json.data.some((x: any) => String(x._id) === ocId));
  assert.equal((await stuB1.req("GET", `/api/online-classes/${ocId}/recording/${recId}`)).status, 200);

  // Email invitation sharing uses the LMS website classroom link (does NOT require a Google Meet link)
  const shareRes = await admA.req("POST", `/api/online-classes/${ocId}/share-email`, {});
  assert.equal(shareRes.status, 200);
  assert.ok(String(shareRes.json.data.classUrl).endsWith(`/class/${ocId}`));

  const cancelRes = await admA.req("PATCH", `/api/online-classes/${ocId}/cancel`, {});
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.json.data.status, "cancelled");
});

test("Security & Logs: One device active per user session and user logins appear in worker-logs", async () => {
  const dev1 = new Client();
  await dev1.login("stuA1@lms.test", "TestPass1234!");
  assert.equal((await dev1.req("GET", "/api/auth/me")).status, 200);

  // Logging in on a second device immediately replaces device 1's active session
  const dev2 = new Client();
  await dev2.login("stuA1@lms.test", "TestPass1234!");
  assert.equal((await dev2.req("GET", "/api/auth/me")).status, 200);

  const kicked = await dev1.req("GET", "/api/auth/me");
  assert.equal(kicked.status, 401);
  assert.equal(kicked.json?.error?.code, "SESSION_REPLACED");

  // Logout ends active session cleanly
  assert.equal((await dev2.req("POST", "/api/auth/logout", {})).status, 200);
  assert.equal((await dev2.req("GET", "/api/auth/me")).status, 401);

  // Admin logs tab includes User/Student logins when role=all
  const sa = new Client();
  await sa.login("super@lms.test", "TestPass1234!");
  const logsRes = await sa.req("GET", "/api/admin/worker-logs?role=all");
  assert.equal(logsRes.status, 200);
  const sessions = logsRes.json.data.sessions ?? [];
  assert.ok(sessions.some((s: any) => s.email === "stua1@lms.test" && s.role === "student"));
});
