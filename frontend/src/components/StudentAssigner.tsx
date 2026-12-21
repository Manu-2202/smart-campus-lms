import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { get } from "../lib/api";

export function StudentAssigner({ selected, onChange, collegeId, maxHeight = "max-h-44" }: { selected: string[]; onChange: (ids: string[]) => void; collegeId?: string; maxHeight?: string }) {
  const [search, setSearch] = useState("");
  const { data: students = [], isLoading } = useQuery({
    queryKey: ["students-list", collegeId ?? "all"],
    queryFn: () => get("/admin/users", { role: "student", ...(collegeId ? { collegeId } : {}), pageSize: 200 }),
  });
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return students;
    return students.filter((u: any) => [u.name, u.email, u.rollNo].some((v: string) => v?.toLowerCase().includes(q)));
  }, [students, search]);
  const selSet = useMemo(() => new Set(selected), [selected]);
  const toggle = (id: string) => onChange(selSet.has(id) ? selected.filter(x => x !== id) : [...selected, id]);
  const selectVisible = () => onChange([...new Set([...selected, ...filtered.map((u: any) => u._id)])]);
  const clearAll = () => onChange([]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input className="input flex-1 min-w-40" placeholder="Search users by name, email, or roll no…" value={search} onChange={e => setSearch(e.target.value)} />
        <button type="button" className="btn-ghost text-xs" onClick={selectVisible}>Select visible</button>
        <button type="button" className="btn-ghost text-xs" onClick={clearAll}>Clear ({selected.length})</button>
      </div>
      <div className={`${maxHeight} space-y-1 overflow-auto rounded-xl border p-2 text-sm dark:border-slate-800`}>
        {isLoading ? <div className="text-xs text-slate-500 p-1">Loading users…</div> : !filtered.length ? <div className="text-xs text-slate-500 p-1">No matching users</div> : filtered.map((u: any) => (
          <label key={u._id} className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer">
            <span className="flex items-center gap-2">
              <input type="checkbox" checked={selSet.has(u._id)} onChange={() => toggle(u._id)} />
              <span>{u.name}</span>
              <span className="text-xs text-slate-500">{u.rollNo || u.email}</span>
            </span>
            <span className="text-xs text-slate-400">{u.department?.name ?? ""}{u.year ? ` Y${u.year}` : ""}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
