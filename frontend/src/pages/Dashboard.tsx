import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle, Calendar, CheckCircle2, ExternalLink,
  Plus, ShieldAlert, Users, Video,
} from "lucide-react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell,
  Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { get, send } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";
import { useTheme } from "../lib/theme";
import {
  EmptyState, ErrorBox, LoadingSkeleton, StatusBadge, fmt,
  useToast,
} from "../components/ui";

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export default function Dashboard() {
  const { me } = useAuth();
  const { accentHex } = useTheme();
  const nav = useNavigate();
  const toast = useToast();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);
  const [collegeId, setCollegeId] = useState("");
  const colleges = useQuery({ queryKey: ["colleges"], queryFn: () => get("/colleges"), enabled: sa });
  const cf = sa && collegeId ? { collegeId } : undefined;

  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["dash", collegeId || "all"], queryFn: () => get("/admin/dashboard", cf) });
  const sessions = useQuery({ queryKey: ["dash-sessions", collegeId || "all"], queryFn: () => get("/proctoring/sessions", cf), enabled: staff });
  const exams = useQuery({ queryKey: ["dash-exams", collegeId || "all"], queryFn: () => get("/examinations", { ...(cf ?? {}), pageSize: 100 }), enabled: staff });
  const interviews = useQuery({ queryKey: ["dash-interviews", collegeId || "all"], queryFn: () => get("/interviews", cf) });
  const events = useQuery({ queryKey: ["dash-events", collegeId || "all"], queryFn: () => get("/proctoring/events", { ...(cf ?? {}), pageSize: 50 }), enabled: staff });
  const recentUsers = useQuery({ queryKey: ["dash-users", collegeId || "all"], queryFn: () => get("/admin/users", { role: "student", ...(cf ?? {}), pageSize: 6 }), enabled: staff });
  const myExams = useQuery({ queryKey: ["my-exams"], queryFn: () => get("/examinations/available"), enabled: me?.role === "student", refetchInterval: 10_000 });
  const myOnlineClasses = useQuery({ queryKey: ["my-online-classes"], queryFn: () => get("/online-classes"), enabled: me?.role === "student", refetchInterval: 15_000 });
  const myPublishedClasses = useQuery({ queryKey: ["my-published-recordings"], queryFn: () => get("/online-classes/recordings/published"), enabled: me?.role === "student", refetchInterval: 15_000 });
  const [dashNow, setDashNow] = useState(Date.now());
  const startedExamRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (me?.role !== "student") return;
    const iv = setInterval(() => setDashNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [me?.role]);

  const examOffset = useMemo(() => {
    const sNow = (myExams.data as any[])?.[0]?.serverNow;
    return typeof sNow === "number" ? sNow - Date.now() : 0;
  }, [myExams.data]);

  useEffect(() => {
    if (me?.role !== "student" || !Array.isArray(myExams.data)) return;
    const ts = dashNow + examOffset;
    for (const e of myExams.data as any[]) {
      const sTs = new Date(e.startTime).getTime();
      const eTs = new Date(e.endTime).getTime();
      if (ts >= sTs && ts < eTs && ts - sTs <= 5000 && !startedExamRef.current.has(String(e._id))) {
        startedExamRef.current.add(String(e._id));
        toast.success("Examination started", `"${e.title}" is now live — click Start Exam.`);
      }
    }
  }, [dashNow, examOffset, myExams.data, me?.role, toast]);

  const analytics = useMemo(() => {
    const sessList: any[] = sessions.data ?? [];
    const exList: any[] = exams.data ?? [];
    const ivList: any[] = interviews.data ?? [];
    const evList: any[] = events.data ?? [];

    const nowTs = Date.now();
    const activeExamsCount = exList.filter(e => e.published && new Date(e.startTime).getTime() <= nowTs && nowTs < new Date(e.endTime).getTime()).length;
    const scheduledInterviewsCount = ivList.filter(i => i.status === "scheduled" || i.status === "in_progress").length;

    const completedCount = sessList.filter(s => s.status === "completed").length;
    const activeCount = sessList.filter(s => s.status === "active").length;
    const terminatedCount = sessList.filter(s => s.status === "terminated").length;
    const totalFinishedOrActive = completedCount + activeCount + terminatedCount;
    const completionRate = totalFinishedOrActive > 0 ? Math.round((completedCount / totalFinishedOrActive) * 100) : 0;

    // Session Status Distribution
    const statusDist = [
      { name: "Completed", value: completedCount, color: "#10B981" },
      { name: "Active", value: activeCount, color: "#4F46E5" },
      { name: "Terminated", value: terminatedCount, color: "#EF4444" },
    ];

    // Timeline grouped by date
    const timeMap = new Map<string, { day: string; exams: number; interviews: number; alerts: number }>();
    const touch = (d?: string) => {
      const k = d ? new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "Today";
      if (!timeMap.has(k)) timeMap.set(k, { day: k, exams: 0, interviews: 0, alerts: 0 });
      return timeMap.get(k)!;
    };
    for (const s of sessList) {
      const row = touch(s.startedAt);
      if (s.mode === "interview") row.interviews += 1;
      else row.exams += 1;
    }
    for (const e of evList) touch(e.createdAt).alerts += 1;
    const timeline = [...timeMap.values()].slice(-7);

    // Participation per exam (top 6)
    const examMap = new Map<string, number>();
    for (const s of sessList) {
      if (s.mode !== "interview") examMap.set(s.title || "Exam", (examMap.get(s.title || "Exam") ?? 0) + 1);
    }
    const participation = [...examMap.entries()].slice(0, 6).map(([name, attempts]) => ({ name: name.slice(0, 18), attempts }));

    // Interview status trends
    const ivDist = ["scheduled", "in_progress", "completed", "terminated"].map(st => ({
      name: st.replace("_", " "),
      value: ivList.filter(i => i.status === st).length,
    })).filter(x => x.value > 0);

    return {
      activeExamsCount,
      scheduledInterviewsCount,
      completionRate,
      completedCount,
      activeCount,
      terminatedCount,
      totalFinishedOrActive,
      statusDist,
      timeline,
      participation,
      ivDist,
      recentExamActivity: sessList.filter(s => s.mode !== "interview").slice(0, 5),
      upcomingInterviews: ivList.filter(i => i.status === "scheduled" || i.status === "in_progress").slice(0, 5),
      recentAlerts: evList.slice(0, 5),
    };
  }, [sessions.data, exams.data, interviews.data, events.data]);

  const startExam = async (e: any) => {
    try {
      const r = await send(`/examinations/${e._id}/start`, { consent: true });
      nav(`/exam/${r.attemptId}`);
    } catch (x: any) {
      toast.error("Cannot start examination", x.message);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-5">
        <LoadingSkeleton h="h-12 w-80" />
        <LoadingSkeleton h="h-24" />
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="lg:col-span-8"><LoadingSkeleton h="h-64" /></div>
          <div className="lg:col-span-4"><LoadingSkeleton h="h-64" /></div>
        </div>
      </div>
    );
  }
  if (error) return <ErrorBox e={error} onRetry={() => refetch()} />;

  const todayLabel = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  // ---- Staff / Admin Editorial Dashboard ----
  if (staff) {
    return (
      <div className="space-y-6 animate-fade-in">
        {/* Top Section: Welcome, Date & Quick Actions */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200/80 pb-5 dark:border-zinc-800">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-zinc-500">
              <Calendar size={13} />
              <span>{todayLabel}</span>
            </div>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-white">
              {greeting()}, {me?.name}
            </h1>
            <p className="mt-0.5 text-[13px] text-zinc-500">
              {data.college?.name ?? "All Tutors & Colleges"} · Operational overview across examinations, interviews, and proctoring
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {sa && (
              <select className="input !w-52 text-xs" value={collegeId} onChange={e => setCollegeId(e.target.value)}>
                <option value="">All Tutors (Compare All)</option>
                {colleges.data?.map((c: any) => <option key={c._id} value={c._id}>{c.name} ({c.code})</option>)}
              </select>
            )}
            <Link to="/interviews?action=schedule" className="btn-ghost">
              <Video size={14} /> Schedule Interview
            </Link>
            <Link to="/manage?tab=create" className="btn">
              <Plus size={14} /> Create Examination
            </Link>
          </div>
        </div>

        {/* Overview Metrics Bar (4 segmented metrics in clean enterprise bar) */}
        <div className="card !p-0 grid divide-y divide-zinc-200/80 sm:grid-cols-2 sm:divide-y-0 sm:divide-x lg:grid-cols-4 dark:divide-zinc-800">
          <div className="p-5">
            <div className="text-xs font-medium text-zinc-500">Total Users</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{data.students ?? 0}</span>
              <span className="text-xs text-zinc-400">Enrolled</span>
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs font-medium text-zinc-500">Active Examinations</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{analytics.activeExamsCount}</span>
              <span className="text-xs text-zinc-400">{(exams.data ?? []).length} total</span>
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs font-medium text-zinc-500">Scheduled Interviews</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{analytics.scheduledInterviewsCount}</span>
              <span className="text-xs text-zinc-400">{(interviews.data ?? []).length} total</span>
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs font-medium text-zinc-500">Session Completion Rate</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{analytics.completionRate}%</span>
              <span className="text-xs text-emerald-600 font-medium">{analytics.completedCount} completed</span>
            </div>
          </div>
        </div>

        {/* Analytics Section (Asymmetric 8/4 editorial split + 6/6 row) */}
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="card lg:col-span-8 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">User Activity Over Time</h2>
                <p className="text-xs text-zinc-500">Examinations, interviews &amp; proctoring alerts by date</p>
              </div>
              <StatusBadge label="Live Backend Data" tone="neutral" />
            </div>
            <div style={{ height: 240 }}>
              {!analytics.timeline.length ? (
                <EmptyState text="No session activity recorded yet" />
              ) : (
                <ResponsiveContainer>
                  <AreaChart data={analytics.timeline}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.18} vertical={false} />
                    <XAxis dataKey="day" fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                    <Area type="monotone" dataKey="exams" stroke={accentHex} fill={accentHex} fillOpacity={0.14} strokeWidth={2} name="Exams" />
                    <Area type="monotone" dataKey="interviews" stroke="#10B981" fill="#10B981" fillOpacity={0.12} strokeWidth={2} name="Interviews" />
                    <Area type="monotone" dataKey="alerts" stroke="#F59E0B" fill="#F59E0B" fillOpacity={0.1} strokeWidth={1.5} name="Alerts" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="card lg:col-span-4 flex flex-col justify-between space-y-4">
            <div>
              <h2 className="text-sm font-semibold">Session Status Distribution</h2>
              <p className="text-xs text-zinc-500">Exams &amp; interviews across all states</p>
            </div>
            <div className="space-y-3.5">
              {analytics.statusDist.map(s => {
                const pct = analytics.totalFinishedOrActive > 0 ? Math.round((s.value / analytics.totalFinishedOrActive) * 100) : 0;
                return (
                  <div key={s.name} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-zinc-700 dark:text-zinc-300">{s.name}</span>
                      <span className="tabular-nums text-zinc-500">{s.value} ({pct}%)</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                      <div className="h-1.5 rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: s.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between border-t border-zinc-100 pt-3 text-xs dark:border-zinc-800">
              <span className="text-zinc-500">Database Health</span>
              <StatusBadge label={data.health?.db === "up" || data.health?.db === "ok" ? "Operational" : "Degraded"} tone={data.health?.db === "up" || data.health?.db === "ok" ? "success" : "danger"} />
            </div>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <div className="card space-y-3">
            <div>
              <h2 className="text-sm font-semibold">{data.perCollege?.length ? "Tutor / College Comparison" : "Examination Participation"}</h2>
              <p className="text-xs text-zinc-500">{data.perCollege?.length ? "Comparing users, exams & interviews across all tutors" : "Attempt volume per assessment"}</p>
            </div>
            <div style={{ height: 220 }}>
              {data.perCollege?.length ? (
                <ResponsiveContainer>
                  <BarChart data={data.perCollege}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.18} vertical={false} />
                    <XAxis dataKey="name" fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                    <Bar dataKey="students" fill={accentHex} radius={[4, 4, 0, 0]} name="Users" />
                    <Bar dataKey="exams" fill="#0EA5E9" radius={[4, 4, 0, 0]} name="Exams" />
                    <Bar dataKey="interviews" fill="#10B981" radius={[4, 4, 0, 0]} name="Interviews" />
                  </BarChart>
                </ResponsiveContainer>
              ) : !analytics.participation.length ? (
                <EmptyState text="No examination attempts yet" />
              ) : (
                <ResponsiveContainer>
                  <BarChart data={analytics.participation}>
                    <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.18} vertical={false} />
                    <XAxis dataKey="name" fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                    <Bar dataKey="attempts" fill={accentHex} radius={[4, 4, 0, 0]} name="Attempts" />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="card space-y-3">
            <div>
              <h2 className="text-sm font-semibold">Interview Completion Trends</h2>
              <p className="text-xs text-zinc-500">Breakdown of virtual interview outcomes</p>
            </div>
            <div style={{ height: 210 }}>
              {!analytics.ivDist.length ? (
                <EmptyState text="No virtual interviews scheduled yet" />
              ) : (
                <ResponsiveContainer>
                  <PieChart>
                    <Pie data={analytics.ivDist} dataKey="value" nameKey="name" innerRadius={50} outerRadius={78} paddingAngle={3}>
                      {analytics.ivDist.map((entry, idx) => (
                        <Cell
                          key={entry.name}
                          fill={entry.name === "completed" ? "#10B981" : entry.name === "terminated" ? "#EF4444" : idx === 0 ? accentHex : "#0EA5E9"}
                        />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </div>

        {/* All Tutors / Colleges Side-by-Side Comparison (Super Admin) */}
        {sa && data.perCollege?.length > 0 && (
          <div className="card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">
                  {collegeId ? "Filtered Tutor Overview" : `All Tutors / Colleges Comparison (${data.perCollege.length})`}
                </h2>
                <p className="text-xs text-zinc-500">Compare users, exams, interviews &amp; online classes across tutors. Click a row to filter.</p>
              </div>
              {collegeId && (
                <button type="button" className="btn-ghost !py-1 !px-2.5 text-xs" onClick={() => setCollegeId("")}>
                  Show All Tutors
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-zinc-200/80 text-left text-zinc-500 dark:border-zinc-800">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Tutor / College</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 px-3 font-medium text-right">Users</th>
                    <th className="py-2 px-3 font-medium text-right">Exams</th>
                    <th className="py-2 px-3 font-medium text-right">Interviews</th>
                    <th className="py-2 pl-3 font-medium text-right">Online Classes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                  {data.perCollege.map((c: any) => (
                    <tr
                      key={c._id}
                      onClick={() => setCollegeId(prev => (prev === c._id ? "" : c._id))}
                      className="cursor-pointer transition hover:bg-zinc-50 dark:hover:bg-zinc-900/60"
                    >
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold text-zinc-900 dark:text-white">{c.name}</div>
                        <div className="text-[11px] text-zinc-400">{c.code}</div>
                      </td>
                      <td className="py-2.5 px-3"><StatusBadge label={c.active ? "Active" : "Inactive"} tone={c.active ? "success" : "danger"} /></td>
                      <td className="py-2.5 px-3 text-right font-semibold tabular-nums">{c.students ?? 0}</td>
                      <td className="py-2.5 px-3 text-right tabular-nums">{c.exams ?? 0}</td>
                      <td className="py-2.5 px-3 text-right tabular-nums">{c.interviews ?? 0}</td>
                      <td className="py-2.5 pl-3 text-right tabular-nums">{c.onlineClasses ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Activity Section (3 focused panels) */}
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="card space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Recent Examination Activity</h3>
              <Link to="/cams?tab=performance" className="text-xs font-medium text-indigo-600 hover:underline">View all</Link>
            </div>
            {!analytics.recentExamActivity.length ? (
              <EmptyState text="No exam activity yet" />
            ) : (
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {analytics.recentExamActivity.map((s: any) => (
                  <div key={s._id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-zinc-900 dark:text-white">{s.candidateName}</div>
                      <div className="truncate text-zinc-500">{s.title}</div>
                    </div>
                    <StatusBadge label={s.status} tone={s.status === "terminated" ? "danger" : s.status === "completed" ? "success" : "indigo"} />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Upcoming Interviews</h3>
              <Link to="/interviews" className="text-xs font-medium text-indigo-600 hover:underline">Manage</Link>
            </div>
            {!analytics.upcomingInterviews.length ? (
              <EmptyState text="No upcoming interviews" />
            ) : (
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {analytics.upcomingInterviews.map((iv: any) => (
                  <div key={iv._id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-zinc-900 dark:text-white">{iv.title}</div>
                      <div className="truncate text-zinc-500">{iv.candidate?.name} · {fmt(iv.scheduledAt)}</div>
                    </div>
                    <button type="button" className="btn-ghost !px-2 !py-1 text-[11px]" onClick={() => window.open(`/interview/${iv._id}`, "_blank", "noopener")}>
                      Join
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Registrations &amp; System Alerts</h3>
              <Link to="/cams" className="text-xs font-medium text-indigo-600 hover:underline">Live Monitor</Link>
            </div>
            <div className="space-y-2.5">
              {analytics.recentAlerts.slice(0, 3).map((ev: any) => (
                <div key={ev._id} className="flex items-start gap-2.5 rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                  {ev.severity === "high" ? <ShieldAlert size={14} className="mt-0.5 shrink-0 text-red-600" /> : <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-500" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-zinc-900 dark:text-white">{ev.student?.name ?? "User"} · {ev.type}</div>
                    <div className="truncate text-zinc-500">{ev.description || fmt(ev.createdAt)}</div>
                  </div>
                </div>
              ))}
              {(recentUsers.data ?? []).slice(0, 2).map((u: any) => (
                <div key={u._id} className="flex items-center justify-between text-xs text-zinc-500 pt-1">
                  <span className="flex items-center gap-1.5 truncate"><Users size={12} /> New user: <b className="text-zinc-800 dark:text-zinc-200">{u.name}</b></span>
                  <span className="shrink-0">{u.rollNo || u.collegeId?.code}</span>
                </div>
              ))}
              {!analytics.recentAlerts.length && !(recentUsers.data ?? []).length && <EmptyState text="No recent alerts or registrations" />}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---- Candidate / Student Dashboard ----
  const presentExams = myExams.data ?? [];
  const ivList: any[] = interviews.data ?? [];
  const myClasses: any[] = myOnlineClasses.data ?? [];
  const myRecClasses: any[] = myPublishedClasses.data ?? [];

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="border-b border-zinc-200/80 pb-5 dark:border-zinc-800">
        <div className="text-xs font-medium text-zinc-500">{todayLabel}</div>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-white">{greeting()}, {me?.name}</h1>
        <p className="mt-0.5 text-[13px] text-zinc-500">{data.profile?.collegeId?.name ?? "Smart Campus User Portal"}</p>
      </div>

      <div className="card !p-0 grid divide-y divide-zinc-200/80 sm:grid-cols-2 sm:divide-y-0 sm:divide-x lg:grid-cols-4 dark:divide-zinc-800">
        <div className="p-5"><div className="text-xs font-medium text-zinc-500">Tutor</div><div className="mt-2 text-2xl font-semibold">{data.profile?.collegeId?.code ?? "-"}</div></div>
        <div className="p-5"><div className="text-xs font-medium text-zinc-500">Assigned Tests</div><div className="mt-2 text-2xl font-semibold tabular-nums">{presentExams.length}</div></div>
        <div className="p-5"><div className="text-xs font-medium text-zinc-500">Tests Attended</div><div className="mt-2 text-2xl font-semibold tabular-nums">{data.testsAttended ?? 0}</div></div>
        <div className="p-5"><div className="text-xs font-medium text-zinc-500">Online Classes</div><div className="mt-2 text-2xl font-semibold tabular-nums">{myClasses.length}</div></div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="card space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Available Examinations</h2>
            <Link to="/exams" className="text-xs font-medium text-indigo-600 hover:underline">All Exams</Link>
          </div>
          {!presentExams.length ? <EmptyState text="No examinations assigned right now" /> : (
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {presentExams.map((e: any) => {
                const ts = dashNow + examOffset;
                const sTs = new Date(e.startTime).getTime();
                const eTs = new Date(e.endTime).getTime();
                const live = sTs <= ts && ts < eTs;
                const ended = ts >= eTs;
                const secUntilStart = !live && !ended ? Math.max(0, Math.ceil((sTs - ts) / 1000)) : 0;
                const mm = String(Math.floor(secUntilStart / 60)).padStart(2, "0");
                const ss = String(secUntilStart % 60).padStart(2, "0");
                return (
                  <div key={e._id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 font-semibold text-sm text-zinc-900 dark:text-white">
                        <span>{e.title}</span>
                        <StatusBadge
                          label={e.terminated ? "Terminated" : ended ? "Closed" : live ? "Live" : `Starts in ${mm}:${ss}`}
                          tone={e.terminated ? "danger" : ended ? "neutral" : live ? "success" : "info"}
                        />
                      </div>
                      <div className="text-zinc-500">{fmt(e.startTime)} → {fmt(e.endTime)} · {e.durationMin}m</div>
                      {e.terminated && <div className="font-medium text-red-600">{e.terminationReason || "Terminated"}</div>}
                    </div>
                    <button className="btn text-xs" disabled={e.terminated || !live || (e.attemptsUsed >= e.maxAttempts && !e.activeAttemptId)} onClick={() => startExam(e)}>
                      {e.terminated ? "Blocked" : ended ? "Closed" : e.activeAttemptId ? "Resume" : live ? "Start Exam" : "Scheduled"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Virtual Interviews</h2>
            <Link to="/interviews" className="text-xs font-medium text-indigo-600 hover:underline">View all</Link>
          </div>
          {!ivList.length ? <EmptyState text="No virtual interviews scheduled" /> : (
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {ivList.map((iv: any) => {
                const blocked = iv.status === "terminated" || iv.status === "completed";
                return (
                  <div key={iv._id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 font-semibold text-sm text-zinc-900 dark:text-white">
                        <span>{iv.title}</span>
                        <StatusBadge label={iv.status.replace("_", " ")} tone={iv.status === "terminated" ? "danger" : iv.status === "completed" ? "success" : "indigo"} />
                      </div>
                      <div className="text-zinc-500">Interviewer: {iv.interviewer?.name ?? "-"} · {fmt(iv.scheduledAt)}</div>
                    </div>
                    <button className="btn text-xs" disabled={blocked} onClick={() => window.open(`/interview/${iv._id}`, "_blank", "noopener")}>
                      <ExternalLink size={12} /> {blocked ? iv.status : "Join Room"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Online Classes</h2>
            <div className="flex items-center gap-3">
              {myRecClasses.length > 0 && (
                <Link to="/online-classes?tab=recordings" className="text-xs font-medium text-emerald-600 hover:underline">
                  Recordings ({myRecClasses.length})
                </Link>
              )}
              <Link to="/online-classes?tab=all" className="text-xs font-medium text-indigo-600 hover:underline">Enrolled Classes</Link>
            </div>
          </div>
          {!myClasses.length && !myRecClasses.length ? <EmptyState text="No online classes scheduled right now" /> : (
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {myClasses.slice(0, 5).map((oc: any) => {
                const closed = oc.status === "completed" || oc.status === "cancelled";
                return (
                  <div key={oc._id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 font-semibold text-sm text-zinc-900 dark:text-white">
                        <span>{oc.title}</span>
                        <StatusBadge label={oc.status} tone={oc.status === "live" ? "success" : oc.status === "completed" ? "neutral" : "info"} />
                        {oc.recordingPublished && <StatusBadge label="Recorded" tone="indigo" />}
                      </div>
                      <div className="text-zinc-500">{oc.instructorName || oc.instructor?.name || "Instructor"} · {fmt(oc.scheduledAt)}</div>
                    </div>
                    {!closed ? (
                      <Link to={`/class/${oc._id}`} className="btn text-xs">
                        <Video size={12} /> Join Class
                      </Link>
                    ) : (
                      <Link to="/online-classes?tab=recordings" className="btn-ghost text-xs">
                        {oc.recordingPublished ? "Watch Recording" : "View"}
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card space-y-3">
          <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">Upcoming Assignments</h2><Link className="text-xs font-medium text-indigo-600 hover:underline" to="/assignments">Open</Link></div>
          {data.assignments?.length ? data.assignments.map((a: any) => (
            <div key={a._id} className="flex justify-between border-b border-zinc-100 py-2 text-xs dark:border-zinc-800"><span className="font-medium">{a.title}</span><span className="text-zinc-500">{fmt(a.dueDate)}</span></div>
          )) : <EmptyState text="No pending assignments" />}
        </div>

        <div className="card space-y-3">
          <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">Recent Results</h2><Link className="text-xs font-medium text-indigo-600 hover:underline" to="/results">Full analytics</Link></div>
          {data.results?.length ? data.results.map((r: any) => (
            <div key={r._id} className="flex justify-between border-b border-zinc-100 py-2 text-xs dark:border-zinc-800">
              <span className="font-medium">{r.exam?.title}</span>
              <span className="inline-flex items-center gap-1.5 font-semibold"><CheckCircle2 size={12} className="text-emerald-600" />{r.percent}% · {r.grade}</span>
            </div>
          )) : <EmptyState text="No published results yet" />}
        </div>
      </div>
    </div>
  );
}
