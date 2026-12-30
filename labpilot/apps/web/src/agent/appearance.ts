import { useEffect, useState } from "react";

export type AppearanceMode = "system" | "light" | "dark";
type Theme = "light" | "dark";
type Accent = "indigo" | "violet" | "blue";

function savedAccent(): Accent {
  try {
    const value = localStorage.getItem("labpilot.accent");
    return value === "violet" || value === "blue" ? value : "indigo";
  } catch { return "indigo"; }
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
  root.dataset.accent ??= savedAccent();
  root.style.colorScheme = theme;
  return theme;
}

type DesktopWindow = Window & {
  webkit?: { messageHandlers?: { saveAppearance?: { postMessage: (mode: AppearanceMode) => Promise<boolean> } } };
};

export function useAppearance() {
  const [mode, setMode] = useState(initialAppearance);
  const [accent, setAccent] = useState(savedAccent);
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
  const selectAccent = (next: Accent) => {
    document.documentElement.dataset.accent = next;
    setAccent(next);
    try { localStorage.setItem("labpilot.accent", next); }
    catch { /* The current window can still use the selection. */ }
  };
  return { mode, theme, accent, pending, error, select, selectAccent };
}
