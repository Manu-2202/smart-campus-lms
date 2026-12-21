import { createContext, ReactNode, useCallback, useContext, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";

export type ToastVariant = "success" | "error" | "warning" | "info";

interface ToastItem {
  id: string;
  variant: ToastVariant;
  title: string;
  description?: string;
}

interface ToastContextValue {
  push: (variant: ToastVariant, title: string, description?: string, durationMs?: number) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  warning: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const STYLES: Record<ToastVariant, { ring: string; iconBg: string; icon: any }> = {
  success: { ring: "border-emerald-200 dark:border-emerald-900/60", iconBg: "bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400", icon: CheckCircle2 },
  error: { ring: "border-red-200 dark:border-red-900/60", iconBg: "bg-red-100 text-red-600 dark:bg-red-950 dark:text-red-400", icon: XCircle },
  warning: { ring: "border-amber-200 dark:border-amber-900/60", iconBg: "bg-amber-100 text-amber-600 dark:bg-amber-950 dark:text-amber-400", icon: AlertTriangle },
  info: { ring: "border-indigo-200 dark:border-indigo-900/60", iconBg: "bg-indigo-100 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400", icon: Info },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems(prev => prev.filter(t => t.id !== id));
  }, []);

  const push = useCallback((variant: ToastVariant, title: string, description?: string, durationMs = 4200) => {
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    setItems(prev => [...prev.slice(-4), { id, variant, title, description }]);
    if (durationMs > 0) setTimeout(() => dismiss(id), durationMs);
  }, [dismiss]);

  const value: ToastContextValue = {
    push,
    success: (t, d) => push("success", t, d),
    error: (t, d) => push("error", t, d, 6000),
    warning: (t, d) => push("warning", t, d, 5200),
    info: (t, d) => push("info", t, d),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-[90] flex w-full max-w-sm flex-col gap-2.5 sm:right-6 sm:bottom-6">
        {items.map(item => {
          const st = STYLES[item.variant];
          const Icon = st.icon;
          return (
            <div
              key={item.id}
              className={`pointer-events-auto animate-slide-in flex items-start gap-3 rounded-2xl border bg-white/95 p-3.5 shadow-xl backdrop-blur-md dark:bg-slate-900/95 ${st.ring}`}
              role="status"
            >
              <div className={`grid h-8 w-8 shrink-0 place-items-center rounded-xl ${st.iconBg}`}>
                <Icon size={17} />
              </div>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">{item.title}</div>
                {item.description && <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{item.description}</div>}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
                aria-label="Dismiss notification"
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      push: () => {},
      success: () => {},
      error: () => {},
      warning: () => {},
      info: () => {},
    } as ToastContextValue;
  }
  return ctx;
}
