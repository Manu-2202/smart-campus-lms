import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BarChart3, Calendar, ClipboardList, Clock, Play } from "lucide-react";
import { get, send } from "../lib/api";
import { EmptyState, ErrorBox, LoadingSkeleton, Page, StatusBadge, fmt, useToast } from "../components/ui";

export default function StudentExams() {
  const nav = useNavigate();
  const toast = useToast();
  const [filter, setFilter] = useState<"all" | "live" | "upcoming" | "closed">("all");
  const [now, setNow] = useState(Date.now());
  const [startingId, setStartingId] = useState<string | null>(null);

  const { data: exams = [], isLoading, error } = useQuery({
    queryKey: ["student-exams-all"],
    queryFn: () => get("/examinations/available", { includeEnded: "true" }),
    refetchInterval: 10_000,
    refetchOnMount: "always",
  });

  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);

  const serverOffset = useMemo(() => {
    const sNow = (exams as any[])?.[0]?.serverNow;
    return typeof sNow === "number" ? sNow - Date.now() : 0;
  }, [exams]);

  const enriched = useMemo(() => {
    const ts = now + serverOffset;
    return (exams as any[]).map(e => {
      const sTs = new Date(e.startTime).getTime();
      const eTs = new Date(e.endTime).getTime();
      const live = sTs <= ts && ts < eTs;
      const ended = ts >= eTs;
      const upcoming = ts < sTs;
      const secLeft = upcoming ? Math.max(0, Math.ceil((sTs - ts) / 1000)) : 0;
      const mm = String(Math.floor(secLeft / 60)).padStart(2, "0");
      const ss = String(secLeft % 60).padStart(2, "0");
      return { ...e, live, ended, upcoming, countdown: `${mm}:${ss}` };
    });
  }, [exams, now, serverOffset]);

  const counts = useMemo(() => ({
    all: enriched.length,
    live: enriched.filter(e => e.live).length,
    upcoming: enriched.filter(e => e.upcoming).length,
    closed: enriched.filter(e => e.ended).length,
  }), [enriched]);

  const rows = useMemo(() => {
    if (filter === "live") return enriched.filter(e => e.live);
    if (filter === "upcoming") return enriched.filter(e => e.upcoming);
    if (filter === "closed") return enriched.filter(e => e.ended);
    return enriched;
  }, [enriched, filter]);

  const startExam = async (e: any) => {
    setStartingId(e._id);
    try {
      const r = await send(`/examinations/${e._id}/start`, { consent: true });
      nav(`/exam/${r.attemptId}`);
    } catch (x: any) {
      toast.error("Cannot start examination", x?.message || "Exam cannot be started right now");
    } finally {
      setStartingId(null);
    }
  };

  if (error) return <Page title="Examinations"><ErrorBox e={error} /></Page>;

  return (
    <Page
      title="Examinations"
      subtitle="View assigned tests, live schedules, and start active examinations"
      actions={
        <Link to="/results" className="btn-ghost text-xs">
          <BarChart3 size={14} /> View My Results
        </Link>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Total Assigned", value: counts.all },
            { label: "Live Now", value: counts.live },
            { label: "Upcoming", value: counts.upcoming },
            { label: "Completed / Closed", value: counts.closed },
          ].map(m => (
            <div key={m.label} className="rounded-xl border border-zinc-200/80 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#111114]">
              <div className="text-[11px] font-medium text-zinc-500">{m.label}</div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-white">{m.value}</div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800">
          {([
            { id: "all", label: "All Exams", count: counts.all },
            { id: "live", label: "Live", count: counts.live },
            { id: "upcoming", label: "Upcoming", count: counts.upcoming },
            { id: "closed", label: "Closed", count: counts.closed },
          ] as const).map(tab => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-zinc-100/80 text-zinc-600 hover:bg-zinc-200/70 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                }`}
              >
                <span>{tab.label}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                  active ? "bg-white/20 text-white" : "bg-white text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                }`}>
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {isLoading ? (
          <LoadingSkeleton h="h-44" />
        ) : !rows.length ? (
          <EmptyState text="No examinations assigned in this view" icon={ClipboardList} />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {rows.map((e: any) => {
              const exhausted = (e.attemptsUsed ?? 0) >= (e.maxAttempts ?? 1) && !e.activeAttemptId;
              const disabled = startingId === e._id || e.terminated || !e.live || exhausted;
              return (
                <div key={e._id} className="card flex flex-col justify-between space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-semibold text-base text-zinc-900 dark:text-white">{e.title}</h3>
                      <StatusBadge
                        label={e.terminated ? "Terminated" : e.ended ? "Closed" : e.live ? "Live" : `Starts in ${e.countdown}`}
                        tone={e.terminated ? "danger" : e.ended ? "neutral" : e.live ? "success" : "info"}
                      />
                    </div>
                    {e.description && <p className="text-xs text-zinc-500 line-clamp-2">{e.description}</p>}
                    <div className="rounded-lg bg-zinc-50 px-3 py-2 text-xs space-y-1 dark:bg-zinc-900/60">
                      <div className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
                        <Calendar size={12} className="text-zinc-400" />
                        <span>{fmt(e.startTime)} → {fmt(e.endTime)}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
                        <Clock size={12} className="text-zinc-400" />
                        <span>Duration: <b>{e.durationMin} min</b> · Marks: <b>{e.totalMarks ?? 0}</b> · Attempts: <b>{e.attemptsUsed ?? 0}/{e.maxAttempts ?? 1}</b></span>
                      </div>
                    </div>
                    {e.terminated && (
                      <div className="text-xs font-medium text-red-600">{e.terminationReason || "Session terminated"}</div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 border-t border-zinc-100 pt-2.5 dark:border-zinc-800">
                    {e.ended ? (
                      <Link to="/results" className="btn-ghost w-full justify-center text-xs">
                        <BarChart3 size={13} /> Check Result
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className="btn w-full text-xs"
                        disabled={disabled}
                        onClick={() => startExam(e)}
                      >
                        <Play size={13} />
                        {startingId === e._id
                          ? "Opening…"
                          : e.terminated
                            ? "Blocked"
                            : e.activeAttemptId
                              ? "Resume Exam"
                              : exhausted
                                ? "Submitted"
                                : e.live
                                  ? "Start Exam"
                                  : `Starts in ${e.countdown}`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Page>
  );
}
