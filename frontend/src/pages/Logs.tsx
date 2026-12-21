import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Activity, Clock, Laptop, Mail, RefreshCw, Search, Users } from "lucide-react";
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

function roleLabel(role?: string) {
  if (role === "college_admin") return "Tutor Admin";
  if (role === "student") return "User";
  if (role === "super_admin") return "Super Admin";
  if (role === "hod") return "Dept Head";
  if (role === "faculty") return "Faculty";
  return role ?? "-";
}

export default function Logs() {
  const { me } = useAuth();
  const sa = isSuperAdmin(me?.role);

  const [tab, setTab] = useState<"summary" | "sessions" | "audit">("summary");
  const [collegeId, setCollegeId] = useState("");
  const [role, setRole] = useState("workers");
  const [email, setEmail] = useState("");
  const [device, setDevice] = useState("");
  const [status, setStatus] = useState("");
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const logs = useQuery({
    queryKey: ["worker-logs", collegeId, role, email, device, status, action, from, to],
    queryFn: () => get("/admin/worker-logs", {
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
  };

  const m = logs.data?.metrics ?? { totalLogins: 0, uniqueAccounts: 0, activeNow: 0, totalDurationSec: 0 };
  const summary: any[] = logs.data?.summary ?? [];
  const sessions: any[] = logs.data?.sessions ?? [];
  const audits: any[] = logs.data?.audits ?? [];

  return (
    <Page
      title="Worker & Tutor Logs"
      subtitle="Track how many times tutors log in, time spent per session, logged-in emails, devices, and platform activity"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-ghost text-xs" onClick={resetFilters}>Clear Filters</button>
          <button type="button" className="btn text-xs" onClick={() => logs.refetch()}><RefreshCw size={13} /> Refresh</button>
        </div>
      }
    >
      {/* Metrics Strip */}
      <div className="card !p-0 grid divide-y divide-zinc-200/80 sm:grid-cols-2 sm:divide-y-0 sm:divide-x lg:grid-cols-4 dark:divide-zinc-800">
        <div className="p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500"><span>Total Logins</span><Users size={14} className="text-indigo-500" /></div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums">{m.totalLogins}</div>
          <div className="text-[11px] text-zinc-400">Filtered login sessions</div>
        </div>
        <div className="p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500"><span>Unique Emails Logged In</span><Mail size={14} className="text-sky-500" /></div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums">{m.uniqueAccounts}</div>
          <div className="text-[11px] text-zinc-400">Distinct tutor / worker accounts</div>
        </div>
        <div className="p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500"><span>Active Tutors / Workers</span><Activity size={14} className="text-emerald-500" /></div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-emerald-600">{m.activeNow}</div>
          <div className="text-[11px] text-zinc-400">Online within last 5 min</div>
        </div>
        <div className="p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500"><span>Total Time Spent</span><Clock size={14} className="text-amber-500" /></div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums">{fmtDur(m.totalDurationSec)}</div>
          <div className="text-[11px] text-zinc-400">Cumulative tracked session time</div>
        </div>
      </div>

      {/* Comprehensive Log Filters */}
      <div className="card space-y-3 py-3.5">
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              className="input !pl-8 !py-1.5 text-xs"
              placeholder="Filter by logged-in email (mail)…"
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
            <option value="workers">Workers &amp; Tutors (All Staff)</option>
            <option value="all">Everyone (Tutors + Users)</option>
            <option value="college_admin">Tutor Admins Only</option>
            <option value="hod">Dept Heads</option>
            <option value="faculty">Faculty</option>
            <option value="super_admin">Super Admins</option>
            <option value="student">Users Only</option>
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
          <input className="input !py-1.5 text-xs" type="text" placeholder="Filter action (e.g. auth.login, exam, job)…" value={action} onChange={e => setAction(e.target.value)} />
          <input className="input !py-1.5 text-xs" type="date" title="From date" value={from} onChange={e => setFrom(e.target.value)} />
          <input className="input !py-1.5 text-xs" type="date" title="To date" value={to} onChange={e => setTo(e.target.value)} />
        </div>
      </div>

      {/* View Switcher Tabs */}
      <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-200/80 bg-white p-1 w-fit dark:border-zinc-800 dark:bg-[#111114]">
        {([
          ["summary", `Tutor Login Summary (${summary.length})`],
          ["sessions", `Devices & Session Duration (${sessions.length})`],
          ["audit", `Activity Audit Trail (${audits.length})`],
        ] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={tab === k ? "btn !py-1.5 !px-3 text-xs" : "btn-ghost !border-0 !shadow-none !py-1.5 !px-3 text-xs"}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "summary" && (
        <DataTable
          rows={summary}
          rowKey={(r: any) => r._id}
          loading={logs.isLoading}
          searchPlaceholder="Search name, email, tutor, or device…"
          searchValue={(r: any) => `${r.name} ${r.email} ${r.collegeName} ${(r.devices ?? []).join(" ")}`}
          emptyText="No tutor or worker logins recorded yet for these filters"
          columns={[
            {
              key: "name",
              label: "Tutor / Worker & Email",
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
