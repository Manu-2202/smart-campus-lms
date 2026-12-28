import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  Activity, CalendarDays, Clock, Download, Eye, Filter, Laptop,
  RefreshCw, Search, ShieldCheck, Users, X,
} from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { get } from "../lib/api";
import { isSuperAdmin, useAuth } from "../lib/auth";
import { useTheme } from "../lib/theme";
import { DataTable, EmptyState, Modal, Page, StatusBadge, fmt } from "../components/ui";
import { SmartPickerInput } from "../components/DateTimePicker";

function fmtDur(sec?: number) {
  const s = Math.max(0, Math.floor(sec ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function fmtDayLabel(isoDay: string) {
  if (!isoDay) return "—";
  const [y, m, d] = isoDay.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
}

function fmtClock(v?: string) {
  if (!v) return "—";
  return new Date(v).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

function roleLabel(role?: string) {
  if (role === "college_admin") return "Tutor Admin";
  if (role === "student") return "User";
  if (role === "super_admin") return "Super Admin";
  if (role === "hod") return "Dept Head";
  if (role === "faculty") return "Faculty";
  return role ?? "-";
}

function roleTone(role?: string): "indigo" | "warning" | "info" | "neutral" {
  if (role === "college_admin") return "indigo";
  if (role === "super_admin") return "warning";
  if (role === "hod" || role === "faculty") return "info";
  return "neutral";
}

function localDateInput(offsetDays = 0) {
  const dt = new Date(Date.now() + offsetDays * 86_400_000);
  return new Date(dt.getTime() - dt.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function csvCell(v: unknown) {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
}

function initialsOf(name?: string) {
  return (name || "U")
    .split(" ")
    .map(w => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export default function Logs() {
  const { me } = useAuth();
  const { accentHex } = useTheme();
  const sa = isSuperAdmin(me?.role);

  const [tab, setTab] = useState<"daily" | "employees" | "logs">("daily");
  const [logStream, setLogStream] = useState<"sessions" | "audit">("sessions");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [inspectDay, setInspectDay] = useState<any>(null);
  const [inspectEmp, setInspectEmp] = useState<any>(null);
  const [dayModalView, setDayModalView] = useState<"employees" | "sessions">("employees");
  const [empModalView, setEmpModalView] = useState<"days" | "sessions">("days");

  const [collegeId, setCollegeId] = useState("");
  const [role, setRole] = useState("workers");
  const [email, setEmail] = useState("");
  const [device, setDevice] = useState("");
  const [status, setStatus] = useState("");
  const [action, setAction] = useState("");
  const [preset, setPreset] = useState<"all" | "today" | "7d" | "30d" | "custom">("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const tzOffsetMin = useMemo(() => new Date().getTimezoneOffset(), []);

  const logs = useQuery({
    queryKey: ["employee-tutor-logs", collegeId, role, email, device, status, action, from, to, tzOffsetMin],
    queryFn: () =>
      get("/admin/worker-logs", {
        tzOffsetMin,
        ...(collegeId ? { collegeId } : {}),
        ...(role ? { role } : {}),
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(device.trim() ? { device: device.trim() } : {}),
        ...(status ? { status } : {}),
        ...(action.trim() ? { action: action.trim() } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      }),
    refetchInterval: 30_000,
  });

  const applyPreset = (key: "all" | "today" | "7d" | "30d") => {
    setPreset(key);
    if (key === "all") {
      setFrom("");
      setTo("");
      return;
    }
    const today = localDateInput(0);
    setFrom(key === "today" ? today : localDateInput(key === "7d" ? -6 : -29));
    setTo(today);
  };

  const resetFilters = () => {
    setCollegeId("");
    setRole("workers");
    setEmail("");
    setDevice("");
    setStatus("");
    setAction("");
    setPreset("all");
    setFrom("");
    setTo("");
  };

  const m = logs.data?.metrics ?? { totalLogins: 0, uniqueAccounts: 0, activeNow: 0, totalDurationSec: 0, totalDays: 0 };
  const summary: any[] = logs.data?.summary ?? [];
  const sessions: any[] = logs.data?.sessions ?? [];
  const audits: any[] = logs.data?.audits ?? [];
  const dailyReport: any[] = logs.data?.dailyReport ?? [];
  const dailyEmployeeReport: any[] = logs.data?.dailyEmployeeReport ?? [];

  const avgSessionSec = m.totalLogins > 0 ? Math.round((m.totalDurationSec ?? 0) / m.totalLogins) : 0;
  const advCount = [device, status, action, preset === "custom" ? from || to : ""].filter(Boolean).length;
  const hasFilters = !!(collegeId || role !== "workers" || email || device || status || action || from || to);

  const chartData = useMemo(() => {
    return [...dailyReport]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-14)
      .map(d => ({
        date: d.date.slice(5),
        fullDate: fmtDayLabel(d.date),
        logins: d.totalLogins,
        minutes: Math.round((d.totalDurationSec ?? 0) / 60),
      }));
  }, [dailyReport]);

  const dayEmpRows = useMemo(() => {
    if (!inspectDay) return [];
    return dailyEmployeeReport.filter(r => r.date === inspectDay.date);
  }, [dailyEmployeeReport, inspectDay]);

  const daySessionRows = useMemo(() => {
    if (!inspectDay) return [];
    return sessions.filter(s => s.dateKey === inspectDay.date);
  }, [sessions, inspectDay]);

  const empDayRows = useMemo(() => {
    if (!inspectEmp) return [];
    return dailyEmployeeReport.filter(r => (r.userId || r.email) === inspectEmp._id || r.email === inspectEmp.email);
  }, [dailyEmployeeReport, inspectEmp]);

  const empSessionRows = useMemo(() => {
    if (!inspectEmp) return [];
    return sessions.filter(s => (s.userId || s.email) === inspectEmp._id || s.email === inspectEmp.email);
  }, [sessions, inspectEmp]);

  const exportCsv = () => {
    let headers: string[] = [];
    let body: any[][] = [];
    let file = "employee-tutor-logs.csv";

    if (tab === "daily") {
      headers = ["Date", "Logins", "Unique Staff / Tutors", "First Login", "Last Activity", "Total Time Spent", "Avg Session", "Audit Actions", "Devices"];
      body = dailyReport.map(d => [
        d.date,
        d.totalLogins,
        d.uniqueUsers,
        fmtClock(d.firstLoginAt),
        fmtClock(d.lastActivityAt),
        fmtDur(d.totalDurationSec),
        fmtDur(d.avgDurationSec),
        d.auditCount,
        (d.devices ?? []).join(" | "),
      ]);
      file = "day-wise-summary.csv";
    } else if (tab === "employees") {
      headers = ["Name", "Email", "Role", "Tutor", "Login Count", "Total Time Spent", "Devices", "Last Login", "Status"];
      body = summary.map(r => [
        r.name,
        r.email,
        roleLabel(r.role),
        r.collegeName,
        r.loginCount,
        fmtDur(r.totalDurationSec),
        (r.devices ?? []).join(" | "),
        fmt(r.lastLoginAt),
        r.activeNow ? "Active" : "Offline",
      ]);
      file = "employee-tutor-summary.csv";
    } else if (logStream === "sessions") {
      headers = ["Name", "Email", "Role", "Tutor", "Device", "IP", "Login Time", "Time Spent", "Status"];
      body = sessions.map(s => [s.name, s.email, roleLabel(s.role), s.collegeName, s.device, s.ip, fmt(s.loginAt), fmtDur(s.durationSec), s.status]);
      file = "login-sessions.csv";
    } else {
      headers = ["Timestamp", "Actor", "Email", "Action", "Entity", "Device", "IP"];
      body = audits.map(a => [fmt(a.createdAt), a.actor?.name ?? "System", a.actor?.email ?? "-", a.action, a.entity ?? "-", a.device ?? "-", a.ip ?? "-"]);
      file = "activity-audit.csv";
    }

    const csv = [headers.map(csvCell).join(","), ...body.map(row => row.map(csvCell).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Page
      title="Employee & Tutor Logs"
      subtitle="Structured day-wise attendance, active duration, device telemetry, and audit trail"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {hasFilters && (
            <button type="button" className="btn-ghost text-xs" onClick={resetFilters}>
              <X size={13} /> Clear
            </button>
          )}
          <button type="button" className="btn-ghost text-xs" onClick={exportCsv}>
            <Download size={13} /> Export CSV
          </button>
          <button type="button" className="btn text-xs" onClick={() => logs.refetch()}>
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      }
    >
      {/* Unified Segmented KPI Strip */}
      <div className="card !p-0 grid divide-y divide-zinc-200/80 sm:grid-cols-2 sm:divide-y-0 sm:divide-x lg:grid-cols-4 dark:divide-zinc-800">
        <div className="p-4">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500">
            <span>Total Logins</span>
            <Users size={14} className="text-indigo-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{m.totalLogins}</div>
          <div className="mt-0.5 text-[11px] text-zinc-500">Across {m.totalDays ?? dailyReport.length} tracked day(s)</div>
        </div>

        <div className="p-4">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500">
            <span>Employees &amp; Tutors</span>
            <Activity size={14} className="text-emerald-500" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{m.uniqueAccounts}</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> {m.activeNow} online
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-500">Distinct accounts authenticated</div>
        </div>

        <div className="p-4">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500">
            <span>Total Time Spent</span>
            <Clock size={14} className="text-amber-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{fmtDur(m.totalDurationSec)}</div>
          <div className="mt-0.5 text-[11px] text-zinc-500">Avg {fmtDur(avgSessionSec)} per login</div>
        </div>

        <div className="p-4">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500">
            <span>Activity Audit Events</span>
            <ShieldCheck size={14} className="text-sky-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{audits.length}</div>
          <div className="mt-0.5 text-[11px] text-zinc-500">{from || to ? `${from || "Start"} → ${to || "Today"}` : "All recorded history"}</div>
        </div>
      </div>

      {/* Compact Single-Row Filter Bar + Expandable Advanced Filters */}
      <div className="rounded-xl border border-zinc-200/80 bg-white p-3 space-y-3 dark:border-zinc-800 dark:bg-[#111114]">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              className="input !pl-8 !py-1.5 text-xs"
              placeholder="Search logged-in email or name…"
              value={email}
              onChange={e => setEmail(e.target.value)}
            />
          </div>

          {sa && (
            <select className="input !w-44 !py-1.5 text-xs" value={collegeId} onChange={e => setCollegeId(e.target.value)}>
              <option value="">All Tutors</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
            </select>
          )}

          <select className="input !w-48 !py-1.5 text-xs" value={role} onChange={e => setRole(e.target.value)}>
            <option value="workers">Employees &amp; Tutors</option>
            <option value="all">All Accounts (incl. Users)</option>
            <option value="college_admin">Tutor Admins Only</option>
            <option value="hod">Dept Heads (HOD)</option>
            <option value="faculty">Faculty / Instructors</option>
            <option value="super_admin">Super Admins</option>
            <option value="student">Users / Students Only</option>
          </select>

          <div className="flex rounded-lg border border-zinc-200 bg-zinc-50/70 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            {([
              ["today", "Today"],
              ["7d", "7D"],
              ["30d", "30D"],
              ["all", "All"],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => applyPreset(k)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  preset === k
                    ? "bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-white"
                    : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced(s => !s)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              showAdvanced || advCount > 0
                ? "border-indigo-200 bg-indigo-50/70 text-indigo-700 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300"
                : "border-zinc-200 text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
            }`}
          >
            <Filter size={12} />
            <span>Filters</span>
            {advCount > 0 && (
              <span className="rounded-full bg-indigo-600 px-1.5 text-[10px] text-white tabular-nums">{advCount}</span>
            )}
          </button>
        </div>

        {showAdvanced && (
          <div className="grid gap-2.5 border-t border-zinc-100 pt-3 sm:grid-cols-2 lg:grid-cols-5 dark:border-zinc-800">
            <select className="input !py-1.5 text-xs" value={device} onChange={e => setDevice(e.target.value)}>
              <option value="">All Devices &amp; Browsers</option>
              <option value="Desktop">Desktop</option>
              <option value="Mobile">Mobile</option>
              <option value="Windows">Windows</option>
              <option value="macOS">macOS</option>
              <option value="Android">Android</option>
              <option value="iOS">iOS / iPhone</option>
              <option value="Chrome">Chrome</option>
              <option value="Edge">Edge</option>
              <option value="Firefox">Firefox</option>
              <option value="Safari">Safari</option>
            </select>
            <select className="input !py-1.5 text-xs" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="">All Session States</option>
              <option value="active">Active Now</option>
              <option value="ended">Ended / Logged Out</option>
            </select>
            <input
              className="input !py-1.5 text-xs"
              placeholder="Action (e.g. auth.login, exam)…"
              value={action}
              onChange={e => setAction(e.target.value)}
            />
            <SmartPickerInput
              className="!py-1.5 text-xs"
              type="date"
              title="From date"
              value={from}
              onChange={e => { setPreset("custom"); setFrom(e.target.value); }}
            />
            <SmartPickerInput
              className="!py-1.5 text-xs"
              type="date"
              title="To date"
              value={to}
              onChange={e => { setPreset("custom"); setTo(e.target.value); }}
            />
          </div>
        )}
      </div>

      {/* Primary Workspace Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
        <div className="flex flex-wrap gap-1.5">
          {([
            { id: "daily", label: "Day-Wise Report", count: dailyReport.length, icon: CalendarDays },
            { id: "employees", label: "Employees & Tutors", count: summary.length, icon: Users },
            { id: "logs", label: "Sessions & Audit", count: logStream === "sessions" ? sessions.length : audits.length, icon: Laptop },
          ] as const).map(item => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                    : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/80"
                }`}
              >
                <Icon size={13} />
                <span>{item.label}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                  active ? "bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900" : "bg-zinc-200/70 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                }`}>
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        {tab === "logs" && (
          <div className="flex rounded-lg border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-[#111114]">
            <button
              type="button"
              onClick={() => setLogStream("sessions")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${logStream === "sessions" ? "bg-indigo-600 text-white" : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"}`}
            >
              Login Sessions ({sessions.length})
            </button>
            <button
              type="button"
              onClick={() => setLogStream("audit")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${logStream === "audit" ? "bg-indigo-600 text-white" : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"}`}
            >
              Audit Trail ({audits.length})
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: Day-Wise Report (Single Table + Drill-Down Modal) */}
      {tab === "daily" && (
        <div className="space-y-4">
          {chartData.length > 0 && (
            <div className="card space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">Daily Attendance &amp; Active Time</h2>
                  <p className="text-[11px] text-zinc-500">Click any day row below to inspect employee logins, devices, and session durations</p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-zinc-500">
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-indigo-600" /> Logins</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-emerald-500" /> Minutes Spent</span>
                </div>
              </div>
              <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{ fontSize: 12, borderRadius: 8 }}
                      labelFormatter={(_l, p) => p?.[0]?.payload?.fullDate || ""}
                    />
                    <Bar dataKey="logins" name="Logins" fill={accentHex} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="minutes" name="Minutes Spent" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <DataTable
            rows={dailyReport}
            rowKey={(d: any) => d._id}
            loading={logs.isLoading}
            searchPlaceholder="Search date, tutor, or device…"
            searchValue={(d: any) => `${d.date} ${fmtDayLabel(d.date)} ${(d.tutors ?? []).join(" ")} ${(d.devices ?? []).join(" ")}`}
            emptyText="No day-wise login records match these filters"
            columns={[
              {
                key: "date",
                label: "Date",
                sortValue: (d: any) => d.date,
                render: (d: any) => (
                  <button
                    type="button"
                    onClick={() => { setDayModalView("employees"); setInspectDay(d); }}
                    className="text-left group"
                  >
                    <div className="font-semibold text-zinc-900 group-hover:text-indigo-600 dark:text-white dark:group-hover:text-indigo-400">
                      {fmtDayLabel(d.date)}
                    </div>
                    <div className="font-mono text-[11px] text-zinc-400">{d.date}</div>
                  </button>
                ),
              },
              {
                key: "users",
                label: "Staff / Tutors",
                sortValue: (d: any) => d.uniqueUsers,
                render: (d: any) => (
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold tabular-nums text-zinc-900 dark:text-white">{d.uniqueUsers}</span>
                    <span className="text-zinc-500">account(s)</span>
                    {d.activeNow > 0 && <StatusBadge label={`${d.activeNow} live`} tone="success" />}
                  </div>
                ),
              },
              {
                key: "logins",
                label: "Total Logins",
                sortValue: (d: any) => d.totalLogins,
                render: (d: any) => (
                  <span className="inline-flex rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {d.totalLogins} login(s)
                  </span>
                ),
              },
              {
                key: "window",
                label: "First Login → Last Seen",
                render: (d: any) => (
                  <span className="whitespace-nowrap font-mono text-xs text-zinc-600 dark:text-zinc-300">
                    {fmtClock(d.firstLoginAt)} → {fmtClock(d.lastActivityAt)}
                  </span>
                ),
              },
              {
                key: "duration",
                label: "Time Spent",
                sortValue: (d: any) => d.totalDurationSec,
                render: (d: any) => (
                  <div>
                    <div className="font-mono text-xs font-semibold tabular-nums text-zinc-900 dark:text-white">{fmtDur(d.totalDurationSec)}</div>
                    <div className="text-[11px] text-zinc-400">Avg {fmtDur(d.avgDurationSec)}</div>
                  </div>
                ),
              },
              {
                key: "audits",
                label: "Audit Actions",
                sortValue: (d: any) => d.auditCount,
                render: (d: any) => <span className="text-xs tabular-nums text-zinc-600 dark:text-zinc-300">{d.auditCount} action(s)</span>,
              },
              {
                key: "inspect",
                label: "",
                className: "text-right",
                render: (d: any) => (
                  <button
                    type="button"
                    className="btn-ghost !py-1 !px-2.5 text-xs"
                    onClick={() => { setDayModalView("employees"); setInspectDay(d); }}
                  >
                    <Eye size={13} /> Inspect
                  </button>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* TAB 2: Employees & Tutors Summary + Drill-Down Modal */}
      {tab === "employees" && (
        <DataTable
          rows={summary}
          rowKey={(r: any) => r._id}
          loading={logs.isLoading}
          searchPlaceholder="Search employee name, logged-in email, tutor, or device…"
          searchValue={(r: any) => `${r.name} ${r.email} ${r.collegeName} ${(r.devices ?? []).join(" ")}`}
          emptyText="No employee or tutor logins recorded for these filters"
          columns={[
            {
              key: "name",
              label: "Employee / Tutor",
              sortValue: (r: any) => r.name,
              render: (r: any) => (
                <button
                  type="button"
                  onClick={() => { setEmpModalView("days"); setInspectEmp(r); }}
                  className="flex items-center gap-2.5 text-left group"
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {initialsOf(r.name)}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-zinc-900 group-hover:text-indigo-600 dark:text-white dark:group-hover:text-indigo-400">
                      {r.name}
                    </div>
                    <div className="truncate text-xs text-zinc-500">{r.email}</div>
                  </div>
                </button>
              ),
            },
            {
              key: "role",
              label: "Role & Tutor",
              render: (r: any) => (
                <div>
                  <StatusBadge label={roleLabel(r.role)} tone={roleTone(r.role)} />
                  <div className="mt-1 text-[11px] text-zinc-500">{r.collegeName}</div>
                </div>
              ),
            },
            {
              key: "logins",
              label: "Logins",
              sortValue: (r: any) => r.loginCount,
              render: (r: any) => (
                <span className="inline-flex rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                  {r.loginCount} time(s)
                </span>
              ),
            },
            {
              key: "time",
              label: "Total Time Spent",
              sortValue: (r: any) => r.totalDurationSec,
              render: (r: any) => <span className="font-mono text-xs font-semibold tabular-nums text-zinc-900 dark:text-white">{fmtDur(r.totalDurationSec)}</span>,
            },
            {
              key: "devices",
              label: "Devices",
              render: (r: any) => {
                const list: string[] = r.devices ?? [];
                return (
                  <div className="flex flex-wrap items-center gap-1 max-w-xs">
                    {list.slice(0, 2).map(d => (
                      <span key={d} className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900">
                        <Laptop size={10} className="text-zinc-400" /> {d}
                      </span>
                    ))}
                    {list.length > 2 && <span className="text-[11px] text-zinc-400">+{list.length - 2} more</span>}
                  </div>
                );
              },
            },
            {
              key: "last",
              label: "Last Activity",
              sortValue: (r: any) => r.lastLoginAt,
              render: (r: any) => (
                <div className="space-y-1">
                  <StatusBadge label={r.activeNow ? "Active" : "Offline"} tone={r.activeNow ? "success" : "neutral"} />
                  <div className="text-[11px] text-zinc-500">{fmt(r.lastLoginAt)}</div>
                </div>
              ),
            },
            {
              key: "inspect",
              label: "",
              className: "text-right",
              render: (r: any) => (
                <button
                  type="button"
                  className="btn-ghost !py-1 !px-2.5 text-xs"
                  onClick={() => { setEmpModalView("days"); setInspectEmp(r); }}
                >
                  <Eye size={13} /> Details
                </button>
              ),
            },
          ]}
        />
      )}

      {/* TAB 3: Sessions & Audit Stream */}
      {tab === "logs" && logStream === "sessions" && (
        <DataTable
          rows={sessions}
          rowKey={(s: any) => s._id}
          loading={logs.isLoading}
          searchPlaceholder="Search email, device, browser, or IP…"
          searchValue={(s: any) => `${s.name} ${s.email} ${s.device} ${s.ip} ${s.collegeName}`}
          emptyText="No login sessions match these filters"
          columns={[
            {
              key: "email",
              label: "Account & Mail",
              sortValue: (s: any) => s.email,
              render: (s: any) => (
                <div>
                  <div className="font-semibold text-xs text-zinc-900 dark:text-white">{s.name}</div>
                  <div className="text-xs text-indigo-600 dark:text-indigo-400">{s.email}</div>
                </div>
              ),
            },
            {
              key: "role",
              label: "Role & Tutor",
              render: (s: any) => (
                <div className="space-y-1">
                  <StatusBadge label={roleLabel(s.role)} tone={roleTone(s.role)} />
                  <div className="text-[11px] text-zinc-400">{s.collegeName}</div>
                </div>
              ),
            },
            {
              key: "device",
              label: "Device / OS / Browser",
              render: (s: any) => (
                <div>
                  <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">{s.device}</div>
                  <div className="font-mono text-[11px] text-zinc-400">IP: {s.ip}</div>
                </div>
              ),
            },
            {
              key: "login",
              label: "Login Time",
              sortValue: (s: any) => s.loginAt,
              render: (s: any) => <span className="whitespace-nowrap text-xs text-zinc-500">{fmt(s.loginAt)}</span>,
            },
            {
              key: "duration",
              label: "Time Spent",
              sortValue: (s: any) => s.durationSec,
              render: (s: any) => <span className="font-mono text-xs font-semibold tabular-nums">{fmtDur(s.durationSec)}</span>,
            },
            {
              key: "status",
              label: "Status",
              render: (s: any) => <StatusBadge label={s.status === "active" ? "Active" : "Ended"} tone={s.status === "active" ? "success" : "neutral"} />,
            },
          ]}
        />
      )}

      {tab === "logs" && logStream === "audit" && (
        <DataTable
          rows={audits}
          rowKey={(a: any) => a._id}
          loading={logs.isLoading}
          searchPlaceholder="Search action, actor email, device, or entity…"
          searchValue={(a: any) => `${a.action} ${a.actor?.email ?? ""} ${a.actor?.name ?? ""} ${a.device ?? ""} ${a.entity ?? ""}`}
          emptyText="No audit log entries match these filters"
          columns={[
            { key: "time", label: "Timestamp", sortValue: (a: any) => a.createdAt, render: (a: any) => <span className="whitespace-nowrap text-xs text-zinc-500">{fmt(a.createdAt)}</span> },
            { key: "actor", label: "Actor & Mail", render: (a: any) => <div><div className="text-xs font-semibold text-zinc-900 dark:text-white">{a.actor?.name ?? "System"}</div><div className="text-xs text-zinc-500">{a.actor?.email ?? "-"}</div></div> },
            { key: "action", label: "Action", sortValue: (a: any) => a.action, render: (a: any) => <StatusBadge label={a.action} tone={a.action?.includes("failed") || a.action?.includes("delete") ? "danger" : a.action?.startsWith("auth.") ? "indigo" : "neutral"} /> },
            { key: "entity", label: "Target", render: (a: any) => <span className="text-xs text-zinc-500">{a.entity || "-"}{a.entityId ? ` (${String(a.entityId).slice(-6)})` : ""}</span> },
            { key: "device", label: "Device & IP", render: (a: any) => <div className="text-xs"><div>{a.device || "-"}</div><div className="font-mono text-[11px] text-zinc-400">{a.ip || "-"}</div></div> },
          ]}
        />
      )}

      {/* Day Drill-Down Modal (Clean Employee × Day Breakdown without double-table clutter) */}
      {inspectDay && (
        <Modal
          title={fmtDayLabel(inspectDay.date)}
          subtitle={`Day-wise attendance breakdown · ${inspectDay.date}`}
          onClose={() => setInspectDay(null)}
          size="xl"
        >
          <div className="grid grid-cols-3 gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div>
              <div className="text-[11px] font-medium text-zinc-500">Staff Logged In</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">{inspectDay.uniqueUsers} account(s)</div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-zinc-500">Total Logins</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">{inspectDay.totalLogins}</div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-zinc-500">Total Time Spent</div>
              <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums">{fmtDur(inspectDay.totalDurationSec)}</div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex rounded-lg border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
              <button
                type="button"
                onClick={() => setDayModalView("employees")}
                className={`rounded-md px-3 py-1 text-xs font-medium ${dayModalView === "employees" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
              >
                By Employee &amp; Tutor ({dayEmpRows.length})
              </button>
              <button
                type="button"
                onClick={() => setDayModalView("sessions")}
                className={`rounded-md px-3 py-1 text-xs font-medium ${dayModalView === "sessions" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
              >
                Individual Sessions ({daySessionRows.length})
              </button>
            </div>
            <span className="font-mono text-[11px] text-zinc-500">
              Window: {fmtClock(inspectDay.firstLoginAt)} → {fmtClock(inspectDay.lastActivityAt)}
            </span>
          </div>

          {dayModalView === "employees" ? (
            !dayEmpRows.length ? (
              <EmptyState text="No employee breakdown for this day" />
            ) : (
              <div className="max-h-96 overflow-auto rounded-xl border border-zinc-200/80 dark:border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-zinc-200/80 bg-zinc-50/95 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    <tr>
                      <th className="px-3.5 py-2.5">Employee / Tutor</th>
                      <th className="px-3.5 py-2.5">Role &amp; Tutor</th>
                      <th className="px-3.5 py-2.5">Logins</th>
                      <th className="px-3.5 py-2.5">Time Spent</th>
                      <th className="px-3.5 py-2.5">Clock</th>
                      <th className="px-3.5 py-2.5">Devices</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {dayEmpRows.map((r: any) => (
                      <tr key={r._id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                        <td className="px-3.5 py-2.5">
                          <div className="font-semibold text-zinc-900 dark:text-white">{r.name}</div>
                          <div className="text-[11px] text-indigo-600 dark:text-indigo-400">{r.email}</div>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge label={roleLabel(r.role)} tone={roleTone(r.role)} />
                          <div className="mt-1 text-[11px] text-zinc-500">{r.collegeName}</div>
                        </td>
                        <td className="px-3.5 py-2.5 font-semibold tabular-nums">{r.loginCount}</td>
                        <td className="px-3.5 py-2.5 font-mono font-semibold tabular-nums">{fmtDur(r.totalDurationSec)}</td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap font-mono text-zinc-500">
                          {fmtClock(r.firstLoginAt)} → {fmtClock(r.lastSeenAt)}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {(r.devices ?? []).map((d: string) => (
                              <span key={d} className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] dark:border-zinc-700 dark:bg-zinc-900">
                                {d}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            !daySessionRows.length ? (
              <EmptyState text="No sessions recorded on this day" />
            ) : (
              <div className="max-h-96 overflow-auto rounded-xl border border-zinc-200/80 dark:border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-zinc-200/80 bg-zinc-50/95 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    <tr>
                      <th className="px-3.5 py-2.5">Account</th>
                      <th className="px-3.5 py-2.5">Device &amp; IP</th>
                      <th className="px-3.5 py-2.5">Login Time</th>
                      <th className="px-3.5 py-2.5">Duration</th>
                      <th className="px-3.5 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {daySessionRows.map((s: any) => (
                      <tr key={s._id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                        <td className="px-3.5 py-2.5">
                          <div className="font-semibold text-zinc-900 dark:text-white">{s.name}</div>
                          <div className="text-[11px] text-zinc-500">{s.email}</div>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div>{s.device}</div>
                          <div className="font-mono text-[10px] text-zinc-400">{s.ip}</div>
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap font-mono text-zinc-500">{fmtClock(s.loginAt)}</td>
                        <td className="px-3.5 py-2.5 font-mono font-semibold tabular-nums">{fmtDur(s.durationSec)}</td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge label={s.status === "active" ? "Active" : "Ended"} tone={s.status === "active" ? "success" : "neutral"} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </Modal>
      )}

      {/* Employee / Tutor Drill-Down Modal */}
      {inspectEmp && (
        <Modal
          title={inspectEmp.name}
          subtitle={`${inspectEmp.email} · ${roleLabel(inspectEmp.role)} (${inspectEmp.collegeName})`}
          onClose={() => setInspectEmp(null)}
          size="xl"
        >
          <div className="grid grid-cols-3 gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div>
              <div className="text-[11px] font-medium text-zinc-500">Total Logins</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">{inspectEmp.loginCount}</div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-zinc-500">Total Time Spent</div>
              <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums">{fmtDur(inspectEmp.totalDurationSec)}</div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-zinc-500">Current Status</div>
              <div className="mt-1">
                <StatusBadge label={inspectEmp.activeNow ? "Online" : "Offline"} tone={inspectEmp.activeNow ? "success" : "neutral"} />
              </div>
            </div>
          </div>

          <div className="flex rounded-lg border border-zinc-200 bg-white p-0.5 w-fit dark:border-zinc-800 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setEmpModalView("days")}
              className={`rounded-md px-3 py-1 text-xs font-medium ${empModalView === "days" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
            >
              Day-Wise Breakdown ({empDayRows.length})
            </button>
            <button
              type="button"
              onClick={() => setEmpModalView("sessions")}
              className={`rounded-md px-3 py-1 text-xs font-medium ${empModalView === "sessions" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
            >
              All Sessions &amp; Devices ({empSessionRows.length})
            </button>
          </div>

          {empModalView === "days" ? (
            !empDayRows.length ? (
              <EmptyState text="No day-wise records for this account" />
            ) : (
              <div className="max-h-96 overflow-auto rounded-xl border border-zinc-200/80 dark:border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-zinc-200/80 bg-zinc-50/95 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    <tr>
                      <th className="px-3.5 py-2.5">Date</th>
                      <th className="px-3.5 py-2.5">Logins</th>
                      <th className="px-3.5 py-2.5">Time Spent</th>
                      <th className="px-3.5 py-2.5">First → Last Clock</th>
                      <th className="px-3.5 py-2.5">Devices</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {empDayRows.map((d: any) => (
                      <tr key={d._id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                        <td className="px-3.5 py-2.5 font-medium">{fmtDayLabel(d.date)}</td>
                        <td className="px-3.5 py-2.5 font-semibold tabular-nums">{d.loginCount}</td>
                        <td className="px-3.5 py-2.5 font-mono font-semibold tabular-nums">{fmtDur(d.totalDurationSec)}</td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap font-mono text-zinc-500">{fmtClock(d.firstLoginAt)} → {fmtClock(d.lastSeenAt)}</td>
                        <td className="px-3.5 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {(d.devices ?? []).map((dev: string) => (
                              <span key={dev} className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] dark:border-zinc-700 dark:bg-zinc-900">
                                {dev}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            !empSessionRows.length ? (
              <EmptyState text="No sessions recorded" />
            ) : (
              <div className="max-h-96 overflow-auto rounded-xl border border-zinc-200/80 dark:border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-zinc-200/80 bg-zinc-50/95 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    <tr>
                      <th className="px-3.5 py-2.5">Device / Browser</th>
                      <th className="px-3.5 py-2.5">IP</th>
                      <th className="px-3.5 py-2.5">Login Time</th>
                      <th className="px-3.5 py-2.5">Duration</th>
                      <th className="px-3.5 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {empSessionRows.map((s: any) => (
                      <tr key={s._id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                        <td className="px-3.5 py-2.5 font-medium">{s.device}</td>
                        <td className="px-3.5 py-2.5 font-mono text-[11px] text-zinc-500">{s.ip}</td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap text-zinc-500">{fmt(s.loginAt)}</td>
                        <td className="px-3.5 py-2.5 font-mono font-semibold tabular-nums">{fmtDur(s.durationSec)}</td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge label={s.status === "active" ? "Active" : "Ended"} tone={s.status === "active" ? "success" : "neutral"} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </Modal>
      )}
    </Page>
  );
}
