import argon2 from "argon2";
import mongoose from "mongoose";
import { env } from "./env.js";
import { PERMISSIONS, ROLE_PERMISSIONS } from "./lib/authz.js";
import {
  AcademicYear, Assignment, Attendance, Attempt, Audit, College, Course, Department,
  Enrollment, Exam, FacultyAssignment, Notification, PermissionDef, PlacementProfile,
  ProctorEvent, Question, Result, RoleDef, Roles, Semester, Subject, Timetable, User, Video,
} from "./models.js";

await mongoose.connect(env.MONGO_URI);

// Seed permission catalog and role definitions
for (const key of PERMISSIONS) {
  await PermissionDef.updateOne({ key }, { $set: { key, module: key.split(":")[0] } }, { upsert: true });
}
for (const role of Roles) {
  await RoleDef.updateOne({ name: role }, { $setOnInsert: { name: role, label: role.replace("_", " "), permissions: ROLE_PERMISSIONS[role] } }, { upsert: true });
}

if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) throw new Error("Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD");
const h = (p: string) => argon2.hash(p, { type: argon2.argon2id });

if (!(await User.exists({ email: env.SEED_ADMIN_EMAIL.toLowerCase() }))) {
  await User.create({ name: "Super Admin", email: env.SEED_ADMIN_EMAIL, role: "super_admin", passwordHash: await h(env.SEED_ADMIN_PASSWORD) });
  console.log("super admin created");
}

// Migrate any legacy pre-multi-tenant records in DB cleanly
const legacyCol = await College.findOneAndUpdate(
  { code: "ALPHA" },
  { $setOnInsert: { name: "Alpha Engineering College", code: "ALPHA", domain: "alpha.edu", active: true } },
  { upsert: true, new: true }
);
await User.updateMany({ role: "admin" as any }, { $set: { role: "college_admin" } });
await User.updateMany({ role: { $ne: "super_admin" }, collegeId: { $exists: false } }, { $set: { collegeId: legacyCol._id } });
await Department.updateMany({ collegeId: { $exists: false } }, { $set: { collegeId: legacyCol._id } });
const rawDb = mongoose.connection.db!;
for (const colName of ["users", "subjects", "videos", "exams", "questions", "results"]) {
  const docs = await rawDb.collection(colName).find({ department: { $exists: true }, departmentId: { $exists: false } }).toArray();
  for (const d of docs) {
    await rawDb.collection(colName).updateOne({ _id: d._id }, { $set: { departmentId: d.department } });
  }
}
for (const m of [Subject, Video, Question, Exam, Attempt, Result, ProctorEvent, Audit, Notification, PlacementProfile]) {
  await (m as any).updateMany({ collegeId: { $exists: false } }, { $set: { collegeId: legacyCol._id } });
}

// Sync indexes cleanly (drop legacy non-tenant unique indexes on departments/subjects/users if present)
for (const [col, idx] of [["departments", "name_1"], ["departments", "code_1"], ["subjects", "code_1"], ["users", "rollNo_1"]] as const) {
  await rawDb.collection(col).dropIndex(idx).catch(() => {});
}
await Promise.all([College, Department, User, Subject, Course, AcademicYear, Semester, Enrollment, Attendance, Exam, Question].map(m => m.syncIndexes()));

if (env.SEED_DEMO === "true") {
  const pw = await h(env.SEED_ADMIN_PASSWORD);

  // College A (ALPHA)
  const cseA = await Department.findOneAndUpdate({ collegeId: legacyCol._id, code: "CSE" }, { name: "Computer Science", code: "CSE", collegeId: legacyCol._id }, { upsert: true, new: true });
  const eceA = await Department.findOneAndUpdate({ collegeId: legacyCol._id, code: "ECE" }, { name: "Electronics & Comm.", code: "ECE", collegeId: legacyCol._id }, { upsert: true, new: true });

  // College B (BETA)
  const beta = await College.findOneAndUpdate({ code: "BETA" }, { $setOnInsert: { name: "Beta Institute of Technology", code: "BETA", domain: "beta.edu", active: true } }, { upsert: true, new: true });
  const cseB = await Department.findOneAndUpdate({ collegeId: beta._id, code: "CSE" }, { name: "Computer Science", code: "CSE", collegeId: beta._id }, { upsert: true, new: true });

  const ensureUser = async (email: string, doc: any) =>
    User.findOneAndUpdate({ email }, { $setOnInsert: { ...doc, email, passwordHash: pw } }, { upsert: true, new: true });

  await ensureUser("college.admin@alpha.edu", { name: "Alpha College Admin", role: "college_admin", collegeId: legacyCol._id });
  const hodCse = await ensureUser("hod.cse@alpha.edu", { name: "Dr. Rao (HOD CSE)", role: "hod", collegeId: legacyCol._id, departmentId: cseA._id });
  await Department.findByIdAndUpdate(cseA._id, { hodId: hodCse._id });
  await ensureUser("hod.ece@alpha.edu", { name: "Dr. Nair (HOD ECE)", role: "hod", collegeId: legacyCol._id, departmentId: eceA._id });
  const facA = await ensureUser("demo.faculty@example.com", { name: "Demo Faculty", role: "faculty", collegeId: legacyCol._id, departmentId: cseA._id });
  const stuA = await ensureUser("demo.student@example.com", { name: "Demo Student", role: "student", rollNo: "DEMO001", collegeId: legacyCol._id, departmentId: cseA._id, year: 1, semester: 1 });

  await ensureUser("college.admin@beta.edu", { name: "Beta College Admin", role: "college_admin", collegeId: beta._id });
  await ensureUser("student@beta.edu", { name: "Beta Student", role: "student", rollNo: "BETA001", collegeId: beta._id, departmentId: cseB._id, year: 1, semester: 1 });

  const ay = await AcademicYear.findOneAndUpdate({ collegeId: legacyCol._id, name: "2026-2027" }, { $setOnInsert: { collegeId: legacyCol._id, name: "2026-2027", isCurrent: true } }, { upsert: true, new: true });
  const sem = await Semester.findOneAndUpdate({ collegeId: legacyCol._id, academicYearId: ay._id, number: 1 }, { $setOnInsert: { collegeId: legacyCol._id, academicYearId: ay._id, name: "Semester 1", number: 1, isCurrent: true } }, { upsert: true, new: true });
  const course = await Course.findOneAndUpdate({ collegeId: legacyCol._id, code: "BTECH-CSE" }, { $setOnInsert: { collegeId: legacyCol._id, departmentId: cseA._id, academicYearId: ay._id, semesterId: sem._id, name: "B.Tech Computer Science", code: "BTECH-CSE", year: 1, semester: 1 } }, { upsert: true, new: true });
  const sub = await Subject.findOneAndUpdate({ collegeId: legacyCol._id, code: "CS101" }, { $setOnInsert: { name: "Programming Fundamentals (DEMO)", code: "CS101", collegeId: legacyCol._id, departmentId: cseA._id, courseId: course._id, year: 1, semester: 1, facultyIds: [facA._id] } }, { upsert: true, new: true });

  await FacultyAssignment.updateOne({ collegeId: legacyCol._id, facultyId: facA._id, subjectId: sub._id }, { $setOnInsert: { collegeId: legacyCol._id, departmentId: cseA._id, facultyId: facA._id, courseId: course._id, subjectId: sub._id } }, { upsert: true });
  await Enrollment.updateOne({ collegeId: legacyCol._id, studentId: stuA._id, courseId: course._id }, { $setOnInsert: { collegeId: legacyCol._id, departmentId: cseA._id, studentId: stuA._id, courseId: course._id, subjectId: sub._id, academicYearId: ay._id, semesterId: sem._id } }, { upsert: true });

  if (!(await Timetable.exists({ collegeId: legacyCol._id, subjectId: sub._id }))) {
    await Timetable.create({ collegeId: legacyCol._id, departmentId: cseA._id, subjectId: sub._id, courseId: course._id, facultyId: facA._id, dayOfWeek: "Mon", startTime: "09:00", endTime: "10:00", room: "CS-101", year: 1, semester: 1 });
  }
  if (!(await Assignment.exists({ collegeId: legacyCol._id, subjectId: sub._id }))) {
    await Assignment.create({ collegeId: legacyCol._id, departmentId: cseA._id, courseId: course._id, subjectId: sub._id, facultyId: facA._id, title: "DEMO Lab 1 — Arrays & Loops", description: "Write a short summary or attach your solution PDF.", dueDate: new Date(Date.now() + 5 * 86400e3), maxMarks: 20, year: 1, semester: 1, published: true });
  }

  if (!(await Question.exists({ bank: "demo", collegeId: legacyCol._id }))) {
    const qs = await Question.insertMany([
      { bank: "demo", collegeId: legacyCol._id, departmentId: cseA._id, subjectId: sub._id, type: "mcq", text: "Which keyword declares a constant in JavaScript?", options: [{ id: "a", text: "var" }, { id: "b", text: "const", isCorrect: true }, { id: "c", text: "let" }], marks: 2, published: true },
      { bank: "demo", collegeId: legacyCol._id, departmentId: cseA._id, subjectId: sub._id, type: "truefalse", text: "Python is statically typed.", options: [{ id: "t", text: "True" }, { id: "f", text: "False", isCorrect: true }], marks: 1, published: true },
      { bank: "demo", collegeId: legacyCol._id, departmentId: cseA._id, subjectId: sub._id, type: "programming", text: "Read two integers and print their sum.", marks: 5, published: true, testCases: [{ input: "1 2\n", expected: "3", hidden: false }, { input: "10 25\n", expected: "35", hidden: true }] },
    ]);
    const now = Date.now();
    await Exam.create({ title: "DEMO Exam – Programming Basics", collegeId: legacyCol._id, departmentId: cseA._id, subjectId: sub._id, year: 1, semester: 1, startTime: new Date(now - 3600e3), endTime: new Date(now + 7 * 86400e3), durationMin: 30, totalMarks: 8, passMarks: 4, negativeMarking: 0.25, questions: qs.map(q => q._id), published: true });
  }

  console.log("multi-tenant demo data created (all 5 roles use SEED_ADMIN_PASSWORD)");
}

await mongoose.disconnect();
