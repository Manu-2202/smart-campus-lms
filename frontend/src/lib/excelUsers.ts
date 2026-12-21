import * as XLSX from "xlsx";

export type ImportableRole = "student" | "college_admin";

export interface ParsedExcelUser {
  rowNum: number;
  name: string;
  email: string;
  password: string;
  role: ImportableRole;
  rollNo?: string;
  collegeCode?: string;
  error?: string;
}

const DEFAULT_IMPORT_PASSWORD = "CampusPass123!";

const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

function pick(row: Record<string, any>, aliases: string[]): string {
  for (const [k, v] of Object.entries(row)) {
    if (aliases.includes(normKey(k))) return String(v ?? "").trim();
  }
  return "";
}

function mapRole(raw: string): { role: ImportableRole; error?: string } {
  const r = raw.toLowerCase().trim();
  if (!r || r === "user" || r === "student" || r === "user (student)") return { role: "student" };
  if (r === "college_admin" || r === "college admin" || r === "tutor" || r === "tutor admin" || r === "tutor_admin" || r === "admin") return { role: "college_admin" };
  return { role: "student", error: `Unknown role "${raw}" (use user/student or tutor/college_admin)` };
}

export function downloadUserExcelTemplate(isSuperAdmin: boolean) {
  const sampleRows = [
    {
      name: "Aarav Sharma",
      email: "aarav.sharma@college.edu",
      password: DEFAULT_IMPORT_PASSWORD,
      role: "student",
      rollNo: "24CS001",
      ...(isSuperAdmin ? { collegeCode: "ALPHA" } : {}),
    },
    {
      name: "Priya Nair",
      email: "priya.nair@college.edu",
      password: DEFAULT_IMPORT_PASSWORD,
      role: "student",
      rollNo: "24CS002",
      ...(isSuperAdmin ? { collegeCode: "ALPHA" } : {}),
    },
  ];

  const ws = XLSX.utils.json_to_sheet(sampleRows);
  ws["!cols"] = [
    { wch: 20 }, { wch: 28 }, { wch: 18 }, { wch: 14 }, { wch: 12 },
    ...(isSuperAdmin ? [{ wch: 14 }] : []),
  ];

  const guideRows = [
    { Column: "name", Required: "Yes", Notes: "Full name (min 2 characters)" },
    { Column: "email", Required: "Yes", Notes: "Unique email address" },
    { Column: "password", Required: "No", Notes: `Min 10 characters; defaults to ${DEFAULT_IMPORT_PASSWORD} if left blank` },
    { Column: "role", Required: "No", Notes: "student (or user), college_admin; defaults to student" },
    { Column: "rollNo", Required: "No", Notes: "Student roll number (optional)" },
    ...(isSuperAdmin ? [{ Column: "collegeCode", Required: "No", Notes: "Target college code; defaults to selected college dropdown" }] : []),
  ];
  const guideWs = XLSX.utils.json_to_sheet(guideRows);
  guideWs["!cols"] = [{ wch: 18 }, { wch: 10 }, { wch: 64 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Users");
  XLSX.utils.book_append_sheet(wb, guideWs, "Instructions");
  XLSX.writeFile(wb, "smart_campus_users_template.xlsx");
}

export async function parseUsersFromExcel(file: File, _allowAdminRoles = true): Promise<ParsedExcelUser[]> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];

  const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[sheetName], { defval: "" });
  const parsed: ParsedExcelUser[] = [];

  rawRows.forEach((raw, idx) => {
    const name = pick(raw, ["name", "fullname", "username", "studentname"]);
    const email = pick(raw, ["email", "emailaddress", "mail"]).toLowerCase();
    const password = pick(raw, ["password", "temppassword", "pass"]) || DEFAULT_IMPORT_PASSWORD;
    const rawRole = pick(raw, ["role", "usertype", "type"]);
    const rollNo = pick(raw, ["rollno", "rollnumber", "roll", "regno"]) || undefined;
    const collegeCode = pick(raw, ["collegecode", "college", "tutorcode", "tutor"]) || undefined;

    if (!name && !email && !rollNo) return;

    const { role, error: roleErr } = mapRole(rawRole);
    const errs: string[] = [];
    if (name.length < 2) errs.push("Name must be >= 2 chars");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errs.push("Invalid email");
    if (password.length < 10) errs.push("Password < 10 chars");
    if (roleErr) errs.push(roleErr);

    parsed.push({
      rowNum: idx + 2,
      name,
      email,
      password,
      role,
      rollNo,
      collegeCode,
      error: errs.length ? errs.join("; ") : undefined,
    });
  });

  return parsed;
}
