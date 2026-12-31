import { useEffect, useRef, useState } from "react";

export type AppearanceMode = "system" | "light" | "dark";
type Theme = "light" | "dark";
type Accent = "indigo" | "violet" | "blue";

export type ReadingPreferences = { accent: Accent; density: "compact" | "comfortable"; messageFont: number };

function savedReading(): ReadingPreferences {
  // The current WebView can reload with a newer selection than the native startup snapshot.
  const read = (key: keyof ReadingPreferences) => {
    const saved = window.labpilotDesktop?.reading?.[key];
    try { return localStorage.getItem("labpilot." + key) ?? saved; } catch { return saved; }
  };
  const accent = read("accent");
  const font = Number(read("messageFont"));
  return {
    accent: accent === "violet" || accent === "blue" ? accent : "indigo",
    density: read("density") === "compact" ? "compact" : "comfortable",
    messageFont: Number.isInteger(font) && font >= 12 && font <= 22 ? font : window.labpilotDesktop ? 14 : 15,
  };
}

function applyReading(preferences: ReadingPreferences) {
  const root = document.documentElement;
  root.dataset.accent = preferences.accent;
  root.dataset.density = preferences.density;
  root.style.setProperty("--message-font", preferences.messageFont + "px");
}

const darkQuery = "(prefers-color-scheme: dark)";
const themeFor = (mode: AppearanceMode): Theme => mode === "system" ? matchMedia(darkQuery).matches ? "dark" : "light" : mode;

export function initialAppearance(): AppearanceMode {
  if (window.labpilotDesktop?.appearance) return window.labpilotDesktop.appearance;
  try {
    const saved = localStorage.getItem("labpilot.appearance");
    return saved === "light" || saved === "dark" || saved === "system" ? saved : "dark";
  } catch { return "dark"; }
}

export function applyAppearance(mode: AppearanceMode): Theme {
  const theme = themeFor(mode);
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.appearance = mode;
  if (!root.dataset.accent) applyReading(savedReading());
  root.style.colorScheme = theme;
  return theme;
}

type DesktopWindow = Window & {
  webkit?: { messageHandlers?: {
    saveAppearance?: { postMessage: (mode: AppearanceMode) => Promise<boolean> };
    saveReadingPreferences?: { postMessage: (reading: ReadingPreferences) => Promise<boolean> };
  } };
};

export function useAppearance() {
  const [mode, setMode] = useState(initialAppearance);
  const [reading, setReading] = useState(savedReading);
  const currentReading = useRef(reading);
  const [readingError, setReadingError] = useState("");
  const [theme, setTheme] = useState(() => themeFor(mode));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const query = matchMedia(darkQuery);
    const change = () => setTheme(applyAppearance(mode));
    change();
    if (mode !== "system") return;
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [mode]);

  const select = async (next: AppearanceMode) => {
    if (next === mode || pending) return;
    setPending(true);
    setError("");
    try {
      if (window.labpilotDesktop) {
        const handler = (window as DesktopWindow).webkit?.messageHandlers?.saveAppearance;
        if (!handler || await handler.postMessage(next) !== true) throw new Error("Unable to save desktop appearance");
      } else localStorage.setItem("labpilot.appearance", next);
      setTheme(applyAppearance(next));
      setMode(next);
    } catch {
      setError("无法保存外观，仍使用原有设置。");
    } finally { setPending(false); }
  };
  const selectReading = async (change: Partial<ReadingPreferences>) => {
    const next = { ...currentReading.current, ...change };
    currentReading.current = next;
    setReading(next);
    applyReading(next);
    setReadingError("");
    const native = (window as DesktopWindow).webkit?.messageHandlers?.saveReadingPreferences;
    let cached = false;
    try {
      for (const [key, value] of Object.entries(next)) localStorage.setItem("labpilot." + key, String(value));
      cached = true;
    } catch { /* Native persistence works even when Web Storage is unavailable. */ }
    try {
      const saved = native ? await native.postMessage(next) : cached;
      if (!saved) throw new Error("Reading preferences not saved");
    } catch {
      if (currentReading.current === next) setReadingError("已应用到当前窗口，但未能保存阅读设置。");
    }
  };
  return { mode, theme, ...reading, pending, error, readingError, select, selectReading };
}
