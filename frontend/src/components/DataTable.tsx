import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpDown, ChevronLeft, ChevronRight, MoreHorizontal, Search } from "lucide-react";

export type BadgeTone = "neutral" | "indigo" | "success" | "warning" | "danger" | "info";

const BADGE_STYLES: Record<BadgeTone, string> = {
  neutral: "bg-zinc-100 text-zinc-700 ring-1 ring-zinc-300/60 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700",
  indigo: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-600/20 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-500/30",
  success: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-500/30",
  warning: "bg-amber-50 text-amber-800 ring-1 ring-amber-600/20 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-500/30",
  danger: "bg-red-50 text-red-700 ring-1 ring-red-600/20 dark:bg-red-950/60 dark:text-red-300 dark:ring-red-500/30",
  info: "bg-sky-50 text-sky-700 ring-1 ring-sky-600/20 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-500/30",
};

export function StatusBadge({ label, tone = "neutral" }: { label: string; tone?: BadgeTone }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${BADGE_STYLES[tone]}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

export interface MenuAction {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export function DropdownMenu({ actions }: { actions: MenuAction[] }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number; openUp: boolean }>({ top: 0, right: 0, openUp: false });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const updatePos = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const estHeight = Math.min(280, actions.length * 34 + 14);
    const spaceBelow = window.innerHeight - r.bottom;
    const openUp = spaceBelow < estHeight + 12 && r.top > estHeight + 12;
    setPos({
      top: openUp ? Math.max(8, r.top - estHeight - 6) : Math.min(window.innerHeight - estHeight - 8, r.bottom + 6),
      right: Math.max(8, window.innerWidth - r.right),
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onScrollOrResize = () => setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, actions.length]);

  if (!actions.length) return null;
  return (
    <div className="relative inline-block text-left">
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          if (!open) updatePos();
          setOpen(o => !o);
        }}
        className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
        aria-label="Row actions"
      >
        <MoreHorizontal size={16} />
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          style={{ top: pos.top, right: pos.right }}
          className={`animate-scale-in fixed z-[140] w-48 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-2xl dark:border-zinc-800 dark:bg-[#111114] ${pos.openUp ? "origin-bottom-right" : "origin-top-right"}`}
        >
          {actions.map((a, idx) => (
            <button
              key={idx}
              type="button"
              disabled={a.disabled}
              onClick={() => { setOpen(false); a.onClick(); }}
              className={`flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition disabled:opacity-40 ${
                a.danger
                  ? "text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
                  : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}

export interface Column<T> {
  key: string;
  label: string;
  sortValue?: (row: T) => string | number;
  render: (row: T) => ReactNode;
  className?: string;
}

interface DataTableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  searchPlaceholder?: string;
  searchValue?: (row: T) => string;
  filters?: ReactNode;
  emptyText?: string;
  loading?: boolean;
  pageSize?: number;
  selectable?: boolean;
  selectionActions?: (selectedIds: string[], clear: () => void) => ReactNode;
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  searchPlaceholder = "Search…",
  searchValue,
  filters,
  emptyText = "No records found",
  loading = false,
  pageSize = 10,
  selectable = true,
  selectionActions,
}: DataTableProps<T>) {
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState("");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = !q || !searchValue ? rows : rows.filter(r => searchValue(r).toLowerCase().includes(q));
    const col = columns.find(c => c.key === sortKey);
    if (col?.sortValue) {
      list = [...list].sort((a, b) => {
        const av = col.sortValue!(a);
        const bv = col.sortValue!(b);
        if (av < bv) return sortDir === "asc" ? -1 : 1;
        if (av > bv) return sortDir === "asc" ? 1 : -1;
        return 0;
      });
    }
    return list;
  }, [rows, query, searchValue, columns, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const pageIds = paged.map(rowKey);
  const allPageSelected = pageIds.length > 0 && pageIds.every(id => selected.includes(id));

  const toggleSort = (key: string) => {
    if (sortKey === key) setSortDir(d => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("asc"); }
  };

  useEffect(() => { setPage(1); }, [query, rows.length]);
  const rowIdsSig = rows.map(rowKey).join("|");
  useEffect(() => {
    setSelected(prev => {
      if (!prev.length) return prev;
      const valid = new Set(rows.map(rowKey));
      const next = prev.filter(id => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [rowIdsSig]); // eslint-disable-line

  return (
    <div className="card !p-0 overflow-hidden">
      {(searchValue || filters || selected.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 px-4 py-3 dark:border-zinc-800">
          {selected.length > 0 ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-indigo-600">{selected.length} row(s) selected</span>
              <div className="flex items-center gap-2">
                {selectionActions?.(selected, () => setSelected([]))}
                <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setSelected([])}>Clear selection</button>
              </div>
            </div>
          ) : (
            <>
              {searchValue && (
                <div className="relative w-full sm:w-64">
                  <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input className="input !pl-8 !py-1.5 text-xs" placeholder={searchPlaceholder} value={query} onChange={e => setQuery(e.target.value)} />
                </div>
              )}
              {filters && <div className="flex flex-wrap items-center gap-2">{filters}</div>}
            </>
          )}
        </div>
      )}

      {loading ? (
        <div className="space-y-2 p-4">
          <div className="skeleton h-9 w-full" />
          <div className="skeleton h-9 w-full" />
          <div className="skeleton h-9 w-full" />
        </div>
      ) : !paged.length ? (
        <div className="p-10 text-center text-xs text-zinc-500">{emptyText}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="border-b border-zinc-200/80 bg-zinc-50/70 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
              <tr>
                {selectable && (
                  <th className="w-10 px-4 py-2.5">
                    <input
                      type="checkbox"
                      className="rounded accent-indigo-600"
                      checked={allPageSelected}
                      onChange={e => {
                        if (e.target.checked) setSelected(prev => [...new Set([...prev, ...pageIds])]);
                        else setSelected(prev => prev.filter(id => !pageIds.includes(id)));
                      }}
                      aria-label="Select all rows on page"
                    />
                  </th>
                )}
                {columns.map(col => (
                  <th key={col.key} className={`px-4 py-2.5 ${col.className ?? ""}`}>
                    {col.sortValue ? (
                      <button type="button" className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-white" onClick={() => toggleSort(col.key)}>
                        {col.label}
                        <ArrowUpDown size={11} className={sortKey === col.key ? "text-indigo-600" : "opacity-40"} />
                      </button>
                    ) : col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
              {paged.map(row => {
                const id = rowKey(row);
                const isSel = selected.includes(id);
                return (
                  <tr key={id} className={`transition-colors ${isSel ? "bg-indigo-50/40 dark:bg-indigo-950/20" : "hover:bg-zinc-50/80 dark:hover:bg-zinc-900/50"}`}>
                    {selectable && (
                      <td className="px-4 py-2.5 align-middle">
                        <input
                          type="checkbox"
                          className="rounded accent-indigo-600"
                          checked={isSel}
                          onChange={e => setSelected(prev => e.target.checked ? [...prev, id] : prev.filter(x => x !== id))}
                          aria-label="Select row"
                        />
                      </td>
                    )}
                    {columns.map(col => (
                      <td key={col.key} className={`px-4 py-2.5 align-middle tabular-nums ${col.className ?? ""}`}>
                        {col.render(row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {filtered.length > pageSize && (
        <div className="flex items-center justify-between border-t border-zinc-200/80 px-4 py-2.5 text-xs text-zinc-500 dark:border-zinc-800">
          <span className="tabular-nums">
            {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filtered.length)} of {filtered.length}
          </span>
          <div className="flex items-center gap-1.5">
            <button type="button" className="btn-ghost !px-2 !py-1" disabled={safePage <= 1} onClick={() => setPage(p => p - 1)}>
              <ChevronLeft size={14} />
            </button>
            <span className="px-2 font-medium tabular-nums">Page {safePage} / {totalPages}</span>
            <button type="button" className="btn-ghost !px-2 !py-1" disabled={safePage >= totalPages} onClick={() => setPage(p => p + 1)}>
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
