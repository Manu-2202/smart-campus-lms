import { Navigate, Outlet, Route, Routes } from "react-router-dom";
import { Component, ComponentType, ErrorInfo, ReactNode, Suspense, lazy, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { isDeptLeader, isStaff, isSuperAdmin, useAuth } from "./lib/auth";
import { ThemeProvider, useTheme } from "./lib/theme";
import { get, send } from "./lib/api";
import { Sidebar } from "./components/Sidebar";
import { Header } from "./components/Header";
import Login from "./pages/Login";

const lazyRetry = <T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) =>
  lazy(() =>
    factory().catch(err => {
      const k = "sc-chunk-reload";
      const prev = Number(sessionStorage.getItem(k) || 0);
      if (Date.now() - prev > 10_000) {
        sessionStorage.setItem(k, String(Date.now()));
        window.location.reload();
      }
      throw err;
    })
  );

const Dashboard = lazyRetry(() => import("./pages/Dashboard"));
const Colleges = lazyRetry(() => import("./pages/Colleges"));
const Assignments = lazyRetry(() => import("./pages/Assignments"));
const ExamRoom = lazyRetry(() => import("./pages/ExamRoom"));
const InterviewRoom = lazyRetry(() => import("./pages/InterviewRoom"));
const VirtualInterviews = lazyRetry(() => import("./pages/VirtualInterviews"));
const Results = lazyRetry(() => import("./pages/Results"));
const Videos = lazyRetry(() => import("./pages/Videos"));
const Placements = lazyRetry(() => import("./pages/Placements"));
const LiveCams = lazyRetry(() => import("./pages/LiveCams"));
const Logs = lazyRetry(() => import("./pages/Logs"));
const LiveClassRoom = lazyRetry(() => import("./pages/LiveClassRoom"));
const Manage = lazyRetry(() => import("./pages/Manage"));
const OnlineClasses = lazyRetry(() => import("./pages/OnlineClasses"));
const Profile = lazyRetry(() => import("./pages/Profile"));
const StudentExams = lazyRetry(() => import("./pages/StudentExams"));

function Shell() {
  const { me, loading } = useAuth();
  const { theme, updateTheme } = useTheme();
  const dark = theme.mode === "dark";
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("sidebar-collapsed") === "1");
  const [mobileOpen, setMobileOpen] = useState(false);

  const staff = isStaff(me?.role);
  const sessions = useQuery({
    queryKey: ["shell-sessions-badge"],
    queryFn: () => get("/proctoring/sessions"),
    enabled: !!me && staff,
    refetchInterval: 20_000,
  });

  useEffect(() => {
    if (!me) return;
    const ping = () => send("/auth/heartbeat").catch(() => {});
    ping();
    const iv = setInterval(ping, 30_000);
    return () => clearInterval(iv);
  }, [me?._id]);

  useEffect(() => {
    localStorage.setItem("sidebar-collapsed", collapsed ? "1" : "0");
  }, [collapsed]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] dark:bg-slate-950">
        <div className="space-y-3 text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
          <p className="text-sm font-medium text-slate-500">Loading Smart Campus…</p>
        </div>
      </div>
    );
  }
  if (!me) return <Navigate to="/login" replace />;

  const list: any[] = sessions.data ?? [];
  const liveCount = list.filter(s => s.status === "active").length;
  const alertCount = list.filter(s => (s.suspiciousCount ?? 0) > 0 || s.status === "terminated").length;

  return (
    <div className="flex min-h-screen transition-colors" style={{ backgroundColor: "var(--canvas-bg)" }}>
      <Sidebar
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed(c => !c)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        liveCount={liveCount}
        alertCount={alertCount}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header dark={dark} onToggleDark={() => void updateTheme({ mode: dark ? "light" : "dark" })} onOpenMobile={() => setMobileOpen(true)} />
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function Guard({ ok, children }: { ok: boolean; children: JSX.Element }) {
  return ok ? children : <Navigate to="/" replace />;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) { return { err }; }
  componentDidCatch(err: Error, info: ErrorInfo) {
    console.error("UI Error:", err, info);
    if (/dynamically imported module|Loading chunk/i.test(err?.message || "")) {
      const k = "sc-chunk-reload";
      const prev = Number(sessionStorage.getItem(k) || 0);
      if (Date.now() - prev > 10_000) {
        sessionStorage.setItem(k, String(Date.now()));
        window.location.reload();
      }
    }
  }
  render() {
    if (this.state.err) {
      return (
        <div className="grid min-h-screen place-items-center bg-[#FAFAFA] p-6 dark:bg-[#09090B]">
          <div className="card max-w-md space-y-3 text-center">
            <h2 className="text-base font-semibold text-red-600">Something went wrong rendering this view</h2>
            <p className="text-xs text-zinc-500">{this.state.err.message}</p>
            <div className="flex justify-center gap-2">
              <button className="btn-ghost text-xs" onClick={() => this.setState({ err: null })}>Try again</button>
              <button className="btn text-xs" onClick={() => { this.setState({ err: null }); window.location.href = "/"; }}>Back to Dashboard</button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const { me } = useAuth();
  return (
    <ThemeProvider>
      <AppErrorBoundary>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-[#FAFAFA] dark:bg-[#09090B]">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
            </div>
          }
        >
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/exam/:attemptId" element={<ExamRoom />} />
            <Route path="/interview/:interviewId" element={<InterviewRoom />} />
            <Route path="/class/:classId" element={<LiveClassRoom />} />
            <Route element={<Shell />}>
              <Route index element={<Dashboard />} />
              <Route path="colleges" element={<Guard ok={isSuperAdmin(me?.role)}><Colleges /></Guard>} />
              <Route path="assignments" element={<Assignments />} />
              <Route path="online-classes" element={<OnlineClasses />} />
              <Route path="interviews" element={<VirtualInterviews />} />
              <Route path="videos" element={<Videos />} />
              <Route path="exams" element={isStaff(me?.role) ? <Navigate to="/manage" replace /> : <StudentExams />} />
              <Route path="results" element={<Results />} />
              <Route path="placements" element={<Placements />} />
              <Route path="monitor" element={<Guard ok={isStaff(me?.role)}><LiveCams initialTab="performance" /></Guard>} />
              <Route path="cams" element={<Guard ok={isStaff(me?.role)}><LiveCams /></Guard>} />
              <Route path="logs" element={<Guard ok={isDeptLeader(me?.role)}><Logs /></Guard>} />
              <Route path="manage" element={<Guard ok={isStaff(me?.role)}><Manage /></Guard>} />
              <Route path="profile" element={<Profile />} />
            </Route>
          </Routes>
        </Suspense>
      </AppErrorBoundary>
    </ThemeProvider>
  );
}
