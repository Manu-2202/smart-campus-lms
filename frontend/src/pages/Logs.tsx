import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  Activity, CalendarDays, Clock, Download, Laptop, Mail,
  RefreshCw, Search, Users, X,
} from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { get } from "../lib/api";
import { isSuperAdmin, useAuth } from "../lib/auth";
import { DataTable, Page, StatusBadge, fmt } from "../components/ui";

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

function localDateInput(offsetDays = 0) {
  const dt = new Date(Date.now() + offsetDays * 86_400_000);
  return new Date(dt.getTime() - dt.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function csvCell(v: unknown) {
  const s = String(v ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

export default function Logs() {
  const { me } = useAuth();
  const sa = isSuperAdmin(me?.role);

  const [tab, setTab] = useState<"daily" | "summary" | "sessions" | "audit">("daily");
  const [dailyMode, setDailyMode] = useState<"day" | "employee">("day");
  const [selectedDay, setSelectedDay] = useState("");
  const [collegeId, setCollegeId] = useState("");
  const [role, setRole] = useState("workers");
  const [email, setEmail] = useState("");
  const [device, setDevice] = useState("");
  const [status, setStatus] = useState("");
  const [action, setAction] = useState("");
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

  const resetFilters = () => {
    setCollegeId("");
    setRole("workers");
    setEmail("");
    setDevice("");
    setStatus("");
    setAction("");
    setFrom("");
    setTo("");
    setSelectedDay("");
  };

  const applyPreset = (days: number | null) => {
    setSelectedDay("");
    if (days === null) { setFrom(""); setTo(""); return; }
    const today = localDateInput(0);
    setFrom(days === 0 ? today : localDateInput(-days));
    setTo(today);
  };

  const m = logs.data?.metrics ?? { totalLogins: 0, uniqueAccounts: 0, activeNow: 0, totalDurationSec: 0, totalDays: 0 };
  const summary: any[] = logs.data?.summary ?? [];
  const sessions: any[] = logs.data?.sessions ?? [];
  const audits: any[] = logs.data?.audits ?? [];
  const dailyReport: any[] = logs.data?.dailyReport ?? [];
  const dailyEmployeeReport: any[] = logs.data?.dailyEmployeeReport ?? [];

  const filteredDailyEmployees = useMemo(() => {
    return selectedDay ? dailyEmployeeReport.filter(r => r.date === selectedDay) : dailyEmployeeReport;
  }, [dailyEmployeeReport, selectedDay]);

  const chartData = useMemo(() => {
    return [...dailyReport]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-14)
      .map(d => ({
        date: d.date.slice(5),
        fullDate: d.date,
        logins: d.totalLogins,
        minutes: Math.round((d.totalDurationSec ?? 0) / 60),
      }));
  }, [dailyReport]);

  const exportCsv = () => {
    let headers: string[] = [];
    let body: any[][] = [];
    let file = "employee-tutor-logs.csv";

    if (tab === "daily" && dailyMode === "day") {
      headers = ["Date", "Logins", "Unique Employees & Tutors", "Audit Actions", "First Login", "Last Activity", "Total Time Spent", "Avg Session", "Devices"];
      body = dailyReport.map(d => [
        d.date,
        d.totalLogins,
        d.uniqueUsers,
        d.auditCount,
        fmtClock(d.firstLoginAt),
        fmtClock(d.lastActivityAt),
        fmtDur(d.totalDurationSec),
        fmtDur(d.avgDurationSec),
        (d.devices ?? []).join(" | "),
      ]);
      file = "day-wise-summary-report.csv";
    } else if (tab === "daily") {
      headers = ["Date", "Name", "Email", "Role", "Tutor", "Logins", "Time Spent", "First Login", "Last Seen", "Devices", "IPs"];
      body = filteredDailyEmployees.map(r => [
        r.date,
        r.name,
        r.email,
        roleLabel(r.role),
        r.collegeName,
        r.loginCount,
        fmtDur(r.totalDurationSec),
        fmtClock(r.firstLoginAt),
        fmtClock(r.lastSeenAt),
        (r.devices ?? []).join(" | "),
        (r.ips ?? []).join(" | "),
      ]);
      file = "day-wise-employee-tutor-report.csv";
    } else if (tab === "summary") {
      headers = ["Name", "Email", "Role", "Tutor", "Login Count", "Total Time Spent", "Devices", "Last Login"];
      body = summary.map(r => [
        r.name,
        r.email,
        roleLabel(r.role),
        r.collegeName,
        r.loginCount,
        fmtDur(r.totalDurationSec),
        (r.devices ?? []).join(" | "),
        fmt(r.lastLoginAt),
      ]);
      file = "employee-tutor-summary.csv";
    } else if (tab === "sessions") {
      headers = ["Name", "Email", "Role", "Tutor", "Device", "IP", "Login Time", "Time Spent", "Status"];
      body = sessions.map(s => [s.name, s.email, roleLabel(s.role), s.collegeName, s.device, s.ip, fmt(s.loginAt), fmtDur(s.durationSec), s.status]);
      file = "employee-tutor-sessions.csv";
    } else {
      headers = ["Timestamp", "Actor", "Email", "Action", "Entity", "Device", "IP"];
      body = audits.map(a => [fmt(a.createdAt), a.actor?.name ?? "System", a.actor?.email ?? "-", a.action, a.entity ?? "-", a.device ?? "-", a.ip ?? "-"]);
      file = "employee-tutor-audit.csv";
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

  const hasFilters = !!(collegeId || role !== "workers" || email || device || status || action || from || to || selectedDay);

  return (
    <Page
      title="Employee & Tutor Logs"
      subtitle="Day-wise login attendance, employee & tutor time spent, device tracking, and platform audit logs"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {hasFilters && (
            <button type="button" className="btn-ghost text-xs" onClick={resetFilters}>
              <X size={13} /> Clear Filters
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
      {/* KPI Metrics Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3.5 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Total Logins</span>
            <Users size={13} className="text-indigo-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{m.totalLogins}</div>
          <div className="text-[11px] text-zinc-400">Recorded sessions</div>
        </div>
        <div className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3.5 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Employees &amp; Tutors</span>
            <Mail size={13} className="text-sky-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{m.uniqueAccounts}</div>
          <div className="text-[11px] text-zinc-400">Distinct accounts logged in</div>
        </div>
        <div className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3.5 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Active Now</span>
            <Activity size={13} className="text-emerald-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-emerald-600">{m.activeNow}</div>
          <div className="text-[11px] text-zinc-400">Online within last 5 min</div>
        </div>
        <div className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3.5 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Total Time Spent</span>
            <Clock size={13} className="text-amber-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{fmtDur(m.totalDurationSec)}</div>
          <div className="text-[11px] text-zinc-400">Cumulative duration</div>
        </div>
        <div className="col-span-2 lg:col-span-1 rounded-xl border border-zinc-200/80 bg-white px-4 py-3.5 dark:border-zinc-800 dark:bg-[#111114]">
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Tracked Days</span>
            <CalendarDays size={13} className="text-violet-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-white">{m.totalDays ?? dailyReport.length}</div>
          <div className="text-[11px] text-zinc-400">Days in selected range</div>
        </div>
      </div>

      {/* Filters & Quick Date Range Presets */}
      <div className="rounded-xl border border-zinc-200/80 bg-white p-4 space-y-3 dark:border-zinc-800 dark:bg-[#111114]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Filters &amp; Date Window</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { label: "Today", days: 0 },
              { label: "Last 7 Days", days: 6 },
              { label: "Last 30 Days", days: 29 },
              { label: "All Time", days: null },
            ].map(p => (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p.days)}
                className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition hover:bg-indigo-50 hover:text-indigo-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              className="input !pl-8 !py-1.5 text-xs"
              placeholder="Filter by logged-in email…"
              value={email}
              onChange={e => setEmail(e.target.value)}
            />
          </div>
          {sa && (
            <select className="input !py-1.5 text-xs" value={collegeId} onChange={e => setCollegeId(e.target.value)}>
              <option value="">All Tutors</option>
              {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
            </select>
          )}
          <select className="input !py-1.5 text-xs" value={role} onChange={e => setRole(e.target.value)}>
            <option value="workers">Employees &amp; Tutors (All Staff)</option>
            <option value="all">Everyone (Employees, Tutors &amp; Users)</option>
            <option value="college_admin">Tutor Admins Only</option>
            <option value="hod">Dept Heads (HOD)</option>
            <option value="faculty">Faculty / Instructors</option>
            <option value="super_admin">Super Admins</option>
            <option value="student">Users / Students Only</option>
          </select>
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
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select className="input !py-1.5 text-xs" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All Session States</option>
            <option value="active">Active Now</option>
            <option value="ended">Ended / Logged Out</option>
          </select>
          <input className="input !py-1.5 text-xs" type="text" placeholder="Filter action (e.g. auth.login, interview, exam)…" value={action} onChange={e => setAction(e.target.value)} />
          <input className="input !py-1.5 text-xs" type="date" title="From date" value={from} onChange={e => { setSelectedDay(""); setFrom(e.target.value); }} />
          <input className="input !py-1.5 text-xs" type="date" title="To date" value={to} onChange={e => { setSelectedDay(""); setTo(e.target.value); }} />
        </div>
      </div>

      {/* Main View Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
        <div className="flex flex-wrap gap-1.5">
          {([
            ["daily", `Day-Wise Report (${dailyReport.length})`],
            ["summary", `Employee & Tutor Summary (${summary.length})`],
            ["sessions", `Devices & Sessions (${sessions.length})`],
            ["audit", `Activity Audit Trail (${audits.length})`],
          ] as const).map(([k, label]) => {
            const active = tab === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                    : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/80"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {tab === "daily" && (
          <div className="flex items-center gap-2">
            {selectedDay && (
              <button
                type="button"
                onClick={() => setSelectedDay("")}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300"
              >
                Day: {selectedDay} <X size={11} />
              </button>
            )}
            <div className="flex rounded-lg border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-[#111114]">
              <button
                type="button"
                onClick={() => setDailyMode("day")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${dailyMode === "day" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
              >
                By Day
              </button>
              <button
                type="button"
                onClick={() => setDailyMode("employee")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${dailyMode === "employee" ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"}`}
              >
                Day × Employee
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Day-Wise Report Tab */}
      {tab === "daily" && (
        <div className="space-y-4">
          {chartData.length > 0 && (
            <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-zinc-900 dark:text-white">Day-Wise Activity Trend</div>
                  <div className="text-[11px] text-zinc-500">Login sessions and total tracked minutes per day</div>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-zinc-500">
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-indigo-600" /> Logins</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-emerald-500" /> Active Minutes</span>
                </div>
              </div>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{ fontSize: 12, borderRadius: 8 }}
                      labelFormatter={(_l, p) => p?.[0]?.payload?.fullDate || ""}
                    />
                    <Bar dataKey="logins" name="Logins" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="minutes" name="Minutes Spent" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {dailyMode === "day" ? (
            <DataTable
              rows={dailyReport}
              rowKey={(d: any) => d._id}
              loading={logs.isLoading}
              searchPlaceholder="Search date, tutor, or device…"
              searchValue={(d: any) => `${d.date} ${fmtDayLabel(d.date)} ${(d.tutors ?? []).join(" ")} ${(d.devices ?? []).join(" ")}`}
              emptyText="No day-wise login records found for these filters"
              columns={[
                {
                  key: "date",
                  label: "Date",
                  sortValue: (d: any) => d.date,
                  render: (d: any) => (
                    <div>
                      <div className="font-semibold text-zinc-900 dark:text-white">{fmtDayLabel(d.date)}</div>
                      <div className="font-mono text-[11px] text-zinc-400">{d.date}</div>
                    </div>
                  ),
                },
                {
                  key: "logins",
                  label: "Logins",
                  sortValue: (d: any) => d.totalLogins,
                  render: (d: any) => (
                    <span className="inline-flex rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                      {d.totalLogins} login(s)
                    </span>
                  ),
                },
                {
                  key: "users",
                  label: "Unique Staff / Tutors",
                  sortValue: (d: any) => d.uniqueUsers,
                  render: (d: any) => <span className="text-xs font-medium tabular-nums">{d.uniqueUsers} account(s)</span>,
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
                  label: "Total Time Spent",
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
                  label: "Actions",
                  sortValue: (d: any) => d.auditCount,
                  render: (d: any) => <span className="text-xs tabular-nums text-zinc-600 dark:text-zinc-300">{d.auditCount} action(s)</span>,
                },
                {
                  key: "details",
                  label: "",
                  className: "text-right",
                  render: (d: any) => (
                    <button
                      type="button"
                      className="btn-ghost !py-1 !px-2.5 text-xs"
                      onClick={() => { setSelectedDay(d.date); setDailyMode("employee"); }}
                    >
                      View Employees
                    </button>
                  ),
                },
              ]}
            />
          ) : (
            <DataTable
              rows={filteredDailyEmployees}
              rowKey={(r: any) => r._id}
              loading={logs.isLoading}
              searchPlaceholder="Search date, employee/tutor name, email, or device…"
              searchValue={(r: any) => `${r.date} ${r.name} ${r.email} ${r.collegeName} ${(r.devices ?? []).join(" ")}`}
              emptyText="No employee or tutor logs for the selected day/filters"
              columns={[
                {
                  key: "date",
                  label: "Date",
                  sortValue: (r: any) => r.date,
                  render: (r: any) => <span className="whitespace-nowrap font-mono text-xs font-medium">{r.date}</span>,
                },
                {
                  key: "employee",
                  label: "Employee / Tutor",
                  sortValue: (r: any) => r.name,
                  render: (r: any) => (
                    <div>
                      <div className="font-semibold text-zinc-900 dark:text-white">{r.name}</div>
                      <div className="text-xs text-indigo-600 dark:text-indigo-400">{r.email}</div>
                    </div>
                  ),
                },
                {
                  key: "role",
                  label: "Role & Tutor",
                  render: (r: any) => (
                    <div>
                      <StatusBadge label={roleLabel(r.role)} tone={r.role === "college_admin" ? "indigo" : r.role === "super_admin" ? "warning" : "neutral"} />
                      <div className="mt-1 text-xs text-zinc-500">{r.collegeName}</div>
                    </div>
                  ),
                },
                {
                  key: "logins",
                  label: "Logins",
                  sortValue: (r: any) => r.loginCount,
                  render: (r: any) => <span className="font-semibold text-xs tabular-nums">{r.loginCount} time(s)</span>,
                },
                {
                  key: "time",
                  label: "Time Spent",
                  sortValue: (r: any) => r.totalDurationSec,
                  render: (r: any) => <span className="font-mono text-xs font-semibold tabular-nums">{fmtDur(r.totalDurationSec)}</span>,
                },
                {
                  key: "window",
                  label: "First → Last",
                  render: (r: any) => (
                    <span className="whitespace-nowrap font-mono text-xs text-zinc-500">
                      {fmtClock(r.firstLoginAt)} → {fmtClock(r.lastSeenAt)}
                    </span>
                  ),
                },
                {
                  key: "devices",
                  label: "Devices",
                  render: (r: any) => (
                    <div className="flex flex-wrap gap-1 max-w-xs">
                      {(r.devices ?? []).map((d: string) => (
                        <span key={d} className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900">
                          <Laptop size={11} className="text-zinc-400" /> {d}
                        </span>
                      ))}
                    </div>
                  ),
                },
              ]}
            />
          )}
        </div>
      )}

      {tab === "summary" && (
        <DataTable
          rows={summary}
          rowKey={(r: any) => r._id}
          loading={logs.isLoading}
          searchPlaceholder="Search employee name, email, tutor, or device…"
          searchValue={(r: any) => `${r.name} ${r.email} ${r.collegeName} ${(r.devices ?? []).join(" ")}`}
          emptyText="No employee or tutor logins recorded yet for these filters"
          columns={[
            {
              key: "name",
              label: "Employee / Tutor & Email",
              sortValue: (r: any) => r.name,
              render: (r: any) => (
                <div>
                  <div className="font-semibold text-zinc-900 dark:text-white">{r.name}</div>
                  <div className="text-xs text-indigo-600 dark:text-indigo-400">{r.email}</div>
                </div>
              ),
            },
            {
              key: "role",
              label: "Role & Tutor",
              render: (r: any) => (
                <div>
                  <StatusBadge label={roleLabel(r.role)} tone={r.role === "college_admin" ? "indigo" : r.role === "super_admin" ? "warning" : "neutral"} />
                  <div className="mt-1 text-xs text-zinc-500">{r.collegeName}</div>
                </div>
              ),
            },
            {
              key: "logins",
              label: "Login Count",
              sortValue: (r: any) => r.loginCount,
              render: (r: any) => <span className="inline-flex rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-bold tabular-nums text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">{r.loginCount} time(s)</span>,
            },
            {
              key: "time",
              label: "Time Spent",
              sortValue: (r: any) => r.totalDurationSec,
              render: (r: any) => <span className="font-mono text-xs font-semibold tabular-nums">{fmtDur(r.totalDurationSec)}</span>,
            },
            {
              key: "devices",
              label: "Devices Used by This Email",
              render: (r: any) => (
                <div className="flex flex-wrap gap-1 max-w-xs">
                  {(r.devices ?? []).map((d: string) => (
                    <span key={d} className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900">
                      <Laptop size={11} className="text-zinc-400" /> {d}
                    </span>
                  ))}
                </div>
              ),
            },
            {
              key: "last",
              label: "Last Login & Status",
              sortValue: (r: any) => r.lastLoginAt,
              render: (r: any) => (
                <div className="space-y-1">
                  <StatusBadge label={r.activeNow ? "Active" : "Offline"} tone={r.activeNow ? "success" : "neutral"} />
                  <div className="text-[11px] text-zinc-500">{fmt(r.lastLoginAt)}</div>
                </div>
              ),
            },
          ]}
        />
      )}

      {tab === "sessions" && (
        <DataTable
          rows={sessions}
          rowKey={(s: any) => s._id}
          loading={logs.isLoading}
          searchPlaceholder="Search email, device, browser, or IP…"
          searchValue={(s: any) => `${s.name} ${s.email} ${s.device} ${s.ip} ${s.collegeName}`}
          emptyText="No login sessions match these filters"
          columns={[
            { key: "email", label: "Logged-in Mail", sortValue: (s: any) => s.email, render: (s: any) => <div><div className="font-semibold text-xs">{s.name}</div><div className="text-xs text-indigo-600 dark:text-indigo-400">{s.email}</div></div> },
            { key: "role", label: "Role / Tutor", render: (s: any) => <div className="text-xs"><div>{roleLabel(s.role)}</div><div className="text-zinc-400">{s.collegeName}</div></div> },
            { key: "device", label: "Device / OS / Browser", render: (s: any) => <div><div className="text-xs font-medium">{s.device}</div><div className="text-[11px] text-zinc-400">IP: {s.ip}</div></div> },
            { key: "login", label: "Login Time", sortValue: (s: any) => s.loginAt, render: (s: any) => <span className="text-xs text-zinc-500 whitespace-nowrap">{fmt(s.loginAt)}</span> },
            { key: "duration", label: "Time Spent", sortValue: (s: any) => s.durationSec, render: (s: any) => <span className="font-mono text-xs font-semibold tabular-nums">{fmtDur(s.durationSec)}</span> },
            { key: "status", label: "Status", render: (s: any) => <StatusBadge label={s.status === "active" ? "Active" : "Ended"} tone={s.status === "active" ? "success" : "neutral"} /> },
          ]}
        />
      )}

      {tab === "audit" && (
        <DataTable
          rows={audits}
          rowKey={(a: any) => a._id}
          loading={logs.isLoading}
          searchPlaceholder="Search action, actor email, device, or entity…"
          searchValue={(a: any) => `${a.action} ${a.actor?.email ?? ""} ${a.actor?.name ?? ""} ${a.device ?? ""} ${a.entity ?? ""}`}
          emptyText="No audit log entries match these filters"
          columns={[
            { key: "time", label: "Timestamp", sortValue: (a: any) => a.createdAt, render: (a: any) => <span className="text-xs text-zinc-500 whitespace-nowrap">{fmt(a.createdAt)}</span> },
            { key: "actor", label: "Actor & Mail", render: (a: any) => <div><div className="text-xs font-semibold">{a.actor?.name ?? "System"}</div><div className="text-xs text-zinc-500">{a.actor?.email ?? "-"}</div></div> },
            { key: "action", label: "Action", sortValue: (a: any) => a.action, render: (a: any) => <StatusBadge label={a.action} tone={a.action?.includes("failed") || a.action?.includes("delete") ? "danger" : a.action?.startsWith("auth.") ? "indigo" : "neutral"} /> },
            { key: "entity", label: "Target", render: (a: any) => <span className="text-xs text-zinc-500">{a.entity || "-"}{a.entityId ? ` (${String(a.entityId).slice(-6)})` : ""}</span> },
            { key: "device", label: "Device & IP", render: (a: any) => <div className="text-xs"><div>{a.device || "-"}</div><div className="text-[11px] text-zinc-400">{a.ip || "-"}</div></div> },
          ]}
        />
      )}
    </Page>
  );
}
