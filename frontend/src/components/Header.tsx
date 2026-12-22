import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Bell, ChevronRight, GraduationCap, HelpCircle, LogOut,
  Menu, Moon, Search, Settings, Sun, X,
} from "lucide-react";
import { get } from "../lib/api";
import { isStaff, isSuperAdmin, useAuth } from "../lib/auth";

function getBreadcrumbs(pathname: string, search: string): string[] {
  const sp = new URLSearchParams(search);
  const tab = sp.get("tab");
  if (pathname === "/") return ["Overview", "Dashboard"];
  if (pathname === "/manage") {
    if (tab === "create") return ["Examinations", "Create Examination & Add Users"];
    if (tab === "users") return ["Users", "Users & Tutors"];
    return ["Examinations", "Create Examination & Add Users"];
  }
  if (pathname === "/interviews") return ["Interviews & Live", "Virtual Interviews"];
  if (pathname === "/cams" || pathname === "/monitor") return ["Interviews & Live", "Live Interview & Performance"];
  if (pathname === "/results") return ["Examinations", "Results & Analytics"];
  if (pathname === "/online-classes") return ["Users & Jobs", "Online Classes"];
  if (pathname === "/assignments") return ["Users & Jobs", "Assignments"];
  if (pathname === "/videos") return ["Users & Jobs", "Classes & PDFs"];
  if (pathname === "/placements") return ["Users & Jobs", "Job Applications"];
  if (pathname === "/colleges") return ["Overview", "Tutors"];
  if (pathname === "/logs") return ["System", "Worker & Tutor Logs"];
  if (pathname === "/profile") return ["System", "Settings"];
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
  const nav = useNavigate();
  const loc = useLocation();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdIdx, setCmdIdx] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);

  const notifRef = useRef<HTMLDivElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);
  const userRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const notes = useQuery({
    queryKey: ["header-notes", staff],
    queryFn: () => get(staff ? "/admin/notifications" : "/admin/dashboard"),
    enabled: !!me,
  });
  const exams = useQuery({ queryKey: ["cmd-exams"], queryFn: () => get("/examinations", { pageSize: 100 }), enabled: !!me && staff && cmdOpen });
  const interviews = useQuery({ queryKey: ["cmd-ivs"], queryFn: () => get("/interviews"), enabled: !!me && cmdOpen });
  const classes = useQuery({ queryKey: ["cmd-classes"], queryFn: () => get("/videos"), enabled: !!me && cmdOpen });
  const assignments = useQuery({ queryKey: ["cmd-assignments"], queryFn: () => get("/academics/assignments"), enabled: !!me && cmdOpen });
  const onlineClasses = useQuery({ queryKey: ["cmd-online-classes"], queryFn: () => get("/online-classes"), enabled: !!me && cmdOpen });
  const users = useQuery({ queryKey: ["cmd-users"], queryFn: () => get("/admin/users", { pageSize: 100 }), enabled: !!me && staff && cmdOpen });
  const colleges = useQuery({ queryKey: ["cmd-colleges"], queryFn: () => get("/colleges"), enabled: !!me && sa && cmdOpen });

  const noteItems = staff ? (Array.isArray(notes.data) ? notes.data : []) : (notes.data?.notifications ?? []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen(o => !o);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
        setNotifOpen(false);
        setHelpOpen(false);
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
      if (helpRef.current && !helpRef.current.contains(e.target as Node)) setHelpOpen(false);
      if (userRef.current && !userRef.current.contains(e.target as Node)) setUserOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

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
          { label: "Worker & Tutor Logs", group: "System", to: "/logs" },
          { label: "Settings", group: "System", to: "/profile" },
        ]
      : [
          { label: "Dashboard", group: "Overview", to: "/" },
          { label: "Virtual Interviews", group: "Users & Jobs", to: "/interviews" },
          { label: "Online Classes", group: "Users & Jobs", to: "/online-classes" },
          { label: "Assignments", group: "Users & Jobs", to: "/assignments" },
          { label: "Classes & PDFs", group: "Users & Jobs", to: "/videos" },
          { label: "Job Applications", group: "Users & Jobs", to: "/placements" },
          { label: "My Results", group: "Assessments", to: "/results" },
          { label: "Settings", group: "System", to: "/profile" },
        ];
    const exItems = (exams.data ?? []).map((e: any) => ({ label: e.title, sub: `${e.totalMarks ?? 0} marks`, group: "Examination", to: "/manage?tab=create&view=list" }));
    const ivItems = (interviews.data ?? []).map((i: any) => ({ label: `${i.title}${i.candidate?.name ? ` (${i.candidate.name})` : ""}`, sub: i.status, group: "Interview", to: "/interviews" }));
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
  const initials = (me.name || "U").split(" ").map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();

  return (
    <>
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-zinc-200/80 bg-white/85 px-4 backdrop-blur-md md:px-6 dark:border-zinc-800 dark:bg-[#09090B]/85">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobile}
            className="md:hidden rounded-lg border border-zinc-200 p-1.5 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300"
            aria-label="Open menu"
          >
            <Menu size={16} />
          </button>
          <div className="flex items-center gap-2 md:hidden">
            <GraduationCap size={16} className="text-indigo-600" />
          </div>
          <nav aria-label="Breadcrumb" className="hidden sm:flex items-center gap-1.5 text-xs">
            <span className="font-medium text-zinc-400">{me.college?.code ?? "Platform"}</span>
            {crumbs.map((c, idx) => (
              <span key={idx} className="flex items-center gap-1.5">
                <ChevronRight size={12} className="text-zinc-400" />
                <span className={idx === crumbs.length - 1 ? "font-semibold text-zinc-900 dark:text-white" : "text-zinc-500"}>{c}</span>
              </span>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {/* Global Search Trigger */}
          <button
            type="button"
            onClick={() => { setCmdQuery(""); setCmdOpen(true); }}
            className="hidden sm:flex items-center gap-2.5 rounded-lg border border-zinc-200/90 bg-zinc-50/70 px-3 py-1.5 text-xs text-zinc-500 transition hover:border-zinc-300 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-zinc-700"
          >
            <Search size={13} />
            <span>Quick search…</span>
            <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 dark:border-zinc-700 dark:bg-zinc-800">Ctrl K</kbd>
          </button>
          <button
            type="button"
            onClick={() => { setCmdQuery(""); setCmdOpen(true); }}
            className="sm:hidden btn-ghost !p-2"
            aria-label="Search"
          >
            <Search size={15} />
          </button>

          {/* Notifications */}
          <div ref={notifRef} className="relative">
            <button type="button" onClick={() => setNotifOpen(o => !o)} className="btn-ghost relative !p-2" aria-label="Notifications">
              <Bell size={15} />
              {noteItems.length > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-indigo-600" />}
            </button>
            {notifOpen && (
              <div className="animate-scale-in absolute right-0 z-40 mt-2 w-80 rounded-xl border border-zinc-200 bg-white p-3 shadow-xl dark:border-zinc-800 dark:bg-[#111114]">
                <div className="mb-2 flex items-center justify-between border-b border-zinc-100 pb-2 dark:border-zinc-800">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Notifications</span>
                  <span className="text-[11px] text-zinc-400 tabular-nums">{noteItems.length}</span>
                </div>
                <div className="max-h-64 space-y-1.5 overflow-y-auto">
                  {!noteItems.length ? (
                    <p className="py-5 text-center text-xs text-zinc-400">No unread notifications</p>
                  ) : (
                    noteItems.slice(0, 8).map((n: any) => (
                      <div key={n._id} className="rounded-lg bg-zinc-50 p-2.5 text-xs dark:bg-zinc-900">
                        <div className="font-medium text-zinc-900 dark:text-white">{n.title}</div>
                        <div className="mt-0.5 text-zinc-500">{n.body}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Help / Support */}
          <div ref={helpRef} className="relative">
            <button type="button" onClick={() => setHelpOpen(o => !o)} className="btn-ghost !p-2" aria-label="Help & Support" title="Help & Support">
              <HelpCircle size={15} />
            </button>
            {helpOpen && (
              <div className="animate-scale-in absolute right-0 z-40 mt-2 w-72 rounded-xl border border-zinc-200 bg-white p-3.5 text-xs shadow-xl space-y-2.5 dark:border-zinc-800 dark:bg-[#111114]">
                <div className="font-semibold text-zinc-900 dark:text-white">Platform Support &amp; Shortcuts</div>
                <div className="space-y-1.5 text-zinc-500">
                  <div className="flex justify-between"><span>Quick Command Search</span><kbd className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-zinc-800">Ctrl + K</kbd></div>
                  <div className="flex justify-between"><span>Close Active Modal</span><kbd className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-zinc-800">Esc</kbd></div>
                </div>
                <div className="border-t border-zinc-100 pt-2 text-[11px] text-zinc-500 dark:border-zinc-800">
                  AI Proctoring uses live webcam &amp; microphone analysis only. No screen recording is performed.
                </div>
              </div>
            )}
          </div>

          {/* Theme Toggle */}
          <button type="button" className="btn-ghost !p-2" onClick={onToggleDark} aria-label="Toggle color theme" title={dark ? "Light Mode" : "Dark Mode"}>
            {dark ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          {/* Profile Menu */}
          <div ref={userRef} className="relative">
            <button
              type="button"
              onClick={() => setUserOpen(o => !o)}
              className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-left transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#111114] dark:hover:bg-zinc-900"
            >
              <div className="grid h-6 w-6 place-items-center rounded-md bg-indigo-600 text-[10px] font-semibold text-white">
                {initials}
              </div>
              <span className="hidden lg:inline text-xs font-medium text-zinc-800 dark:text-zinc-200">{me.name}</span>
            </button>
            {userOpen && (
              <div className="animate-scale-in absolute right-0 z-40 mt-2 w-52 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-xl dark:border-zinc-800 dark:bg-[#111114]">
                <div className="border-b border-zinc-100 px-2.5 py-2 text-xs dark:border-zinc-800">
                  <div className="font-semibold text-zinc-900 dark:text-white">{me.name}</div>
                  <div className="truncate text-zinc-500">{me.email}</div>
                  <div className="mt-1 inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                    {me.role.replace("_", " ")}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => { setUserOpen(false); nav("/profile"); }}
                  className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Settings size={14} /> Settings &amp; Profile
                </button>
                <button
                  type="button"
                  onClick={() => { setUserOpen(false); logout(); }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
                >
                  <LogOut size={14} /> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Raycast/Linear-style Command Search Modal */}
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
              <button type="button" onClick={() => setCmdOpen(false)} className="text-zinc-400 hover:text-zinc-700"><X size={15} /></button>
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
