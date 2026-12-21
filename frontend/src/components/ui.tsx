import { ReactNode } from "react";
import { Inbox } from "lucide-react";

export { Modal, ConfirmationDialog, DialogProvider, useConfirm } from "./Dialog";
export { ToastProvider, useToast } from "./Toast";
export { DataTable, DropdownMenu, StatusBadge } from "./DataTable";
export { FormInput, PasswordInput, SelectField, ToggleSwitch, SearchableSelect } from "./FormFields";

export const LoadingSkeleton = ({ h = "h-24" }: { h?: string }) => <div className={`skeleton ${h}`} />;
export const Skeleton = LoadingSkeleton;

export const EmptyState = ({ text, action, icon: Icon = Inbox }: { text: string; action?: ReactNode; icon?: any }) => (
  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-200 bg-zinc-50/50 px-6 py-10 text-center dark:border-zinc-800 dark:bg-zinc-900/30">
    <div className="mb-2.5 grid h-10 w-10 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900">
      <Icon size={18} />
    </div>
    <p className="text-[13px] font-medium text-zinc-600 dark:text-zinc-400">{text}</p>
    {action && <div className="mt-3">{action}</div>}
  </div>
);
export const Empty = EmptyState;

export const ErrorBox = ({ e, onRetry }: { e: unknown; onRetry?: () => void }) => (
  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/90 p-4 text-[13px] text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300">
    <span>{(e as Error)?.message ?? "Something went wrong"}</span>
    {onRetry && <button type="button" className="btn-ghost !py-1 text-xs" onClick={onRetry}>Retry</button>}
  </div>
);

export function DashboardCard({
  label,
  value,
  hint,
  icon: Icon,
  trend,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: any;
  trend?: string;
  accent?: string;
}) {
  return (
    <div className="card p-4 hover:border-zinc-300 dark:hover:border-zinc-700">
      <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
        <span>{label}</span>
        {Icon && <Icon size={15} className="text-zinc-400" />}
      </div>
      <div className="mt-2 flex items-baseline justify-between gap-2">
        <div className="text-2xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-white">{value}</div>
        {trend && <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">{trend}</span>}
      </div>
      {hint && <div className="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">{hint}</div>}
    </div>
  );
}
export const Stat = DashboardCard;

export const Page = ({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) => (
  <div className="space-y-5 animate-fade-in">
    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200/80 pb-4 dark:border-zinc-800">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-white">{title}</h1>
        {subtitle && <p className="mt-0.5 text-[13px] text-zinc-500 dark:text-zinc-400">{subtitle}</p>}
      </div>
      {actions}
    </div>
    {children}
  </div>
);

export const fmt = (d?: string | Date) => (d ? new Date(d).toLocaleString() : "-");
