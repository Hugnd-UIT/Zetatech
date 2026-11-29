"use client";

import { Monitor, Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { persistPreference } from "@/lib/preferences/preferences-storage";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";

const cycle = ["light", "dark", "system"] as const;

const labels: Record<(typeof cycle)[number], string> = {
  light: t("Light"),
  dark: t("Dark"),
  system: t("System"),
};

export function ThemeSwitcher() {
  const mode = usePreferencesStore((s) => s.themeMode);
  const setMode = usePreferencesStore((s) => s.setThemeMode);

  const toggle = () => {
    const idx = cycle.indexOf(mode);
    const next = cycle[(idx + 1) % cycle.length];

    setMode(next);
    void persistPreference("theme_mode", next);
  };

  return (
    <Button
      size="icon"
      onClick={toggle}
      aria-label={t("Current theme: {theme}. Click to cycle themes", { theme: labels[mode] ?? mode })}
    >
      <Monitor className="hidden [html[data-theme-mode=system]_&]:block" />
      <Sun className="hidden dark:block [html[data-theme-mode=system]_&]:hidden" />
      <Moon className="block dark:hidden [html[data-theme-mode=system]_&]:hidden" />
    </Button>
  );
}
