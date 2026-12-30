import mongoose, { Schema, model, Types } from "mongoose";
const T = { timestamps: true };
const ref = (r: string) => ({ type: Schema.Types.ObjectId, ref: r });

export const Roles = ["super_admin", "college_admin", "hod", "faculty", "student"] as const;
export type Role = (typeof Roles)[number];
export const QTypes = ["mcq", "multi", "truefalse", "fill", "short", "descriptive", "programming", "image"] as const;

export const College = model("College", new Schema({
  name: { type: String, required: true },
  code: { type: String, required: true, unique: true, uppercase: true, trim: true },
  domain: String,
  address: String,
  phone: String,
  email: String,
  active: { type: Boolean, default: true, index: true },
  settings: {
    allowStudentSelfEdit: { type: Boolean, default: true },
    defaultMaxAttempts: { type: Number, default: 1 },
  },
  deletedAt: Date,
}, T));

const deptSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  name: { type: String, required: true },
  code: { type: String, required: true, uppercase: true, trim: true },
  hodId: ref("User"),
  active: { type: Boolean, default: true },
  deletedAt: Date,
}, T);
deptSchema.index({ collegeId: 1, code: 1 }, { unique: true });
deptSchema.index({ collegeId: 1, name: 1 });
export const Department = model("Department", deptSchema);

export const PermissionDef = model("Permission", new Schema({
  key: { type: String, required: true, unique: true },
  description: String,
  module: String,
}, T));

export const RoleDef = model("Role", new Schema({
  name: { type: String, enum: Roles, required: true, unique: true },
  label: String,
  permissions: [String],
}, T));

export const PlatformSetting = model("PlatformSetting", new Schema({
  key: { type: String, required: true, unique: true },
  value: Schema.Types.Mixed,
  updatedBy: ref("User"),
}, T));

const userSchema = new Schema({
  collegeId: { ...ref("College"), index: true }, // null only for super_admin
  departmentId: { ...ref("Department"), index: true },
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: Roles, required: true, index: true },
  permissions: [String], // optional per-user overrides
  active: { type: Boolean, default: true },
  deletedAt: Date,
  activeSessionId: String,
  failedLogins: { type: Number, default: 0 },
  lockUntil: Date,
  rollNo: { type: String, trim: true },
  employeeId: { type: String, trim: true },
  year: Number,
  semester: Number,
  batch: String,
  phone: String,
  uiTheme: {
    accent: { type: String, default: "indigo" },
    surface: { type: String, default: "clean" },
    mode: { type: String, default: "light" },
    customHex: String,
  },
}, T);
userSchema.index({ collegeId: 1, role: 1, departmentId: 1 });
userSchema.index({ collegeId: 1, rollNo: 1 }, { unique: true, partialFilterExpression: { rollNo: { $type: "string" } } });
export const User = model("User", userSchema);

const aySchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  name: { type: String, required: true },
  startDate: Date,
  endDate: Date,
  isCurrent: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
}, T);
aySchema.index({ collegeId: 1, name: 1 }, { unique: true });
export const AcademicYear = model("AcademicYear", aySchema);

const semSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  academicYearId: { ...ref("AcademicYear"), required: true },
  name: { type: String, required: true },
  number: { type: Number, required: true },
  startDate: Date,
  endDate: Date,
  isCurrent: { type: Boolean, default: false },
}, T);
semSchema.index({ collegeId: 1, academicYearId: 1, number: 1 }, { unique: true });
export const Semester = model("Semester", semSchema);

const courseSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  academicYearId: ref("AcademicYear"),
  semesterId: ref("Semester"),
  name: { type: String, required: true },
  code: { type: String, required: true, uppercase: true, trim: true },
  credits: { type: Number, default: 3 },
  year: Number,
  semester: Number,
  description: String,
  active: { type: Boolean, default: true },
}, T);
courseSchema.index({ collegeId: 1, code: 1 }, { unique: true });
export const Course = model("Course", courseSchema);

const subjSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  courseId: ref("Course"),
  semesterId: ref("Semester"),
  name: { type: String, required: true },
  code: { type: String, required: true, uppercase: true, trim: true },
  semester: Number,
  year: Number,
  facultyIds: [ref("User")],
}, T);
subjSchema.index({ collegeId: 1, code: 1 }, { unique: true });
export const Subject = model("Subject", subjSchema);

const enrollSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  studentId: { ...ref("User"), required: true, index: true },
  courseId: ref("Course"),
  subjectId: ref("Subject"),
  academicYearId: ref("AcademicYear"),
  semesterId: ref("Semester"),
  batch: String,
  status: { type: String, enum: ["active", "completed", "dropped"], default: "active" },
}, T);
enrollSchema.index({ collegeId: 1, studentId: 1, courseId: 1 }, { unique: true, partialFilterExpression: { courseId: { $exists: true } } });
export const Enrollment = model("Enrollment", enrollSchema);

const faSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  facultyId: { ...ref("User"), required: true, index: true },
  courseId: ref("Course"),
  subjectId: { ...ref("Subject"), required: true },
  academicYearId: ref("AcademicYear"),
  semesterId: ref("Semester"),
  batch: String,
  section: String,
}, T);
faSchema.index({ collegeId: 1, facultyId: 1, subjectId: 1, batch: 1 });
export const FacultyAssignment = model("FacultyAssignment", faSchema);

const spSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  userId: { ...ref("User"), required: true, unique: true },
  rollNo: String,
  batch: String,
  year: Number,
  semester: Number,
  guardianPhone: String,
  address: String,
}, T);
export const StudentProfile = model("StudentProfile", spSchema);

const fpSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  userId: { ...ref("User"), required: true, unique: true },
  employeeId: String,
  designation: String,
  qualification: String,
  specialization: String,
}, T);
export const FacultyProfile = model("FacultyProfile", fpSchema);

const attSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  subjectId: { ...ref("Subject"), required: true, index: true },
  courseId: ref("Course"),
  facultyId: { ...ref("User"), required: true },
  date: { type: String, required: true }, // YYYY-MM-DD
  batch: { type: String, default: "ALL" },
  records: [{ _id: false, studentId: { ...ref("User"), required: true }, status: { type: String, enum: ["present", "absent", "late", "excused"], default: "present" }, remark: String }],
}, T);
attSchema.index({ collegeId: 1, subjectId: 1, date: 1, batch: 1 }, { unique: true });
export const Attendance = model("Attendance", attSchema);

const ttSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  subjectId: { ...ref("Subject"), required: true },
  courseId: ref("Course"),
  facultyId: ref("User"),
  dayOfWeek: { type: String, enum: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], required: true },
  startTime: { type: String, required: true },
  endTime: { type: String, required: true },
  room: String,
  batch: String,
  year: Number,
  semester: Number,
}, T);
ttSchema.index({ collegeId: 1, departmentId: 1, dayOfWeek: 1 });
export const Timetable = model("Timetable", ttSchema);

const matSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  courseId: ref("Course"),
  subjectId: ref("Subject"),
  facultyId: { ...ref("User"), required: true },
  title: { type: String, required: true },
  description: String,
  unit: String,
  year: Number,
  semester: Number,
  fileName: { type: String, required: true },
  storageKey: { type: String, required: true },
  published: { type: Boolean, default: true },
}, T);
matSchema.index({ collegeId: 1, departmentId: 1, published: 1 });
export const LearningMaterial = model("LearningMaterial", matSchema);

const videoSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  courseId: ref("Course"),
  subjectId: ref("Subject"),
  facultyId: ref("User"),
  title: { type: String, required: true },
  description: String,
  mode: { type: String, enum: ["examination", "interview"], default: "examination", index: true },
  year: Number,
  semester: Number,
  unit: String,
  storageKey: { type: String, default: "" },
  thumbnailKey: String,
  durationSec: Number,
  published: { type: Boolean, default: false },
  materials: [{ name: String, key: String }],
}, T);
videoSchema.index({ collegeId: 1, departmentId: 1, published: 1 });
export const Video = model("Video", videoSchema);

const lp = new Schema({
  collegeId: { ...ref("College"), index: true },
  studentId: { ...ref("User"), required: true },
  videoId: { ...ref("Video"), required: true },
  watchedSec: { type: Number, default: 0 },
  lastPosition: { type: Number, default: 0 },
  completed: { type: Boolean, default: false },
  bookmarked: { type: Boolean, default: false },
}, T);
lp.index({ studentId: 1, videoId: 1 }, { unique: true });
export const LearningProgress = model("LearningProgress", lp);

const asgSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  courseId: ref("Course"),
  subjectId: ref("Subject"),
  facultyId: { ...ref("User"), required: true },
  title: { type: String, required: true },
  description: String,
  dueDate: { type: Date, required: true },
  maxMarks: { type: Number, default: 100 },
  year: Number,
  semester: Number,
  attachmentName: String,
  attachmentKey: String,
  published: { type: Boolean, default: true },
}, T);
asgSchema.index({ collegeId: 1, departmentId: 1, dueDate: 1 });
export const Assignment = model("Assignment", asgSchema);

const subSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), required: true, index: true },
  assignmentId: { ...ref("Assignment"), required: true, index: true },
  studentId: { ...ref("User"), required: true, index: true },
  content: String,
  fileName: String,
  fileKey: String,
  submittedAt: { type: Date, default: Date.now },
  marks: Number,
  feedback: String,
  gradedBy: ref("User"),
  gradedAt: Date,
  status: { type: String, enum: ["submitted", "late", "graded"], default: "submitted" },
}, T);
subSchema.index({ assignmentId: 1, studentId: 1 }, { unique: true });
export const Submission = model("Submission", subSchema);

const qSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  bank: { type: String, default: "default", index: true },
  subjectId: ref("Subject"),
  topic: String,
  type: { type: String, enum: QTypes, required: true },
  text: { type: String, required: true },
  imageKey: String,
  options: [{ _id: false, id: String, text: String, isCorrect: Boolean }],
  answers: [String],
  marks: { type: Number, default: 1 },
  difficulty: { type: String, enum: ["easy", "medium", "hard"], default: "medium" },
  testCases: [{ _id: false, input: String, expected: String, hidden: { type: Boolean, default: true }, weight: { type: Number, default: 1 } }],
  starterCode: { type: Schema.Types.Mixed, default: {} },
  published: { type: Boolean, default: false },
  autoPublishResult: { type: Boolean, default: false },
  createdBy: ref("User"),
}, T);
qSchema.index({ collegeId: 1, departmentId: 1, type: 1 });
export const Question = model("Question", qSchema);

const exSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  courseId: ref("Course"),
  subjectId: ref("Subject"),
  title: { type: String, required: true },
  description: String,
  mode: { type: String, enum: ["examination", "interview"], default: "examination", index: true },
  year: Number,
  semester: Number,
  startTime: { type: Date, required: true },
  endTime: { type: Date, required: true },
  durationMin: { type: Number, required: true },
  totalMarks: Number,
  passMarks: { type: Number, default: 0 },
  negativeMarking: { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 1 },
  allowBackNavigation: { type: Boolean, default: true },
  shuffleQuestions: { type: Boolean, default: false },
  shuffleOptions: { type: Boolean, default: true },
  questions: [ref("Question")],
  eligibleStudents: [ref("User")],
  policy: {
    tabSwitchFinalWarningAt: { type: Number, default: 2 },
    tabSwitchTerminateAt: { type: Number, default: 3 },
    terminateOnLimit: { type: Boolean, default: true },
    requireCamera: { type: Boolean, default: true },
    requireMic: { type: Boolean, default: true },
    requireScreen: { type: Boolean, default: false },
    blockClipboard: { type: Boolean, default: true },
    blockContextMenu: { type: Boolean, default: true },
    requireSEB: { type: Boolean, default: false },
  },
  published: { type: Boolean, default: false },
  autoPublishResult: { type: Boolean, default: false },
  createdBy: ref("User"),
  deletedAt: Date,
}, T);
exSchema.index({ collegeId: 1, departmentId: 1, published: 1, startTime: 1 });
export const Exam = model("Exam", exSchema);

const at = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  exam: ref("Exam"),
  student: ref("User"),
  attemptNo: Number,
  status: { type: String, enum: ["in_progress", "submitted", "auto_submitted", "terminated"], default: "in_progress", index: true },
  startedAt: Date,
  deadlineAt: Date,
  submittedAt: Date,
  consentAt: Date,
  questionOrder: [ref("Question")],
  optionOrder: { type: Schema.Types.Mixed, default: {} },
  tabSwitches: { type: Number, default: 0 },
  terminationReason: String,
  mobileDetected: { type: Boolean, default: false },
  verifiedIdentity: { type: Boolean, default: false },
  cameraStatus: { type: String, default: "unknown" },
  ip: String,
  userAgent: String,
}, T);
at.index({ exam: 1, student: 1, attemptNo: 1 }, { unique: true });
at.index({ exam: 1, student: 1 }, { unique: true, partialFilterExpression: { status: "in_progress" } });
at.index({ collegeId: 1, exam: 1, status: 1 });
export const Attempt = model("Attempt", at);

const ans = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  attempt: ref("Attempt"),
  question: ref("Question"),
  value: Schema.Types.Mixed,
  marked: { type: Boolean, default: false },
  seq: { type: Number, default: 0 },
  correct: Boolean,
  awarded: Number,
}, T);
ans.index({ attempt: 1, question: 1 }, { unique: true });
export const Answer = model("Answer", ans);

export const CodingSubmission = model("CodingSubmission", new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  attempt: ref("Attempt"),
  question: ref("Question"),
  student: ref("User"),
  language: String,
  source: String,
  passed: Number,
  total: Number,
  score: Number,
  timeMs: Number,
  memoryKb: Number,
  results: Schema.Types.Mixed,
  status: String,
}, T));

const rs = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  attempt: { ...ref("Attempt"), unique: true },
  exam: ref("Exam"),
  student: ref("User"),
  subjectId: ref("Subject"),
  year: Number,
  semester: Number,
  score: Number,
  maxScore: Number,
  percent: Number,
  grade: String,
  passed: Boolean,
  pendingReview: { type: Boolean, default: false },
  published: { type: Boolean, default: false },
  publishedAt: Date,
  revisions: [{ _id: false, by: ref("User"), at: Date, oldScore: Number, newScore: Number, reason: String }],
}, T);
rs.index({ collegeId: 1, departmentId: 1, exam: 1, student: 1 });
export const Result = model("Result", rs);

const ps = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  attempt: { ...ref("Attempt"), unique: true },
  exam: ref("Exam"),
  student: ref("User"),
  mode: { type: String, enum: ["examination", "interview"], default: "examination" },
  status: { type: String, enum: ["active", "ended", "flagged"], default: "active" },
  cameraActive: { type: Boolean, default: false },
  cameraStatus: { type: String, default: "unknown" },
  micActive: { type: Boolean, default: false },
  micStatus: { type: String, default: "unknown" },
  screenActive: { type: Boolean, default: false },
  flaggedCount: { type: Number, default: 0 },
  mobileDetected: { type: Boolean, default: false },
  terminationReason: String,
  startedAt: { type: Date, default: Date.now },
  endedAt: Date,
}, T);
export const ProctorSession = model("ProctorSession", ps);

const pe = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  attempt: ref("Attempt"),
  interview: { ...ref("Interview"), index: true },
  exam: ref("Exam"),
  student: ref("User"),
  mode: { type: String, enum: ["examination", "interview"], default: "examination" },
  eventId: { type: String, required: true },
  type: { type: String, index: true },
  description: String,
  severity: { type: String, enum: ["info", "low", "medium", "high"], default: "low" },
  confidence: Number,
  meta: Schema.Types.Mixed,
  evidenceKey: String,
  review: { status: { type: String, enum: ["pending", "confirmed", "false_positive", "dismissed"], default: "pending" }, by: ref("User"), note: String, at: Date },
}, T);
pe.index({ attempt: 1, eventId: 1 }, { unique: true, sparse: true });
pe.index({ collegeId: 1, departmentId: 1, createdAt: -1 });
export const ProctorEvent = model("ProctorEvent", pe);

const ivSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  title: { type: String, required: true },
  description: String,
  interviewer: { ...ref("User"), required: true, index: true },
  candidate: { ...ref("User"), index: true },
  candidateName: String,
  candidateEmail: String,
  scheduledAt: { type: Date, required: true },
  endTime: { type: Date, required: true },
  durationMin: { type: Number, default: 30 },
  roomCode: { type: String, unique: true, sparse: true },
  googleEventId: { type: String, select: false },
  googleMeetUrl: String,
  idempotencyKey: String,
  status: { type: String, enum: ["scheduled", "in_progress", "completed", "terminated", "cancelled"], default: "scheduled", index: true },
  startedAt: Date,
  endedAt: Date,
  consentAt: Date,
  terminationReason: String,
  mobileDetected: { type: Boolean, default: false },
  cameraStatus: { type: String, default: "pending" },
  micStatus: { type: String, default: "pending" },
  identityVerified: { type: Boolean, default: false },
  suspiciousCount: { type: Number, default: 0 },
  tabSwitches: { type: Number, default: 0 },
  feedback: String,
  rating: Number,
  recommendation: { type: String, enum: ["strong_hire", "hire", "hold", "no_hire", "pending"], default: "pending" },
  createdBy: ref("User"),
  deletedAt: Date,
}, T);
ivSchema.index({ collegeId: 1, candidate: 1, scheduledAt: 1 });
ivSchema.index({ collegeId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } });
export const Interview = model("Interview", ivSchema);

export const IntegrationConfig = model("IntegrationConfig", new Schema({
  key: { type: String, unique: true, required: true },
  refreshToken: String,
  accountEmail: String,
  updatedBy: ref("User"),
}, T));

export const Appeal = model("Appeal", new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  attempt: ref("Attempt"),
  student: ref("User"),
  reason: String,
  status: { type: String, default: "open" },
  response: String,
}, T));

export const Audit = model("Audit", new Schema({
  collegeId: { ...ref("College"), index: true },
  departmentId: { ...ref("Department"), index: true },
  actor: ref("User"),
  action: { type: String, index: true },
  entity: String,
  entityId: String,
  ip: String,
  userAgent: String,
  device: String,
  meta: Schema.Types.Mixed,
}, T));

const wsSchema = new Schema({
  collegeId: { ...ref("College"), index: true },
  departmentId: { ...ref("Department"), index: true },
  user: { ...ref("User"), required: true, index: true },
  email: { type: String, required: true, index: true },
  role: { type: String, required: true, index: true },
  loginAt: { type: Date, default: Date.now, index: true },
  lastActiveAt: { type: Date, default: Date.now },
  logoutAt: Date,
  durationSec: { type: Number, default: 0 },
  ip: String,
  userAgent: String,
  device: String,
  browser: String,
  os: String,
  status: { type: String, enum: ["active", "ended"], default: "active", index: true },
}, T);
wsSchema.index({ user: 1, loginAt: -1 });
wsSchema.index({ collegeId: 1, loginAt: -1 });
export const WorkerSession = model("WorkerSession", wsSchema);

const jobAppSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  announcement: { ...ref("Announcement"), required: true, index: true },
  student: { ...ref("User"), required: true, index: true },
  company: String,
  role: String,
  fullName: String,
  email: String,
  phone: String,
  cgpa: Number,
  skills: [String],
  coverLetter: String,
  resumeName: String,
  resumeKey: String,
  resumeUrl: String,
  status: { type: String, enum: ["applied", "shortlisted", "interview", "offered", "rejected"], default: "applied", index: true },
  tutorNote: String,
  appliedAt: { type: Date, default: Date.now },
}, T);
jobAppSchema.index({ announcement: 1, student: 1 }, { unique: true });
export const JobApplication = model("JobApplication", jobAppSchema);

export const Announcement = model("Announcement", new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  company: String,
  logoKey: String,
  role: String,
  description: String,
  eligibility: String,
  skills: [String],
  minCgpa: Number,
  maxBacklogs: Number,
  salary: String,
  location: String,
  deadline: Date,
  interviewDate: Date,
  link: String,
  departments: [ref("Department")],
  years: [Number],
  eligibleOnly: Boolean,
  attachments: [{ name: String, key: String, url: String }],
  createdBy: ref("User"),
  sentAt: Date,
  recipients: Number,
}, T));

const onlineClassSchema = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  title: { type: String, required: true },
  subject: String,
  description: String,
  instructions: String,
  instructor: ref("User"),
  instructorName: String,
  instructorEmail: String,
  meetUrl: { type: String },
  googleMeetUrl: String,
  googleEventId: { type: String, select: false },
  idempotencyKey: String,
  roomCode: { type: String, index: true },
  scheduledAt: { type: Date, required: true, index: true },
  endTime: Date,
  durationMin: { type: Number, default: 60 },
  assignedUsers: [ref("User")],
  recordings: [{
    sessionKey: String,
    name: String,
    key: String,
    url: String,
    durationSec: { type: Number, default: 0 },
    sizeBytes: { type: Number, default: 0 },
    recordedAt: { type: Date, default: Date.now },
    recordedBy: ref("User"),
  }],
  recordingPublished: { type: Boolean, default: false, index: true },
  publishedCollegeIds: [{ ...ref("College"), index: true }],
  publishedUserIds: [{ ...ref("User"), index: true }],
  publishedAt: Date,
  status: { type: String, enum: ["scheduled", "live", "completed", "cancelled"], default: "scheduled", index: true },
  createdBy: ref("User"),
  notifySentCount: { type: Number, default: 0 },
  deletedAt: Date,
}, T);
onlineClassSchema.index({ collegeId: 1, scheduledAt: -1 });
onlineClassSchema.index({ collegeId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } });
export const OnlineClass = model("OnlineClass", onlineClassSchema);

export const QRRegistration = model("QRRegistration", new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  token: { type: String, unique: true },
  label: String,
  departmentId: ref("Department"),
  deadline: Date,
  active: { type: Boolean, default: true },
  createdBy: ref("User"),
}, T));

export const PlacementProfile = model("PlacementProfile", new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  departmentId: { ...ref("Department"), index: true },
  student: { ...ref("User"), unique: true },
  qr: ref("QRRegistration"),
  cgpa: Number,
  backlogs: { type: Number, default: 0 },
  skills: [String],
  resumeKey: String,
  github: String,
  linkedin: String,
  personalEmail: String,
  phone: String,
  eligible: { type: Boolean, default: true },
}, T));

const po = new Schema({
  collegeId: { ...ref("College"), required: true, index: true },
  rollNo: String,
  email: String,
  otpHash: String,
  attempts: { type: Number, default: 0 },
  qr: ref("QRRegistration"),
  data: Schema.Types.Mixed,
  expiresAt: Date,
});
po.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const PendingOtp = model("PendingOtp", po);

export const Notification = model("Notification", new Schema({
  collegeId: { ...ref("College"), index: true },
  user: { ...ref("User"), index: true },
  title: String,
  body: String,
  type: String,
  read: { type: Boolean, default: false },
}, T));

export const EmailLog = model("EmailLog", new Schema({
  collegeId: { ...ref("College"), index: true },
  announcement: ref("Announcement"),
  user: ref("User"),
  to: String,
  subject: String,
  status: { type: String, default: "queued" },
  attempts: { type: Number, default: 0 },
  error: String,
}, T));

export const FileAsset = model("FileAsset", new Schema({
  collegeId: { ...ref("College"), index: true },
  departmentId: { ...ref("Department"), index: true },
  uploadedBy: ref("User"),
  name: String,
  storedName: { type: String, unique: true },
  contentType: String,
  module: { type: String, enum: ["video_material", "learning_material", "assignment", "submission", "placement"], default: "video_material" },
}, T));

export const oid = (s: string) => new Types.ObjectId(s);

/** Run fn inside a MongoDB transaction when connected to a replica set; falls back on standalone. */
export async function withTx<T>(fn: (session: mongoose.ClientSession | null) => Promise<T>): Promise<T> {
  const hello = await mongoose.connection.db?.admin().command({ hello: 1 }).catch(() => null);
  if (!hello?.setName) return fn(null);
  const session = await mongoose.startSession();
  try {
    let out!: T;
    await session.withTransaction(async () => { out = await fn(session); });
    return out;
  } finally {
    await session.endSession();
  }
}

export { mongoose };
