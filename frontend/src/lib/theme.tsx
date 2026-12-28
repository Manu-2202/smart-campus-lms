import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { send } from "./api";
import { useAuth } from "./auth";

export type SurfaceId = "clean" | "cool" | "warm" | "tinted";
export type ThemeMode = "light" | "dark";

export interface UiThemeConfig {
  accent: string;
  surface: SurfaceId;
  mode: ThemeMode;
  customHex?: string;
}

export const ACCENT_PRESETS: Array<{ id: string; label: string; hex: string }> = [
  { id: "indigo", label: "Indigo", hex: "#4F46E5" },
  { id: "blue", label: "Ocean Blue", hex: "#2563EB" },
  { id: "emerald", label: "Emerald", hex: "#059669" },
  { id: "violet", label: "Royal Violet", hex: "#7C3AED" },
  { id: "rose", label: "Crimson Rose", hex: "#E11D48" },
  { id: "amber", label: "Warm Amber", hex: "#D97706" },
  { id: "teal", label: "Teal Cyan", hex: "#0D9488" },
  { id: "slate", label: "Executive Slate", hex: "#334155" },
];

export const SURFACE_PRESETS: Array<{ id: SurfaceId; label: string; desc: string; lightPreview: string; darkPreview: string }> = [
  { id: "clean", label: "Clean Neutral", desc: "Crisp neutral gray canvas & pure white cards", lightPreview: "#FAFAFA", darkPreview: "#09090B" },
  { id: "cool", label: "Cool Slate", desc: "Subtle sky-slate enterprise backdrop", lightPreview: "#F1F5FA", darkPreview: "#0B1220" },
  { id: "warm", label: "Warm Ivory", desc: "Soft eye-friendly warm paper canvas", lightPreview: "#FAF7F2", darkPreview: "#12100E" },
  { id: "tinted", label: "Accent Wash", desc: "Tinted workspace matching your chosen color", lightPreview: "#EEF2FF", darkPreview: "#0E101C" },
];

const DEFAULT_THEME: UiThemeConfig = {
  accent: "indigo",
  surface: "clean",
  mode: "light",
  customHex: "#4F46E5",
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [79, 70, 229];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixRgb(rgb: [number, number, number], target: [number, number, number], amount: number): [number, number, number] {
  return [
    Math.round(rgb[0] + (target[0] - rgb[0]) * amount),
    Math.round(rgb[1] + (target[1] - rgb[1]) * amount),
    Math.round(rgb[2] + (target[2] - rgb[2]) * amount),
  ];
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map(x => Math.max(0, Math.min(255, x)).toString(16).padStart(2, "0")).join("")}`;
}

export function resolveAccentHex(theme: UiThemeConfig): string {
  if (theme.accent === "custom" && theme.customHex && /^#[0-9a-fA-F]{6}$/.test(theme.customHex)) {
    return theme.customHex;
  }
  return ACCENT_PRESETS.find(p => p.id === theme.accent)?.hex ?? "#4F46E5";
}

function applyThemeToDom(theme: UiThemeConfig) {
  const root = document.documentElement;
  const dark = theme.mode === "dark";
  root.classList.toggle("dark", dark);
  localStorage.setItem("theme", dark ? "dark" : "light");

  const accentHex = resolveAccentHex(theme);
  const rgb = hexToRgb(accentHex);
  const hoverRgb = mixRgb(rgb, [0, 0, 0], 0.16);
  const softRgb = mixRgb(rgb, [255, 255, 255], 0.9);
  const lighterRgb = mixRgb(rgb, [255, 255, 255], 0.42);
  const borderRgb = mixRgb(rgb, [255, 255, 255], 0.72);
  const darkSoftRgb = mixRgb(rgb, [15, 15, 22], 0.8);

  root.style.setProperty("--brand-hex", accentHex);
  root.style.setProperty("--brand-hover-hex", rgbToHex(hoverRgb));
  root.style.setProperty("--brand-rgb", rgb.join(" "));
  root.style.setProperty("--brand-hover-rgb", hoverRgb.join(" "));
  root.style.setProperty("--brand-soft-rgb", softRgb.join(" "));
  root.style.setProperty("--brand-light-hex", rgbToHex(lighterRgb));
  root.style.setProperty("--brand-border-rgb", borderRgb.join(" "));
  root.style.setProperty("--brand-dark-soft-rgb", darkSoftRgb.join(" "));

  let canvasLight = "#FAFAFA";
  let surfaceLight = "#FFFFFF";
  let canvasDark = "#09090B";
  let surfaceDark = "#111114";

  if (theme.surface === "cool") {
    canvasLight = "#F1F5FA";
    surfaceLight = "#FFFFFF";
    canvasDark = "#0B1220";
    surfaceDark = "#111B2E";
  } else if (theme.surface === "warm") {
    canvasLight = "#FAF7F2";
    surfaceLight = "#FFFDF9";
    canvasDark = "#12100E";
    surfaceDark = "#1B1815";
  } else if (theme.surface === "tinted") {
    canvasLight = rgbToHex(mixRgb(rgb, [250, 250, 252], 0.94));
    surfaceLight = "#FFFFFF";
    canvasDark = rgbToHex(mixRgb(rgb, [9, 9, 13], 0.93));
    surfaceDark = rgbToHex(mixRgb(rgb, [17, 17, 22], 0.91));
  }

  root.style.setProperty("--canvas-bg", dark ? canvasDark : canvasLight);
  root.style.setProperty("--surface-bg", dark ? surfaceDark : surfaceLight);
}

interface ThemeContextValue {
  theme: UiThemeConfig;
  accentHex: string;
  saving: boolean;
  updateTheme: (patch: Partial<UiThemeConfig>, persist?: boolean) => Promise<void>;
  resetTheme: () => Promise<void>;
}

const ThemeCtx = createContext<ThemeContextValue>({
  theme: DEFAULT_THEME,
  accentHex: "#4F46E5",
  saving: false,
  updateTheme: async () => {},
  resetTheme: async () => {},
});

const storageKeyOf = (userId?: string) => (userId ? `sc_theme_${userId}` : "sc_theme_guest");

function readStoredTheme(userId?: string): UiThemeConfig | null {
  try {
    const raw = localStorage.getItem(storageKeyOf(userId)) || localStorage.getItem("sc_theme_guest");
    if (!raw) return null;
    const p = JSON.parse(raw);
    return {
      accent: p.accent || "indigo",
      surface: ["clean", "cool", "warm", "tinted"].includes(p.surface) ? p.surface : "clean",
      mode: p.mode === "dark" ? "dark" : "light",
      customHex: p.customHex || "#4F46E5",
    };
  } catch {
    return null;
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const [saving, setSaving] = useState(false);
  const [theme, setTheme] = useState<UiThemeConfig>(() => {
    const legacyMode = localStorage.getItem("theme") === "dark" ? "dark" : "light";
    return readStoredTheme() ?? { ...DEFAULT_THEME, mode: legacyMode };
  });

  useEffect(() => {
    if (me?._id) {
      const serverTheme = me.uiTheme;
      const merged: UiThemeConfig = serverTheme?.accent
        ? {
            accent: serverTheme.accent,
            surface: (serverTheme.surface as SurfaceId) || "clean",
            mode: (serverTheme.mode as ThemeMode) || "light",
            customHex: serverTheme.customHex || "#4F46E5",
          }
        : readStoredTheme(me._id) ?? theme;
      setTheme(merged);
      localStorage.setItem(storageKeyOf(me._id), JSON.stringify(merged));
    }
  }, [me?._id]);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  const updateTheme = useCallback(async (patch: Partial<UiThemeConfig>, persist = true) => {
    const next: UiThemeConfig = { ...theme, ...patch };
    setTheme(next);
    applyThemeToDom(next);
    localStorage.setItem(storageKeyOf(me?._id), JSON.stringify(next));
    if (persist && me?._id) {
      setSaving(true);
      try {
        await send("/auth/theme", {
          accent: next.accent,
          surface: next.surface,
          mode: next.mode,
          ...(next.accent === "custom" && next.customHex ? { customHex: next.customHex } : {}),
        }, "PATCH");
      } catch {
        // Keep local preference active even if offline
      } finally {
        setSaving(false);
      }
    }
  }, [theme, me?._id]);

  const resetTheme = useCallback(async () => {
    await updateTheme(DEFAULT_THEME, true);
  }, [updateTheme]);

  return (
    <ThemeCtx.Provider value={{ theme, accentHex: resolveAccentHex(theme), saving, updateTheme, resetTheme }}>
      {children}
    </ThemeCtx.Provider>
  );
}

export const useTheme = () => useContext(ThemeCtx);
