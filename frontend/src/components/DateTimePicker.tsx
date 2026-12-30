import { forwardRef, InputHTMLAttributes, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Calendar, ChevronLeft, ChevronRight, Clock, X } from "lucide-react";

type PickerKind = "date" | "time" | "datetime-local";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const HOURS_12 = ["12", "01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11"];
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function to12h(hh24: string): { hh12: string; period: "AM" | "PM" } {
  const n = Number(hh24);
  if (Number.isNaN(n)) return { hh12: "09", period: "AM" };
  const period: "AM" | "PM" = n >= 12 ? "PM" : "AM";
  const h12 = n % 12 === 0 ? 12 : n % 12;
  return { hh12: pad2(h12), period };
}

function to24h(hh12: string, period: "AM" | "PM"): string {
  const n = Number(hh12);
  if (Number.isNaN(n)) return "09";
  if (period === "AM") return pad2(n === 12 ? 0 : n);
  return pad2(n === 12 ? 12 : n + 12);
}

function todayIsoDate() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function nowTimeStr() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function parseValue(kind: PickerKind, raw: string) {
  const s = String(raw || "").trim();
  if (kind === "time") {
    const m = s.match(/^(\d{2}):(\d{2})/);
    return { date: "", hour: m ? m[1] : "", minute: m ? m[2] : "" };
  }
  if (kind === "date") {
    const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return { date: m ? m[1] : "", hour: "", minute: "" };
  }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/);
  return {
    date: m ? m[1] : "",
    hour: m && m[2] ? m[2] : "",
    minute: m && m[3] ? m[3] : "",
  };
}

function formatDisplay(kind: PickerKind, raw: string): string {
  const p = parseValue(kind, raw);
  if (kind === "time") {
    if (!(p.hour && p.minute)) return "";
    const { hh12, period } = to12h(p.hour);
    return `${hh12}:${p.minute} ${period}`;
  }
  if (!p.date) return "";
  const [y, m, d] = p.date.split("-");
  const dmy = `${d}-${m}-${y}`;
  if (kind === "date") return dmy;
  const h24 = p.hour || "09";
  const mm = p.minute || "00";
  const { hh12, period } = to12h(h24);
  return `${dmy} ${hh12}:${mm} ${period}`;
}

function buildCalendarCells(viewYear: number, viewMonth: number) {
  const first = new Date(viewYear, viewMonth, 1);
  const startOffset = (first.getDay() + 6) % 7; // Monday = 0
  const gridStart = new Date(viewYear, viewMonth, 1 - startOffset);
  const cells: Array<{ iso: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const iso = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    cells.push({ iso, day: dt.getDate(), inMonth: dt.getMonth() === viewMonth });
  }
  return cells;
}

export const SmartPickerInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { type: PickerKind }
>(function SmartPickerInput({ type, value, onChange, className = "", placeholder, title, disabled, id }, _ref) {
  const rawVal = value == null ? "" : String(value);
  const parsed = useMemo(() => parseValue(type, rawVal), [type, rawVal]);

  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; placeAbove: boolean }>({ top: 0, left: 0, placeAbove: false });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const hourListRef = useRef<HTMLDivElement>(null);
  const minListRef = useRef<HTMLDivElement>(null);
  const pickedRef = useRef({ date: false, hour: false, minute: false });
  const openedWithRef = useRef({ date: false, hour: false, minute: false });

  const initialCalDate = useMemo(() => {
    if (parsed.date) {
      const [y, m] = parsed.date.split("-").map(Number);
      return { year: y, month: (m || 1) - 1 };
    }
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  }, [parsed.date]);

  const [calYear, setCalYear] = useState(initialCalDate.year);
  const [calMonth, setCalMonth] = useState(initialCalDate.month);
  const [period, setPeriod] = useState<"AM" | "PM">(() =>
    parsed.hour ? to12h(parsed.hour).period : (new Date().getHours() >= 12 ? "PM" : "AM")
  );

  useEffect(() => {
    if (open) {
      setCalYear(initialCalDate.year);
      setCalMonth(initialCalDate.month);
      setPeriod(parsed.hour ? to12h(parsed.hour).period : (new Date().getHours() >= 12 ? "PM" : "AM"));
      pickedRef.current = { date: false, hour: false, minute: false };
      openedWithRef.current = { date: !!parsed.date, hour: !!parsed.hour, minute: !!parsed.minute };
    }
  }, [open, initialCalDate.year, initialCalDate.month, parsed.hour, parsed.date, parsed.minute]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popW = type === "datetime-local" ? 416 : type === "date" ? 280 : 188;
    const popH = type === "time" ? 310 : 372;
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeAbove = spaceBelow < popH + 12 && rect.top > popH + 12;
    const top = placeAbove ? Math.max(8, rect.top - popH - 6) : Math.min(window.innerHeight - popH - 8, rect.bottom + 6);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - popW - 12));
    setPos({ top, left, placeAbove });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onResize = () => updatePosition();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDoc);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDoc);
    };
  }, [open, type]);

  useEffect(() => {
    if (!open) return;
    const scrollToActive = (box: HTMLDivElement | null, activeVal: string) => {
      if (!box || !activeVal) return;
      const btn = box.querySelector<HTMLElement>(`[data-val="${activeVal}"]`);
      if (btn) btn.scrollIntoView({ block: "center" });
    };
    const fallback12 = to12h(parsed.hour || nowTimeStr().slice(0, 2)).hh12;
    const t = setTimeout(() => {
      scrollToActive(hourListRef.current, fallback12);
      scrollToActive(minListRef.current, parsed.minute || "00");
    }, 20);
    return () => clearTimeout(t);
  }, [open]);

  const emit = (nextVal: string) => {
    onChange?.({ target: { value: nextVal }, currentTarget: { value: nextVal } } as any);
  };

  const curDate = parsed.date || todayIsoDate();
  const fallbackNow = nowTimeStr();
  const curHour = parsed.hour || to24h(to12h(fallbackNow.slice(0, 2)).hh12, period);
  const curHour12 = parsed.hour ? to12h(parsed.hour).hh12 : to12h(curHour).hh12;
  const curMin = parsed.minute || "00";

  const pickDate = (iso: string) => {
    if (type === "date") {
      emit(iso);
      setOpen(false);
      return;
    }
    pickedRef.current.date = true;
    emit(`${iso}T${curHour}:${curMin}`);
    if (pickedRef.current.minute || pickedRef.current.hour) {
      setOpen(false);
    }
  };

  const pickHour12 = (hh12: string) => {
    const hh24 = to24h(hh12, period);
    pickedRef.current.hour = true;
    if (type === "time") {
      emit(`${hh24}:${curMin}`);
      if (pickedRef.current.minute) setOpen(false);
      return;
    }
    emit(`${curDate}T${hh24}:${curMin}`);
  };

  const togglePeriod = (nextPeriod: "AM" | "PM") => {
    setPeriod(nextPeriod);
    if (parsed.hour || pickedRef.current.hour || pickedRef.current.minute) {
      const hh24 = to24h(curHour12, nextPeriod);
      if (type === "time") {
        emit(`${hh24}:${curMin}`);
      } else {
        emit(`${curDate}T${hh24}:${curMin}`);
      }
    }
  };

  const pickMinute = (mm: string) => {
    pickedRef.current.minute = true;
    if (type === "time") {
      emit(`${curHour}:${mm}`);
      if (pickedRef.current.hour || openedWithRef.current.hour) setOpen(false);
      return;
    }
    emit(`${curDate}T${curHour}:${mm}`);
    if (pickedRef.current.date || openedWithRef.current.date) {
      setOpen(false);
    }
  };

  const pickNowOrToday = () => {
    if (type === "date") {
      emit(todayIsoDate());
    } else if (type === "time") {
      emit(nowTimeStr());
    } else {
      emit(`${todayIsoDate()}T${nowTimeStr()}`);
    }
    setOpen(false);
  };

  const clearValue = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    emit("");
    setOpen(false);
  };

  const displayStr = formatDisplay(type, rawVal);
  const defaultPh = type === "date" ? "dd-mm-yyyy" : type === "time" ? "--:--" : "dd-mm-yyyy --:--";
  const monthLabel = new Date(calYear, calMonth, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const cells = useMemo(() => buildCalendarCells(calYear, calMonth), [calYear, calMonth]);
  const today = todayIsoDate();

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        title={title}
        onClick={() => { if (!disabled) setOpen(o => !o); }}
        className={`input flex items-center justify-between gap-2 text-left cursor-pointer ${className}`}
      >
        <span className={`truncate tabular-nums ${displayStr ? "text-zinc-900 dark:text-zinc-100" : "text-zinc-400 dark:text-zinc-500"}`}>
          {displayStr || placeholder || defaultPh}
        </span>
        <span className="flex shrink-0 items-center gap-1 text-zinc-400">
          {displayStr && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              onClick={clearValue}
              className="rounded p-0.5 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              title="Clear"
            >
              <X size={12} />
            </span>
          )}
          {type === "time" ? <Clock size={14} /> : <Calendar size={14} />}
        </span>
      </button>

      {open && createPortal(
        <div
          ref={popRef}
          style={{ top: pos.top, left: pos.left }}
          className="fixed z-[120] rounded-xl border border-zinc-200/90 bg-white p-3 shadow-2xl shadow-zinc-900/15 dark:border-zinc-700/80 dark:bg-[#141418]"
        >
          <div className="flex items-stretch gap-3">
            {/* Calendar Grid (date & datetime-local) */}
            {type !== "time" && (
              <div className="w-64 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-zinc-900 dark:text-white">{monthLabel}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (calMonth === 0) { setCalYear(y => y - 1); setCalMonth(11); }
                        else setCalMonth(m => m - 1);
                      }}
                      className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
                      aria-label="Previous month"
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (calMonth === 11) { setCalYear(y => y + 1); setCalMonth(0); }
                        else setCalMonth(m => m + 1);
                      }}
                      className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
                      aria-label="Next month"
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-zinc-400">
                  {WEEKDAYS.map(w => <div key={w} className="py-1">{w}</div>)}
                </div>

                <div className="grid grid-cols-7 gap-1 text-center text-xs">
                  {cells.map(c => {
                    const selected = parsed.date === c.iso;
                    const isToday = c.iso === today;
                    return (
                      <button
                        key={c.iso}
                        type="button"
                        onClick={() => pickDate(c.iso)}
                        className={`h-8 rounded-lg font-medium tabular-nums transition ${
                          selected
                            ? "bg-indigo-600 text-white shadow-xs"
                            : isToday
                              ? "border border-indigo-500/60 text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                              : c.inMonth
                                ? "text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                                : "text-zinc-400 hover:bg-zinc-100/70 dark:text-zinc-600 dark:hover:bg-zinc-800/50"
                        }`}
                      >
                        {c.day}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Hour & Minute Columns (time & datetime-local) */}
            {type !== "date" && (
              <div className={`flex flex-col ${type === "datetime-local" ? "border-l border-zinc-200/80 pl-3 dark:border-zinc-800" : ""}`}>
                <div className="mb-2 grid grid-cols-2 rounded-lg bg-zinc-100 p-0.5 text-[11px] font-semibold dark:bg-zinc-800/80">
                  {(["AM", "PM"] as const).map(p => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => togglePeriod(p)}
                      className={`rounded-md py-1 transition ${
                        period === p
                          ? "bg-indigo-600 text-white shadow-xs"
                          : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
                <div className="mb-1.5 grid grid-cols-2 gap-2 text-center text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  <span>Hr</span>
                  <span>Min</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div ref={hourListRef} className="h-52 w-14 space-y-0.5 overflow-y-auto pr-0.5">
                    {HOURS_12.map(hh => {
                      const active = curHour12 === hh && (!!parsed.hour || pickedRef.current.hour);
                      return (
                        <button
                          key={hh}
                          data-val={hh}
                          type="button"
                          onClick={() => pickHour12(hh)}
                          className={`w-full rounded-md py-1.5 text-center text-xs font-medium tabular-nums transition ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                          }`}
                        >
                          {hh}
                        </button>
                      );
                    })}
                  </div>
                  <div ref={minListRef} className="h-52 w-14 space-y-0.5 overflow-y-auto pr-0.5">
                    {MINUTES.map(mm => {
                      const active = curMin === mm && (!!parsed.minute || pickedRef.current.minute);
                      return (
                        <button
                          key={mm}
                          data-val={mm}
                          type="button"
                          onClick={() => pickMinute(mm)}
                          className={`w-full rounded-md py-1.5 text-center text-xs font-medium tabular-nums transition ${
                            active
                              ? "bg-indigo-600 text-white"
                              : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                          }`}
                        >
                          {mm}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-zinc-200/80 pt-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => clearValue()} className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-white">
                Clear
              </button>
              <button type="button" onClick={pickNowOrToday} className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                {type === "date" ? "Today" : "Now"}
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                if (!rawVal) pickNowOrToday();
                else setOpen(false);
              }}
              className="btn !py-1 !px-2.5 text-xs"
            >
              Done
            </button>
          </div>
        </div>,
        document.body
      )}
    </>
  );
});
