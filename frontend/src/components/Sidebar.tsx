import { Link, useLocation } from "react-router-dom";
import {
  BarChart3, Bell, BookOpen, Briefcase, Building2,
  CalendarClock, CheckCircle2, ClipboardCheck, ClipboardList, GraduationCap,
  Layers, LayoutDashboard, MonitorPlay, PanelLeftClose, PanelLeftOpen, PlayCircle,
  PlusCircle, Radio, Settings, Video, X, XCircle,
} from "lucide-react";
import { isDeptLeader, isStaff, isSuperAdmin, useAuth } from "../lib/auth";

interface NavItem {
  to: string;
  label: string;
  icon: any;
  badge?: number;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

export function Sidebar({
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  liveCount = 0,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  liveCount?: number;
  alertCount?: number;
}) {
  const { me } = useAuth();
  const loc = useLocation();
  const staff = isStaff(me?.role);
  const sa = isSuperAdmin(me?.role);
  const leader = isDeptLeader(me?.role);

  const groups: NavGroup[] = staff
    ? [
        {
          section: "OVERVIEW",
          items: [
            ...(sa ? [{ to: "/colleges", label: "Tutors", icon: Building2 }] : []),
            { to: "/", label: "Dashboard", icon: LayoutDashboard },
          ],
        },
        {
          section: "EXAMINATIONS",
          items: [
            { to: "/manage?tab=create", label: "Create Examination & Add Users", icon: PlusCircle },
            { to: "/results?view=scores", label: "Results", icon: BarChart3 },
          ],
        },
        {
          section: "INTERVIEWS & LIVE",
          items: [
            { to: "/interviews", label: "Virtual Interviews", icon: Video },
            { to: "/cams", label: "Live Interview & Performance", icon: Radio, badge: liveCount || undefined },
          ],
        },
        {
          section: "ONLINE CLASSES",
          items: [
            { to: "/online-classes?tab=all", label: "All Classes", icon: Layers },
            { to: "/online-classes?tab=create", label: "Create New Class", icon: PlusCircle },
            { to: "/online-classes?tab=upcoming", label: "Upcoming Classes", icon: CalendarClock },
            { to: "/online-classes?tab=live", label: "Live Classes", icon: PlayCircle },
            { to: "/online-classes?tab=completed", label: "Completed Classes", icon: CheckCircle2 },
            { to: "/online-classes?tab=cancelled", label: "Cancelled Classes", icon: XCircle },
          ],
        },
        {
          section: "USERS & JOBS",
          items: [
            { to: "/assignments", label: "Assignments", icon: ClipboardCheck },
            { to: "/videos", label: "Classes & PDFs", icon: BookOpen },
            { to: "/placements", label: "Job Applications", icon: Briefcase },
          ],
        },
        {
          section: "SYSTEM",
          items: [
            ...(leader ? [{ to: "/logs", label: "Employee & Tutor Logs", icon: ClipboardList }] : []),
            { to: "/?panel=notifications", label: "Notifications", icon: Bell },
            { to: "/profile", label: "Settings", icon: Settings },
          ],
        },
      ]
    : [
        {
          section: "OVERVIEW",
          items: [
            { to: "/", label: "Dashboard", icon: LayoutDashboard },
            { to: "/results", label: "My Results", icon: BarChart3 },
          ],
        },
        {
          section: "ONLINE CLASSES",
          items: [
            { to: "/online-classes?tab=all", label: "Enrolled Classes", icon: MonitorPlay },
            { to: "/online-classes?tab=upcoming", label: "Upcoming Classes", icon: CalendarClock },
            { to: "/online-classes?tab=completed", label: "Completed Classes", icon: CheckCircle2 },
          ],
        },
        {
          section: "USERS & JOBS",
          items: [
            { to: "/interviews", label: "Virtual Interviews", icon: Video },
            { to: "/assignments", label: "Assignments", icon: ClipboardCheck },
            { to: "/videos", label: "Classes & PDFs", icon: BookOpen },
            { to: "/placements", label: "Job Applications", icon: Briefcase },
          ],
        },
        {
          section: "SYSTEM",
          items: [{ to: "/profile", label: "Settings", icon: Settings }],
        },
      ];

  const isActive = (to: string) => {
    if (to === "/online-classes?tab=all" && loc.pathname === "/online-classes" && !loc.search) return true;
    const [p, q] = to.split("?");
    if (q) return loc.pathname === p && loc.search === `?${q}`;
    if (p === "/") return loc.pathname === "/" && !loc.search;
    return loc.pathname === p && !loc.search;
  };

  const content = (
    <div className="flex h-full flex-col border-r border-zinc-200/80 bg-[#F4F4F5]/70 text-zinc-700 dark:border-zinc-800 dark:bg-[#0D0D10] dark:text-zinc-300">
      <div className={`flex h-14 items-center border-b border-zinc-200/80 px-3.5 dark:border-zinc-800 ${collapsed ? "justify-center" : "justify-between"}`}>
        <Link to="/" className="flex items-center gap-2.5 overflow-hidden" onClick={onCloseMobile}>
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-indigo-600 text-white shadow-sm">
            <GraduationCap size={15} />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold tracking-tight text-zinc-900 dark:text-white">Smart Campus</div>
              <div className="truncate text-[10px] font-medium text-zinc-500">Enterprise LMS</div>
            </div>
          )}
        </Link>
        {!collapsed && (
          <button
            type="button"
            onClick={onToggleCollapse}
            className="hidden md:grid h-7 w-7 place-items-center rounded-md text-zinc-400 transition hover:bg-zinc-200/60 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
          >
            <PanelLeftClose size={15} />
          </button>
        )}
        <button
          type="button"
          onClick={onCloseMobile}
          className="md:hidden rounded-md p-1 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-900"
          aria-label="Close menu"
        >
          <X size={16} />
        </button>
      </div>

      {collapsed && (
        <div className="hidden md:flex justify-center border-b border-zinc-200/60 py-2 dark:border-zinc-800/80">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="grid h-7 w-7 place-items-center rounded-md text-zinc-400 transition hover:bg-zinc-200/60 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
            title="Expand sidebar"
            aria-label="Expand sidebar"
          >
            <PanelLeftOpen size={15} />
          </button>
        </div>
      )}

      <nav className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {groups.map(g => (
          <div key={g.section} className="space-y-0.5">
            {!collapsed && (
              <div className="px-2.5 pb-1 text-[10px] font-semibold tracking-wider text-zinc-400 dark:text-zinc-500">
                {g.section}
              </div>
            )}
            {g.items.map(item => {
              const active = isActive(item.to);
              return (
                <Link
                  key={item.to + item.label}
                  to={item.to}
                  title={collapsed ? item.label : undefined}
                  onClick={onCloseMobile}
                  className={`group relative flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                    collapsed ? "justify-center" : ""
                  } ${
                    active
                      ? "bg-white text-zinc-950 shadow-sm ring-1 ring-zinc-200/80 dark:bg-zinc-800/90 dark:text-white dark:ring-zinc-700/80"
                      : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800/50 dark:hover:text-zinc-100"
                  }`}
                >
                  <item.icon size={15} className={`shrink-0 ${active ? "text-indigo-600 dark:text-indigo-400" : "text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200"}`} />
                  {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
                  {!collapsed && item.badge ? (
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                      {item.badge}
                    </span>
                  ) : null}
                  {collapsed && (
                    <span className="pointer-events-none absolute left-full z-50 ml-2 hidden whitespace-nowrap rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-900 shadow-lg group-hover:block dark:border-zinc-700 dark:bg-zinc-900 dark:text-white">
                      {item.label}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
    </div>
  );

  return (
    <>
      <aside className={`hidden md:block shrink-0 transition-all duration-200 ${collapsed ? "w-16" : "w-60"}`}>
        <div className="sticky top-0 h-screen">{content}</div>
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div className="fixed inset-0 bg-zinc-950/60 backdrop-blur-[2px]" onClick={onCloseMobile} />
          <div className="relative z-10 h-full w-60">{content}</div>
        </div>
      )}
    </>
  );
}
