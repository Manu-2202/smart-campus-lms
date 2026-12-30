import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell, ChevronDown, ChevronRight, GraduationCap, LogOut,
  Menu, Moon, Search, Settings, Sun, User, X,
} from "lucide-react";
import { get, send } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";

function getBreadcrumbs(pathname: string, search: string): string[] {
  const sp = new URLSearchParams(search);
  const tab = sp.get("tab");
  if (pathname === "/") return ["Overview", "Dashboard"];
  if (pathname === "/manage") {
    if (tab === "users") return ["Users", "Users & Tutors"];
    return ["Examinations", "Create Examination & Add Users"];
  }
  if (pathname === "/interviews") return ["Interviews & Live", "Virtual Interviews"];
  if (pathname === "/cams" || pathname === "/monitor") return ["Interviews & Live", "Live Interview & Performance"];
  if (pathname === "/exams") return ["Examinations", "Exams"];
  if (pathname === "/results") return ["Examinations", "Results & Analytics"];
  if (pathname === "/online-classes") {
    const map: Record<string, string> = {
      all: "All Classes",
      create: "Create New Class",
      publish: "Publish Class",
      recordings: "Recorded Classes",
    };
    return ["Online Classes", map[tab || "all"] || "All Classes"];
  }
  if (pathname === "/assignments") return ["Users & Jobs", "Assignments"];
  if (pathname === "/videos") return ["Users & Jobs", "Classes & PDFs"];
  if (pathname === "/placements") return ["Users & Jobs", "Job Applications"];
  if (pathname === "/colleges") return ["Overview", "Tutors"];
  if (pathname === "/logs") return ["System", "Employee & Tutor Logs"];
  if (pathname === "/profile") return tab === "security" ? ["Account", "Account Settings"] : ["Account", "My Profile"];
  return ["Workspace"];
}

export function Header({
  dark,
  onToggleDark,
  onOpenMobile,
}: {
  dark: boolean;
  onToggleDark: () => void;
  onOpenMobile: () => void;
}) {
  const { me, logout } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdIdx, setCmdIdx] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);

  const notifRef = useRef<HTMLDivElement>(null);
  const userRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const notes = useQuery({
    queryKey: ["header-notes", me?._id],
    queryFn: () => get("/admin/notifications"),
    enabled: !!me,
    refetchInterval: 30_000,
  });

  const exams = useQuery({ queryKey: ["cmd-exams"], queryFn: () => get("/examinations", { pageSize: 100 }), enabled: !!me && staff && cmdOpen });
  const interviews = useQuery({ queryKey: ["cmd-ivs"], queryFn: () => get("/interviews"), enabled: !!me && cmdOpen });
  const classes = useQuery({ queryKey: ["cmd-classes"], queryFn: () => get("/videos"), enabled: !!me && cmdOpen });
  const assignments = useQuery({ queryKey: ["cmd-assignments"], queryFn: () => get("/academics/assignments"), enabled: !!me && cmdOpen });
  const onlineClasses = useQuery({ queryKey: ["cmd-online-classes"], queryFn: () => get("/online-classes"), enabled: !!me && cmdOpen });
  const users = useQuery({ queryKey: ["cmd-users"], queryFn: () => get("/admin/users", { pageSize: 100 }), enabled: !!me && staff && cmdOpen });
  const colleges = useQuery({ queryKey: ["cmd-colleges"], queryFn: () => get("/colleges"), enabled: !!me && sa && cmdOpen });

  const noteItems: any[] = Array.isArray(notes.data) ? notes.data : [];
  const unreadCount = noteItems.filter(n => !n.read).length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen(o => !o);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
        setNotifOpen(false);
        setUserOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (cmdOpen) {
      setCmdIdx(0);
      setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  }, [cmdOpen]);

  useEffect(() => { setCmdIdx(0); }, [cmdQuery]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
      if (userRef.current && !userRef.current.contains(e.target as Node)) setUserOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const markNotificationsRead = async () => {
    const current: any[] = qc.getQueryData(["header-notes", me?._id]) ?? noteItems;
    if (!current.some(n => !n.read)) return;
    qc.setQueryData(["header-notes", me?._id], (old: any) =>
      Array.isArray(old) ? old.map((item: any) => ({ ...item, read: true })) : old
    );
    try {
      await send("/admin/notifications/read", {});
      qc.invalidateQueries({ queryKey: ["header-notes"] });
    } catch {
      qc.invalidateQueries({ queryKey: ["header-notes"] });
    }
  };

  const markSingleRead = async (id: string) => {
    qc.setQueryData(["header-notes", me?._id], (old: any) =>
      Array.isArray(old) ? old.map((item: any) => (item._id === id ? { ...item, read: true } : item)) : old
    );
    try {
      await send(`/admin/notifications/${id}/read`, {});
      qc.invalidateQueries({ queryKey: ["header-notes"] });
    } catch {
      qc.invalidateQueries({ queryKey: ["header-notes"] });
    }
  };

  const toggleNotifications = () => {
    const next = !notifOpen;
    setNotifOpen(next);
    setUserOpen(false);
    if (next) void markNotificationsRead();
  };

  const cmdResults = useMemo(() => {
    const staticPages = staff
      ? [
          { label: "Tutors", group: "Overview", to: "/colleges" },
          { label: "Dashboard", group: "Overview", to: "/" },
          { label: "Create Examination & Add Users", group: "Examinations", to: "/manage?tab=create" },
          { label: "Results", group: "Examinations", to: "/results?view=scores" },
          { label: "Virtual Interviews", group: "Interviews & Live", to: "/interviews" },
          { label: "Live Interview & Performance", group: "Interviews & Live", to: "/cams" },
          { label: "Online Classes", group: "Users & Jobs", to: "/online-classes" },
          { label: "Assignments", group: "Users & Jobs", to: "/assignments" },
          { label: "Classes & PDFs", group: "Users & Jobs", to: "/videos" },
          { label: "Job Applications", group: "Users & Jobs", to: "/placements" },
          { label: "Employee & Tutor Logs", group: "System", to: "/logs" },
          { label: "Account Settings", group: "System", to: "/profile?tab=security" },
        ]
      : [
          { label: "Dashboard", group: "Overview", to: "/" },
          { label: "Exams", group: "Examinations", to: "/exams" },
          { label: "Results", group: "Examinations", to: "/results" },
          { label: "Virtual Interviews", group: "Users & Jobs", to: "/interviews" },
          { label: "Online Classes", group: "Users & Jobs", to: "/online-classes" },
          { label: "Assignments", group: "Users & Jobs", to: "/assignments" },
          { label: "Classes & PDFs", group: "Users & Jobs", to: "/videos" },
          { label: "Job Applications", group: "Users & Jobs", to: "/placements" },
          { label: "My Profile", group: "System", to: "/profile?tab=personal" },
        ];
    const exItems = (exams.data ?? []).map((e: any) => ({ label: e.title, sub: `${e.totalMarks ?? 0} marks`, group: "Examination", to: "/manage?tab=create&view=list" }));
    const ivItems = (interviews.data ?? []).map((i: any) => ({ label: `${i.title}${i.candidateName || i.candidate?.name ? ` (${i.candidateName || i.candidate?.name})` : ""}`, sub: i.status, group: "Interview", to: "/interviews" }));
    const ocItems = (onlineClasses.data ?? []).map((c: any) => ({ label: c.title, sub: c.collegeId?.name ?? "", group: "Online Class", to: "/online-classes" }));
    const clsItems = (classes.data ?? []).map((v: any) => ({ label: v.title, sub: v.unit ?? "", group: "Classes & PDF", to: "/videos" }));
    const asgItems = (assignments.data ?? []).map((a: any) => ({ label: a.title, sub: "", group: "Assignment", to: "/assignments" }));
    const colItems = (colleges.data ?? []).map((c: any) => ({ label: `${c.name}${c.code ? ` (${c.code})` : ""}`, sub: c.contactEmail ?? "", group: "Tutor", to: "/colleges" }));
    const usrItems = (users.data ?? []).map((u: any) => ({ label: u.name, sub: `${u.email} · ${u.collegeId?.name ?? ""}`, group: u.role === "college_admin" ? "Tutor Admin" : "User", to: "/manage?tab=users" }));
    const all: Array<{ label: string; group: string; to: string; sub?: string }> = [...staticPages, ...colItems, ...exItems, ...ivItems, ...ocItems, ...clsItems, ...asgItems, ...usrItems];
    const q = cmdQuery.trim().toLowerCase();
    return q ? all.filter(x => `${x.label} ${x.sub ?? ""} ${x.group}`.toLowerCase().includes(q)).slice(0, 14) : all.slice(0, 10);
  }, [staff, cmdQuery, exams.data, interviews.data, onlineClasses.data, classes.data, assignments.data, colleges.data, users.data]);

  if (!me) return null;
  const crumbs = getBreadcrumbs(loc.pathname, loc.search);
  const orgLabel = me.college?.name || "Smart Campus";
  const initials = (me.name || "U").split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();

  return (
    <>
      <header
        className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-zinc-200/80 px-4 backdrop-blur-md transition-colors md:px-6 dark:border-zinc-800/90"
        style={{ backgroundColor: "color-mix(in srgb, var(--surface-bg) 92%, transparent)" }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobile}
            className="rounded-lg border border-zinc-200 p-1.5 text-zinc-600 transition hover:bg-zinc-100 md:hidden dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label="Open menu"
          >
            <Menu size={16} />
          </button>

          <button
            type="button"
            onClick={() => nav("/")}
            className="flex items-center gap-2 rounded-lg text-left transition hover:opacity-85 md:hidden"
          >
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-indigo-600 text-white shadow-xs">
              <GraduationCap size={15} />
            </span>
            <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-white">{orgLabel}</span>
          </button>

          <nav aria-label="Breadcrumb" className="hidden sm:flex items-center gap-1.5 text-xs">
            <span className="font-medium text-zinc-500 dark:text-zinc-400">{me.college?.code ?? orgLabel}</span>
            {crumbs.map((c, idx) => (
              <span key={idx} className="flex items-center gap-1.5">
                <ChevronRight size={12} className="text-zinc-300 dark:text-zinc-700" />
                <span className={idx === crumbs.length - 1 ? "font-semibold text-zinc-900 dark:text-white" : "text-zinc-500 dark:text-zinc-400"}>
                  {c}
                </span>
              </span>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {/* Functional Global Search */}
          <button
            type="button"
            onClick={() => { setCmdQuery(""); setCmdOpen(true); }}
            className="hidden sm:flex h-8 items-center gap-2.5 rounded-lg border border-zinc-200/90 bg-zinc-50/70 px-3 text-xs text-zinc-500 transition hover:border-zinc-300 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-900"
          >
            <Search size={13} />
            <span>Search…</span>
            <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 dark:border-zinc-700 dark:bg-zinc-800">Ctrl K</kbd>
          </button>
          <button
            type="button"
            onClick={() => { setCmdQuery(""); setCmdOpen(true); }}
            className="btn-ghost sm:hidden !h-8 !w-8 !p-0"
            aria-label="Search"
          >
            <Search size={15} />
          </button>

          {/* Backend-connected Notifications */}
          <div ref={notifRef} className="relative">
            <button
              type="button"
              onClick={toggleNotifications}
              className="btn-ghost relative !h-8 !w-8 !p-0"
              aria-label="Notifications"
            >
              <Bell size={15} />
              {unreadCount > 0 && (
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white dark:ring-[#09090B]" />
              )}
            </button>
            {notifOpen && (
              <div className="animate-scale-in absolute right-0 z-40 mt-2 w-80 rounded-xl border border-zinc-200/90 bg-white p-3 shadow-lg shadow-zinc-900/5 dark:border-zinc-800 dark:bg-[#111114]">
                <div className="mb-2 flex items-center justify-between border-b border-zinc-100 pb-2 dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Notifications</span>
                    {unreadCount > 0 ? (
                      <span className="rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                        {unreadCount} new
                      </span>
                    ) : noteItems.length > 0 ? (
                      <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                        All read
                      </span>
                    ) : null}
                  </div>
                  {unreadCount > 0 && (
                    <button type="button" onClick={markNotificationsRead} className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                      Mark all read
                    </button>
                  )}
                </div>
                <div className="max-h-64 space-y-1.5 overflow-y-auto">
                  {!noteItems.length ? (
                    <p className="py-6 text-center text-xs text-zinc-400">No notifications</p>
                  ) : (
                    noteItems.slice(0, 8).map((n: any) => (
                      <button
                        type="button"
                        key={n._id}
                        onClick={() => { if (!n.read) void markSingleRead(n._id); }}
                        className={`w-full rounded-lg p-2.5 text-left text-xs transition ${n.read ? "bg-zinc-50/70 hover:bg-zinc-100/80 dark:bg-zinc-900/50 dark:hover:bg-zinc-900" : "bg-indigo-50/60 ring-1 ring-indigo-100 hover:bg-indigo-50 dark:bg-indigo-950/30 dark:ring-indigo-900/40"}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-zinc-900 dark:text-white">{n.title}</span>
                          {!n.read && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-600" />}
                        </div>
                        <div className="mt-0.5 text-zinc-500 dark:text-zinc-400">{n.body}</div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Theme Switch */}
          <button
            type="button"
            className="btn-ghost !h-8 !w-8 !p-0"
            onClick={onToggleDark}
            aria-label="Toggle color theme"
            title={dark ? "Switch to Light Mode" : "Switch to Dark Mode"}
          >
            {dark ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          {/* Authenticated User Profile Menu */}
          <div ref={userRef} className="relative">
            <button
              type="button"
              onClick={() => { setUserOpen(o => !o); setNotifOpen(false); }}
              className="flex h-8 items-center gap-2 rounded-lg border border-zinc-200/90 bg-white px-2 text-left transition hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#111114] dark:hover:border-zinc-700 dark:hover:bg-zinc-900"
            >
              <div className="grid h-5 w-5 place-items-center rounded bg-indigo-600 text-[10px] font-semibold text-white">
                {initials}
              </div>
              <span className="hidden lg:inline max-w-32 truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">{me.name}</span>
              <ChevronDown size={12} className="hidden lg:inline text-zinc-400" />
            </button>
            {userOpen && (
              <div className="animate-scale-in absolute right-0 z-40 mt-2 w-60 rounded-xl border border-zinc-200/90 bg-white p-1.5 shadow-lg shadow-zinc-900/5 dark:border-zinc-800 dark:bg-[#111114]">
                <div className="border-b border-zinc-100 px-2.5 py-2.5 text-xs dark:border-zinc-800">
                  <div className="truncate font-semibold text-zinc-900 dark:text-white">{me.name}</div>
                  <div className="truncate text-zinc-500 dark:text-zinc-400">{me.email}</div>
                  <div className="mt-1.5 inline-flex items-center rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                    {me.role.replace("_", " ")}
                  </div>
                </div>
                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => { setUserOpen(false); nav("/profile?tab=personal"); }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <User size={14} className="text-zinc-400" /> My Profile
                  </button>
                  <button
                    type="button"
                    onClick={() => { setUserOpen(false); nav("/profile?tab=security"); }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Settings size={14} className="text-zinc-400" /> Account Settings
                  </button>
                </div>
                <div className="border-t border-zinc-100 pt-1 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => { setUserOpen(false); logout(); }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
                  >
                    <LogOut size={14} /> Logout
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Command Search Modal */}
      {cmdOpen && (
        <div className="animate-fade-in fixed inset-0 z-[70] grid place-items-start justify-center bg-zinc-950/55 pt-20 p-4 backdrop-blur-[2px]" onMouseDown={e => { if (e.target === e.currentTarget) setCmdOpen(false); }}>
          <div className="animate-scale-in w-full max-w-lg overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center gap-2.5 border-b border-zinc-200 px-3.5 py-2.5 dark:border-zinc-800">
              <Search size={15} className="text-zinc-400" />
              <input
                ref={searchInputRef}
                className="flex-1 bg-transparent text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-white"
                placeholder="Search pages, tutors, exams, interviews, classes, or users…"
                value={cmdQuery}
                onChange={e => setCmdQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "ArrowDown") { e.preventDefault(); setCmdIdx(i => cmdResults.length ? (i + 1) % cmdResults.length : 0); }
                  else if (e.key === "ArrowUp") { e.preventDefault(); setCmdIdx(i => cmdResults.length ? (i - 1 + cmdResults.length) % cmdResults.length : 0); }
                  else if (e.key === "Enter" && cmdResults.length) {
                    e.preventDefault();
                    const picked = cmdResults[cmdIdx] ?? cmdResults[0];
                    setCmdOpen(false);
                    nav(picked.to);
                  }
                }}
              />
              <button type="button" onClick={() => setCmdOpen(false)} className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"><X size={15} /></button>
            </div>
            <div className="max-h-72 overflow-y-auto p-1.5">
              {!cmdResults.length ? (
                <p className="py-6 text-center text-xs text-zinc-400">No matching results</p>
              ) : (
                cmdResults.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => { setCmdOpen(false); nav(item.to); }}
                    onMouseEnter={() => setCmdIdx(idx)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs ${idx === cmdIdx ? "bg-indigo-50 dark:bg-indigo-950/40" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-zinc-900 dark:text-zinc-100">{item.label}</div>
                      {item.sub && <div className="truncate text-[10px] text-zinc-400">{item.sub}</div>}
                    </div>
                    <span className="shrink-0 text-[11px] text-zinc-400">{item.group}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
