import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { get } from "../lib/api";

export function StudentAssigner({ selected, onChange, collegeId, collegeIds, maxHeight = "max-h-44" }: { selected: string[]; onChange: (ids: string[]) => void; collegeId?: string; collegeIds?: string[]; maxHeight?: string }) {
  const [search, setSearch] = useState("");
  const { data: students = [], isLoading } = useQuery({
    queryKey: ["students-list", collegeId ?? "all"],
    queryFn: () => get("/admin/users", { role: "student", ...(collegeId ? { collegeId } : {}), pageSize: 500 }),
    refetchOnMount: "always",
  });

  const qTrim = search.trim();
  const { data: remoteSearch = [] } = useQuery({
    queryKey: ["students-search", collegeId ?? "all", qTrim],
    queryFn: () => get("/admin/users", { role: "student", ...(collegeId ? { collegeId } : {}), search: qTrim, pageSize: 100 }),
    enabled: qTrim.length >= 2 && students.length >= 500,
  });

  const allStudents = useMemo(() => {
    if (!remoteSearch.length) return students;
    const map = new Map<string, any>();
    for (const s of students) map.set(s._id, s);
    for (const s of remoteSearch) map.set(s._id, s);
    return [...map.values()];
  }, [students, remoteSearch]);

  const filtered = useMemo(() => {
    const colSet = collegeIds?.length ? new Set(collegeIds.map(String)) : null;
    const base = colSet
      ? allStudents.filter((u: any) => colSet.has(String(u.collegeId?._id ?? u.collegeId ?? "")))
      : allStudents;
    const q = qTrim.toLowerCase();
    if (!q) return base;
    const terms = q.split(/\s+/).filter(Boolean);
    return base.filter((u: any) => {
      const haystack = [
        u.name,
        u.email,
        u.rollNo,
        u.collegeId?.name,
        u.collegeId?.code,
        u.college?.name,
        u.college?.code,
        u.departmentId?.name,
        u.department?.name,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return terms.every(t => haystack.includes(t));
    });
  }, [allStudents, qTrim, collegeIds]);

  const selSet = useMemo(() => new Set(selected), [selected]);
  const toggle = (id: string) => onChange(selSet.has(id) ? selected.filter(x => x !== id) : [...selected, id]);
  const selectVisible = () => onChange([...new Set([...selected, ...filtered.map((u: any) => u._id)])]);
  const clearAll = () => onChange([]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input flex-1 min-w-44"
          placeholder="Search user, email, roll no, tutor or college name…"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <button type="button" className="btn-ghost text-xs" onClick={selectVisible} disabled={!filtered.length}>
          {search.trim() ? `Add all matching (${filtered.length})` : `Select visible (${filtered.length})`}
        </button>
        <button type="button" className="btn-ghost text-xs" onClick={clearAll}>Clear ({selected.length})</button>
      </div>
      <div className={`${maxHeight} space-y-1 overflow-auto rounded-xl border p-2 text-sm dark:border-slate-800`}>
        {isLoading ? (
          <div className="text-xs text-slate-500 p-1">Loading users…</div>
        ) : !filtered.length ? (
          <div className="text-xs text-slate-500 p-1">No matching users or tutors</div>
        ) : (
          filtered.map((u: any) => {
            const tutorLabel = u.collegeId?.name || u.college?.name || u.collegeId?.code || "";
            const deptLabel = u.departmentId?.name || u.department?.name || "";
            return (
              <label key={u._id} className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer">
                <span className="flex items-center gap-2 min-w-0">
                  <input type="checkbox" checked={selSet.has(u._id)} onChange={() => toggle(u._id)} />
                  <span className="truncate font-medium">{u.name}</span>
                  <span className="truncate text-xs text-slate-500">{u.rollNo || u.email}</span>
                </span>
                <span className="flex items-center gap-1.5 shrink-0 text-[11px] text-slate-400">
                  {tutorLabel && (
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                      {tutorLabel}
                    </span>
                  )}
                  {deptLabel && <span>{deptLabel}{u.year ? ` Y${u.year}` : ""}</span>}
                </span>
              </label>
            );
          })
        )}
      </div>
    </div>
  );
}
