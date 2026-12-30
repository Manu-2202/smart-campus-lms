export class ApiErr extends Error { constructor(public status: number, public code: string, message: string, public details?: any) { super(message); } }
const cookie = (n: string) => document.cookie.split("; ").find(c => c.startsWith(n + "="))?.split("=")[1];
async function csrf() { if (!cookie("csrf")) await fetch("/api/auth/csrf", { credentials: "include" }); return cookie("csrf") ?? ""; }
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; query?: Record<string, any> } = {}): Promise<{ data: T; meta?: any }> {
  const method = opts.method ?? "GET";
  const qs = opts.query ? "?" + new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v !== undefined && v !== "" && v !== null).map(([k, v]) => [k, String(v)])) : "";
  const headers: Record<string, string> = {};
  if (method !== "GET") { headers["Content-Type"] = "application/json"; headers["x-csrf-token"] = await csrf(); }
  const r = await fetch(`/api${path}${qs}`, { method, headers, credentials: "include", signal: AbortSignal.timeout(30_000), body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && j?.error?.code === "SESSION_REPLACED" && !path.startsWith("/auth/login")) {
      window.dispatchEvent(new CustomEvent("sc-session-replaced", { detail: j?.error?.message }));
    }
    throw new ApiErr(r.status, j?.error?.code ?? "ERR", j?.error?.message ?? `Request failed (HTTP ${r.status})`, j?.error?.details);
  }
  return j;
}
export const get = <T = any>(p: string, query?: Record<string, any>) => api<T>(p, { query }).then(r => r.data);
export const send = <T = any>(p: string, body?: unknown, method = "POST") => api<T>(p, { method, body: body ?? {} }).then(r => r.data);
export async function uploadRaw<T = any>(path: string, file: File): Promise<T> {
  const r = await fetch(`/api${path}`, { method: "POST", headers: { "x-csrf-token": await csrf(), "Content-Type": file.type || "application/octet-stream" }, credentials: "include", body: file });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiErr(r.status, j?.error?.code ?? "ERR", j?.error?.message ?? "Upload failed", j?.error?.details);
  return j.data;
}
