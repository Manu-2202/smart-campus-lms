import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AlertOctagon, AlertTriangle, CheckCircle2, HelpCircle, Info, Loader2, Trash2, X, XCircle } from "lucide-react";

export type DialogVariant = "confirm" | "delete" | "success" | "error" | "warning" | "info" | "loading" | "termination";

interface ModalProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  size?: "sm" | "md" | "lg" | "xl";
  children: ReactNode;
}

const WIDTHS = { sm: "max-w-md", md: "max-w-lg", lg: "max-w-2xl", xl: "max-w-4xl" };

export function Modal({ title, subtitle, onClose, size = "md", children }: ModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="animate-fade-in fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-zinc-950/55 p-4 backdrop-blur-[2px]"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className={`animate-scale-in my-8 w-full ${WIDTHS[size]} rounded-xl border border-zinc-200/90 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#111114]`} role="dialog" aria-modal="true">
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200/80 px-5 py-4 dark:border-zinc-800">
          <div>
            <h3 className="text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-white">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-zinc-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>
        <div className="p-5 space-y-4">{children}</div>
      </div>
    </div>
  );
}

interface ConfirmationDialogProps {
  open: boolean;
  variant?: DialogVariant;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}

const DIALOG_META: Record<DialogVariant, { icon: any; iconBox: string; btnClass: string; border?: string }> = {
  confirm: { icon: HelpCircle, iconBox: "bg-indigo-50 text-indigo-600 ring-1 ring-indigo-600/20 dark:bg-indigo-950/60 dark:text-indigo-400", btnClass: "btn" },
  delete: { icon: Trash2, iconBox: "bg-red-50 text-red-600 ring-1 ring-red-600/20 dark:bg-red-950/60 dark:text-red-400", btnClass: "btn-danger" },
  success: { icon: CheckCircle2, iconBox: "bg-emerald-50 text-emerald-600 ring-1 ring-emerald-600/20 dark:bg-emerald-950/60 dark:text-emerald-400", btnClass: "btn !bg-emerald-600 hover:!bg-emerald-700" },
  error: { icon: XCircle, iconBox: "bg-red-50 text-red-600 ring-1 ring-red-600/20 dark:bg-red-950/60 dark:text-red-400", btnClass: "btn-danger" },
  warning: { icon: AlertTriangle, iconBox: "bg-amber-50 text-amber-600 ring-1 ring-amber-600/20 dark:bg-amber-950/60 dark:text-amber-400", btnClass: "btn !bg-amber-600 hover:!bg-amber-700" },
  info: { icon: Info, iconBox: "bg-zinc-100 text-zinc-700 ring-1 ring-zinc-300 dark:bg-zinc-800 dark:text-zinc-300", btnClass: "btn" },
  loading: { icon: Loader2, iconBox: "bg-indigo-50 text-indigo-600 ring-1 ring-indigo-600/20 dark:bg-indigo-950/60 dark:text-indigo-400", btnClass: "btn" },
  termination: { icon: AlertOctagon, iconBox: "bg-red-600 text-white shadow-sm", btnClass: "btn-danger", border: "border-red-500/50" },
};

export function ConfirmationDialog({
  open,
  variant = "confirm",
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmationDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open || variant === "loading") return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel?.(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, variant, onCancel]);

  if (!open) return null;
  const meta = DIALOG_META[variant];
  const Icon = meta.icon;
  const singleAction = variant === "success" || variant === "error" || variant === "info" || variant === "termination";

  return (
    <div className="animate-fade-in fixed inset-0 z-[80] grid place-items-center bg-zinc-950/60 p-4 backdrop-blur-[2px]">
      <div className={`animate-scale-in w-full max-w-[420px] rounded-xl border bg-white shadow-2xl dark:bg-[#111114] ${meta.border ?? "border-zinc-200/90 dark:border-zinc-800"}`} role="alertdialog" aria-modal="true">
        <div className="flex items-start gap-3.5 p-5">
          <div className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg ${meta.iconBox}`}>
            <Icon size={20} className={variant === "loading" ? "animate-spin" : ""} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">{title}</h3>
            {description && <p className="mt-1 text-[13px] leading-relaxed text-zinc-500 dark:text-zinc-400">{description}</p>}
          </div>
        </div>
        {variant !== "loading" && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-100 bg-zinc-50/70 px-5 py-3 rounded-b-xl dark:border-zinc-800 dark:bg-zinc-900/50">
            {!singleAction && onCancel && (
              <button ref={cancelRef} type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>
                {cancelLabel}
              </button>
            )}
            <button type="button" className={meta.btnClass} disabled={busy} onClick={onConfirm}>
              {busy ? <><Loader2 size={14} className="animate-spin" /> Processing…</> : confirmLabel}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

type ConfirmRequest = {
  variant?: DialogVariant;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
};

interface DialogContextValue {
  confirm: (opts: ConfirmRequest) => Promise<boolean>;
  popup: (opts: Omit<ConfirmRequest, "cancelLabel">) => Promise<void>;
}

const DialogContext = createContext<DialogContextValue | null>(null);

export function DialogProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmRequest & { resolve: (v: any) => void }) | null>(null);

  const confirm = useCallback((opts: ConfirmRequest) => {
    return new Promise<boolean>(resolve => { setState({ ...opts, resolve }); });
  }, []);

  const popup = useCallback((opts: Omit<ConfirmRequest, "cancelLabel">) => {
    return new Promise<void>(resolve => {
      setState({ ...opts, variant: opts.variant ?? "info", confirmLabel: opts.confirmLabel ?? "OK", resolve: () => resolve() });
    });
  }, []);

  const close = (val: boolean) => {
    const res = state?.resolve;
    setState(null);
    res?.(val);
  };

  return (
    <DialogContext.Provider value={{ confirm, popup }}>
      {children}
      <ConfirmationDialog
        open={!!state}
        variant={state?.variant}
        title={state?.title ?? ""}
        description={state?.description}
        confirmLabel={state?.confirmLabel}
        cancelLabel={state?.cancelLabel}
        onConfirm={() => close(true)}
        onCancel={() => close(false)}
      />
    </DialogContext.Provider>
  );
}

export function useConfirm() {
  const ctx = useContext(DialogContext);
  if (!ctx) return { confirm: async () => false, popup: async () => {} };
  return ctx;
}
