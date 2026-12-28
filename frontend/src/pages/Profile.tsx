import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Bell, Check, Lock, Moon, Palette, RotateCcw, Shield, Sparkles, Sun, User } from "lucide-react";
import { get, send } from "../lib/api";
import { isAdmin, useAuth } from "../lib/auth";
import { ACCENT_PRESETS, SURFACE_PRESETS, useTheme } from "../lib/theme";
import { FormInput, Page, PasswordInput, StatusBadge, ToggleSwitch, useToast } from "../components/ui";

export default function Profile() {
  const { me } = useAuth();
  const { theme, accentHex, saving: savingTheme, updateTheme, resetTheme } = useTheme();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const admin = isAdmin(me?.role);

  const validTabs = ["personal", "security", "notifications", "appearance", "permissions"] as const;
  type TabId = typeof validTabs[number];
  const urlTab = sp.get("tab") as TabId | null;
  const [tab, setTabState] = useState<TabId>(urlTab && validTabs.includes(urlTab) ? urlTab : "personal");
  useEffect(() => {
    if (urlTab && validTabs.includes(urlTab)) setTabState(urlTab);
  }, [urlTab]);
  const setTab = (next: TabId) => {
    setTabState(next);
    setSp({ tab: next }, { replace: true });
  };
  const [f, setF] = useState({ name: me?.name ?? "", phone: me?.phone ?? "", guardianPhone: "", address: "" });
  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const [prefs, setPrefs] = useState(() => {
    try { return JSON.parse(localStorage.getItem("notif-prefs") || "{}") || {}; } catch { return {}; }
  });

  const rbac = useQuery({ queryKey: ["settings-rbac"], queryFn: () => get("/admin/rbac"), enabled: admin });

  const updatePref = (k: string, v: boolean) => {
    const next = { ...prefs, [k]: v };
    setPrefs(next);
    localStorage.setItem("notif-prefs", JSON.stringify(next));
    toast.success("Preference saved");
  };

  const saveProfile = async () => {
    try {
      await send("/auth/profile", f, "PATCH");
      qc.invalidateQueries({ queryKey: ["me"] });
      toast.success("Profile updated", "Your account information was saved.");
    } catch (e: any) {
      toast.error("Update failed", e.message);
    }
  };

  const changePw = async () => {
    if (pw.next.length < 10) { toast.warning("Weak password", "New password must be at least 10 characters."); return; }
    if (pw.next !== pw.confirm) { toast.warning("Mismatch", "Confirm password does not match."); return; }
    try {
      await send("/auth/change-password", { current: pw.current, next: pw.next });
      setPw({ current: "", next: "", confirm: "" });
      toast.success("Password updated", "Your password has been changed securely.");
    } catch (e: any) {
      toast.error("Password change failed", e.message);
    }
  };

  const navItems = [
    { id: "personal", label: "Personal Information", icon: User },
    { id: "security", label: "Account Security", icon: Lock },
    { id: "notifications", label: "Notification Preferences", icon: Bell },
    { id: "appearance", label: "Appearance & Theme", icon: Palette },
    { id: "permissions", label: "Roles & Permissions", icon: Shield },
  ] as const;

  return (
    <Page title="Settings & Profile" subtitle="Manage your personal details, security credentials, preferences, and system theme">
      <div className="grid gap-5 lg:grid-cols-4">
        {/* Settings Sidebar */}
        <aside className="card h-fit !p-2.5 space-y-1">
          {navItems.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex w-full items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition ${
                tab === item.id
                  ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/25"
                  : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              }`}
            >
              <item.icon size={16} />
              {item.label}
            </button>
          ))}
        </aside>

        {/* Settings Panel */}
        <div className="lg:col-span-3 space-y-5">
          {tab === "personal" && (
            <div className="card space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4 dark:border-slate-800">
                <div>
                  <h2 className="text-lg font-semibold">Personal &amp; Tenant Information</h2>
                  <p className="text-xs text-slate-500">Server-verified identity and organizational scope</p>
                </div>
                <StatusBadge label={me?.role?.replace("_", " ").toUpperCase() ?? "USER"} tone="indigo" />
              </div>

              <div className="grid gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:grid-cols-2 dark:border-slate-800 dark:bg-slate-950/50">
                <div><span className="text-slate-500">Email:</span> <b className="text-slate-900 dark:text-white">{me?.email}</b></div>
                <div><span className="text-slate-500">Tutor:</span> <b className="text-slate-900 dark:text-white">{me?.college?.name ?? "Platform-wide"}</b></div>
                <div><span className="text-slate-500">Department:</span> <b className="text-slate-900 dark:text-white">{me?.department?.name ?? "-"}</b></div>
                {me?.rollNo && <div><span className="text-slate-500">Roll / ID:</span> <b className="text-slate-900 dark:text-white">{me.rollNo}</b></div>}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <FormInput label="Full Name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
                <FormInput label="Phone Number" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} />
                {me?.role === "student" && (
                  <>
                    <FormInput label="Guardian Phone" value={f.guardianPhone} onChange={e => setF({ ...f, guardianPhone: e.target.value })} />
                    <FormInput label="Address" value={f.address} onChange={e => setF({ ...f, address: e.target.value })} />
                  </>
                )}
              </div>
              <div className="flex justify-end">
                <button className="btn" onClick={saveProfile}>Save Profile Changes</button>
              </div>
            </div>
          )}

          {tab === "security" && (
            <div className="card space-y-4">
              <div>
                <h2 className="text-lg font-semibold">Password &amp; Account Security</h2>
                <p className="text-xs text-slate-500">Use a strong 10+ character password. Sessions are validated with HttpOnly cookies and CSRF tokens.</p>
              </div>
              <div className="max-w-md space-y-3">
                <PasswordInput label="Current Password" value={pw.current} onChange={e => setPw({ ...pw, current: e.target.value })} />
                <PasswordInput label="New Password" placeholder="Min 10 characters" value={pw.next} onChange={e => setPw({ ...pw, next: e.target.value })} />
                <PasswordInput label="Confirm New Password" value={pw.confirm} onChange={e => setPw({ ...pw, confirm: e.target.value })} />
                <button className="btn" onClick={changePw}>Update Password</button>
              </div>
            </div>
          )}

          {tab === "notifications" && (
            <div className="card space-y-3">
              <div>
                <h2 className="text-lg font-semibold">Notification Preferences</h2>
                <p className="text-xs text-slate-500">Configure which platform updates appear in your notification stream</p>
              </div>
              <ToggleSwitch label="Examination Reminders" description="Notify when new tests open or deadlines approach." checked={prefs.exams ?? true} onChange={v => updatePref("exams", v)} />
              <ToggleSwitch label="Virtual Interview Invites" description="Real-time alerts when interviews are scheduled or joined." checked={prefs.interviews ?? true} onChange={v => updatePref("interviews", v)} />
              <ToggleSwitch label="Proctoring Alerts" description="High-priority alerts on suspicious flags and mobile termination." checked={prefs.proctoring ?? true} onChange={v => updatePref("proctoring", v)} />
            </div>
          )}

          {tab === "appearance" && (
            <div className="space-y-5">
              <div className="card space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 pb-4 dark:border-zinc-800">
                  <div>
                    <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">UI Color &amp; Theme Customization</h2>
                    <p className="text-sm text-zinc-500">
                      Personalize colors, dashboard canvas, and display mode for <b>{me?.name}</b> ({me?.role?.replace("_", " ")}). Changes update the entire workspace immediately and save to your account.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost text-xs"
                    disabled={savingTheme}
                    onClick={async () => {
                      await resetTheme();
                      toast.success("Theme reset", "Restored default workspace colors.");
                    }}
                  >
                    <RotateCcw size={13} /> Reset Default
                  </button>
                </div>

                {/* Display Mode */}
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500">1. Display Mode</div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => void updateTheme({ mode: "light" })}
                      className={`flex items-center gap-3 rounded-xl border p-4 text-left transition ${
                        theme.mode === "light"
                          ? "border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/20"
                          : "border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
                      }`}
                    >
                      <Sun size={20} className="text-amber-500 shrink-0" />
                      <div className="flex-1">
                        <div className="font-semibold text-sm text-zinc-900 dark:text-white">Light Mode</div>
                        <div className="text-xs text-zinc-500">Crisp high-contrast daytime workspace</div>
                      </div>
                      {theme.mode === "light" && <Check size={16} className="text-indigo-600" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void updateTheme({ mode: "dark" })}
                      className={`flex items-center gap-3 rounded-xl border p-4 text-left transition ${
                        theme.mode === "dark"
                          ? "border-indigo-500 bg-indigo-950/40 ring-2 ring-indigo-500/25"
                          : "border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
                      }`}
                    >
                      <Moon size={20} className="text-indigo-400 shrink-0" />
                      <div className="flex-1">
                        <div className="font-semibold text-sm text-zinc-900 dark:text-white">Dark Mode</div>
                        <div className="text-xs text-zinc-500">Low-glare studio aesthetic</div>
                      </div>
                      {theme.mode === "dark" && <Check size={16} className="text-indigo-400" />}
                    </button>
                  </div>
                </div>

                {/* Primary Accent Color Picker */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500">2. Primary Accent Color</div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 px-2.5 py-0.5 text-xs font-medium dark:border-zinc-700">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: accentHex }} />
                      Active: <span className="font-mono">{accentHex.toUpperCase()}</span>
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {ACCENT_PRESETS.map(p => {
                      const active = theme.accent === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={async () => {
                            await updateTheme({ accent: p.id });
                            toast.success("Color updated", `Applied ${p.label} accent across the UI.`);
                          }}
                          className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-3 text-left transition ${
                            active
                              ? "border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/20 dark:bg-indigo-950/30"
                              : "border-zinc-200 hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
                          }`}
                        >
                          <span
                            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-white shadow-xs"
                            style={{ backgroundColor: p.hex }}
                          >
                            {active && <Check size={13} />}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-zinc-900 dark:text-white">{p.label}</div>
                            <div className="font-mono text-[10px] text-zinc-400">{p.hex}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Custom Hex Color Picker */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/40">
                    <div className="flex items-center gap-2.5">
                      <Sparkles size={16} className="text-indigo-600" />
                      <div>
                        <div className="text-sm font-semibold text-zinc-900 dark:text-white">Custom Color</div>
                        <div className="text-xs text-zinc-500">Pick any brand color for buttons, active tabs, highlights &amp; charts</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <input
                        type="color"
                        value={theme.accent === "custom" && theme.customHex ? theme.customHex : accentHex}
                        onChange={e => void updateTheme({ accent: "custom", customHex: e.target.value })}
                        className="h-9 w-12 cursor-pointer rounded-lg border border-zinc-200 bg-white p-0.5 dark:border-zinc-700 dark:bg-zinc-900"
                        title="Choose custom color"
                      />
                      <span className="font-mono text-xs text-zinc-600 dark:text-zinc-300">
                        {(theme.accent === "custom" && theme.customHex ? theme.customHex : accentHex).toUpperCase()}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Dashboard Surface Canvas */}
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500">3. Dashboard Background &amp; Surface</div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {SURFACE_PRESETS.map(s => {
                      const active = theme.surface === s.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={async () => {
                            await updateTheme({ surface: s.id });
                            toast.success("Surface updated", `Switched workspace background to ${s.label}.`);
                          }}
                          className={`rounded-xl border p-3.5 text-left transition ${
                            active
                              ? "border-indigo-600 ring-2 ring-indigo-600/20"
                              : "border-zinc-200 hover:border-zinc-300 dark:border-zinc-800"
                          }`}
                        >
                          <div
                            className="mb-2.5 h-10 w-full rounded-lg border border-zinc-200/80 dark:border-zinc-700/80"
                            style={{ backgroundColor: theme.mode === "dark" ? s.darkPreview : s.lightPreview }}
                          />
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-semibold text-zinc-900 dark:text-white">{s.label}</span>
                            {active && <Check size={13} className="text-indigo-600" />}
                          </div>
                          <div className="mt-0.5 text-[11px] text-zinc-500">{s.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Theme Preview Strip */}
                <div className="rounded-xl border border-zinc-200/80 p-4 dark:border-zinc-800" style={{ backgroundColor: "var(--canvas-bg)" }}>
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Live UI Preview</div>
                  <div className="card !p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="grid h-9 w-9 place-items-center rounded-lg bg-indigo-600 text-sm font-bold text-white">SC</span>
                      <div>
                        <div className="text-sm font-semibold text-zinc-900 dark:text-white">Active Accent &amp; Card Preview</div>
                        <div className="text-xs text-zinc-500">Applies across Dashboard, Sidebar, Header, Buttons &amp; Charts</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">Active Badge</span>
                      <button type="button" className="btn text-xs">Primary Action</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === "permissions" && (
            <div className="card space-y-4">
              <div>
                <h2 className="text-lg font-semibold">Role &amp; Access Scope</h2>
                <p className="text-xs text-slate-500">Backend-enforced hierarchical permissions</p>
              </div>
              <div className="rounded-xl border border-slate-200/80 p-3.5 text-sm dark:border-slate-800">
                Active Role: <b className="uppercase text-indigo-600">{me?.role?.replace("_", " ")}</b>
              </div>
              {rbac.data?.roles && (
                <div className="space-y-2.5">
                  {rbac.data.roles.filter((r: any) => ["super_admin", "college_admin", "hod", "faculty", "student"].includes(r.name)).map((r: any) => (
                    <div key={r.name} className="rounded-xl border border-slate-200/80 p-3 text-xs dark:border-slate-800">
                      <div className="mb-1.5 font-bold uppercase text-indigo-600">{r.name.replace("_", " ")}</div>
                      <div className="flex flex-wrap gap-1">
                        {r.permissions?.map((p: string) => (
                          <span key={p} className="rounded bg-slate-100 px-2 py-0.5 text-[11px] dark:bg-slate-800">{p}</span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
