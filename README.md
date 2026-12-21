# Smart Campus LMS (Multi-Tenant Edition)

Production-oriented multi-college Smart Campus LMS with strict hierarchical RBAC (`super_admin`, `college_admin`, `hod`, `faculty`, `student`), `collegeId` & `departmentId` tenant isolation, React + Vite + TypeScript + Tailwind + Recharts + Monaco Editor, Node/Express + Mongoose (MongoDB), Socket.IO, Redis/BullMQ, FastAPI AI proctoring, and Judge0 code execution.

## Architecture & Security Highlights
See [docs/ARCHITECTURE.md](file:///d:/smart-campus-lms/docs/ARCHITECTURE.md) for the full collection list, RBAC permission matrix, and AWS deployment notes.
- **Deny-by-default authorization:** `hasPermission()`, `requireRole()`, `requirePermission()`, `requireCollegeAccess()`, `requireDepartmentAccess()`, `verifyResourceOwnership()` in [backend/src/lib/authz.ts](file:///d:/smart-campus-lms/backend/src/lib/authz.ts).
- **Zero client trust:** `collegeId`, `departmentId`, `userId`, and `role` are always derived from the verified server session + database record; cross-tenant requests return `403 TENANT_FORBIDDEN` / `403 DEPT_FORBIDDEN`.
- **Encrypted/signed media & tenant-isolated file downloads:** Local uploads (`uploads/materials/`) and S3 keys check `FileAsset` / resource ownership before serving.

## Quick start (Docker)
```bash
cp .env.example .env        # fill JWT_SECRET (32+ chars), SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD, AI_SERVICE_TOKEN
docker compose up --build
docker compose exec api node -e "import('./dist/seed.js')"   # seeds RBAC, super admin & optional demo colleges (SEED_DEMO=true)
```
Open `http://localhost:8080`.

## Local development (Windows / without Docker)
Note: In PowerShell from `backend/`, set `DOTENV_CONFIG_PATH="..\.env"` so root `.env` is loaded, and omit `?replicaSet=rs0` if using standalone local MongoDB.
```powershell
# 1. Backend API (:4000)
cd backend
npm install
$env:DOTENV_CONFIG_PATH = "..\.env"
$env:MONGO_URI = "mongodb://localhost:27017/smartcampus"
npm run dev

# 2. Seed super admin & multi-tenant demo colleges (Alpha + Beta)
$env:SEED_ADMIN_EMAIL = "admin@example.com"
$env:SEED_ADMIN_PASSWORD = "YourStrongPassword123!"
$env:SEED_DEMO = "true"
npm run seed

# 3. Frontend (:5173)
cd frontend
npm install
npm run dev

# 4. Optional AI proctoring service (:8001)
cd ai-service
pip install -r requirements.txt
uvicorn main:app --port 8001
```

## Automated Security & Authorization Tests
```powershell
cd backend
npm test
```
Runs unit and real HTTP integration tests ([backend/tests/security.test.ts](file:///d:/smart-campus-lms/backend/tests/security.test.ts)) against `smartcampus_test` covering cross-college isolation, cross-department HOD restrictions, faculty assignment checks, unauthorized file/video downloads, student attempt ownership, role escalation prevention, and idempotent exam submission.
