# Smart Campus LMS — Multi-Tenant Multi-College Architecture

## Tenant & Authorization Hierarchy
`Platform (Super Admin)` → `Colleges (College Admin)` → `Departments (HOD)` → `Courses / Subjects / Batches (Faculty)` → `Individual Ownership (Student)`

Every college-scoped collection carries `collegeId` with compound indexes; department-scoped collections additionally carry `departmentId`. All authorization is enforced server-side in:
- [backend/src/lib/http.ts](file:///d:/smart-campus-lms/backend/src/lib/http.ts) (`authenticate`, `csrfGuard`, `audit`)
- [backend/src/lib/authz.ts](file:///d:/smart-campus-lms/backend/src/lib/authz.ts) (`hasPermission`, `requireRole`, `requirePermission`, `requireCollegeAccess`, `requireDepartmentAccess`, `verifyResourceOwnership`, `resolveCollegeScope`, `resolveDepartmentScope`, `tenantQuery`, `facultyAssignedSubjectIds`)
- [backend/src/lib/sockets.ts](file:///d:/smart-campus-lms/backend/src/lib/sockets.ts) (tenant-isolated Socket.IO rooms: `monitor:global`, `monitor:college:<id>`, `monitor:dept:<collegeId>:<deptId>`, `college:<id>`, `user:<id>`)
- [backend/src/lib/queue.ts](file:///d:/smart-campus-lms/backend/src/lib/queue.ts) & [backend/src/worker.ts](file:///d:/smart-campus-lms/backend/src/worker.ts) (BullMQ jobs retain and verify `collegeId` before execution)

## Role Permission Matrix

| Role | Scope | Capabilities |
|---|---|---|
| `super_admin` | Platform-wide (all colleges) | College CRUD, assign College Admins, global users/departments/academics/exams/results, RBAC & platform settings, cross-college analytics & audit logs |
| `college_admin` | Assigned `collegeId` only | Manage departments & assign HODs, manage college users/courses/academic years/semesters/timetables/exams/results/placements, college audit logs |
| `hod` | Assigned `collegeId` + `departmentId` | Manage department faculty & students, courses/subjects/timetables/enrollments, attendance, assignments, department exams/results & department audit logs |
| `faculty` | Assigned `collegeId` + `departmentId` + assigned subjects | Upload videos & PDFs, mark attendance, create/grade assignments, create/assign exams & evaluate descriptive answers |
| `student` | Own records within `collegeId` + `departmentId` | View enrolled courses, watch videos/PDFs, view attendance & timetable, submit assignments, take eligible exams, view published results & download PDFs, update permitted profile fields |

## Database Collections
- `colleges`, `departments`, `users`, `roles`, `permissions`, `platformsettings`
- `academicyears`, `semesters`, `courses`, `subjects`, `enrollments`, `facultyassignments`, `studentprofiles`, `facultyprofiles`, `timetables`, `attendances`
- `learningmaterials`, `videos`, `learningprogress`, `assignments`, `submissions`, `fileassets`
- `questions`, `exams`, `attempts`, `answers`, `codingsubmissions`, `results`, `proctoringsessions`, `proctorevents`, `appeals`
- `announcements`, `qrregistrations`, `placementprofiles`, `pendingotps`, `notifications`, `emaillogs`, `audits`

## AWS / Production Deployment Notes
- Run MongoDB as a replica set (`rs0`) so `withTx()` executes critical writes (user + HOD assignment, faculty assignment + subject sync, exam grading + result + proctor session finalization) inside ACID transactions.
- Configure S3 + CloudFront (`S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`) for signed video/material storage and HLS streaming.
- Run Judge0 (`judge0` + `j0-worker` + `j0-db` + `j0-redis`) on a dedicated privileged Linux host (`ENFORCE_SEB=true` if Safe Exam Browser enforcement is desired).
