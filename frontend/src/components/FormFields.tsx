import { forwardRef, InputHTMLAttributes, SelectHTMLAttributes, useState } from "react";
import { Eye, EyeOff, Search } from "lucide-react";
import { SmartPickerInput } from "./DateTimePicker";

export const FormInput = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string; hint?: string }
>(function FormInput({ label, error, hint, className = "", type, ...props }, ref) {
  const pickerType: "date" | "time" | "datetime-local" | null =
    type === "date" ? "date" : type === "time" ? "time" : type === "datetime-local" ? "datetime-local" : null;
  return (
    <div className="space-y-1">
      {label && <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">{label}</label>}
      {pickerType ? (
        <SmartPickerInput
          ref={ref}
          type={pickerType}
          className={`${error ? "!border-red-500 focus:!ring-red-500/20" : ""} ${className}`}
          {...props}
        />
      ) : (
        <input ref={ref} type={type} className={`input ${error ? "!border-red-500 focus:!ring-red-500/20" : ""} ${className}`} {...props} />
      )}
      {error && <p className="text-xs font-medium text-red-600">{error}</p>}
      {!error && hint && <p className="text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
});

export const PasswordInput = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string }
>(function PasswordInput({ label, error, className = "", ...props }, ref) {
  const [show, setShow] = useState(false);
  return (
    <div className="space-y-1">
      {label && <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">{label}</label>}
      <div className="relative">
        <input ref={ref} type={show ? "text" : "password"} className={`input pr-10 ${error ? "!border-red-500" : ""} ${className}`} {...props} />
        <button
          type="button"
          onClick={() => setShow(v => !v)}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          aria-label={show ? "Hide password" : "Show password"}
        >
          {show ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      </div>
      {error && <p className="text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
});

export const SelectField = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & { label?: string; error?: string }
>(function SelectField({ label, error, children, className = "", ...props }, ref) {
  return (
    <div className="space-y-1">
      {label && <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">{label}</label>}
      <select ref={ref} className={`input ${error ? "!border-red-500" : ""} ${className}`} {...props}>
        {children}
      </select>
      {error && <p className="text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
});

export function ToggleSwitch({ checked, onChange, label, description }: { checked: boolean; onChange: (next: boolean) => void; label: string; description?: string }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5 text-left transition hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/50 dark:hover:bg-slate-800/60"
      role="switch"
      aria-checked={checked}
    >
      <div>
        <div className="text-sm font-medium text-slate-900 dark:text-white">{label}</div>
        {description && <div className="text-xs text-slate-500">{description}</div>}
      </div>
      <span className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${checked ? "bg-indigo-600" : "bg-slate-300 dark:bg-slate-700"}`}>
        <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-6" : "translate-x-1"}`} />
      </span>
    </button>
  );
}

export function SearchableSelect({
  label,
  options,
  value,
  onChange,
  placeholder = "Select option…",
}: {
  label?: string;
  options: { value: string; label: string; hint?: string }[];
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
}) {
  const [q, setQ] = useState("");
  const filtered = options.filter(o => !q.trim() || o.label.toLowerCase().includes(q.toLowerCase()) || (o.hint ?? "").toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-1.5">
      {label && <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">{label}</label>}
      <div className="relative">
        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input className="input !pl-8 !py-1.5 text-xs" placeholder={`Filter ${placeholder.toLowerCase()}`} value={q} onChange={e => setQ(e.target.value)} />
      </div>
      <select className="input" value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{placeholder}</option>
        {filtered.map(o => <option key={o.value} value={o.value}>{o.label}{o.hint ? ` (${o.hint})` : ""}</option>)}
      </select>
    </div>
  );
}
