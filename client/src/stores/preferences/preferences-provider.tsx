"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";

import { type StoreApi, useStore } from "zustand";

import { type FontKey, fontRegistry } from "@/lib/fonts/registry";
import {
  CONTENT_LAYOUT_VALUES,
  NAVBAR_STYLE_VALUES,
  SIDEBAR_COLLAPSIBLE_VALUES,
  SIDEBAR_VARIANT_VALUES,
} from "@/lib/preferences/layout";
import { THEME_MODE_VALUES, THEME_PRESET_VALUES } from "@/lib/preferences/theme";
import { applyThemeMode, subscribeToSystemTheme } from "@/lib/preferences/theme-utils";

import { createPreferencesStore, type PreferencesState } from "./preferences-store";

const context = createContext<StoreApi<PreferencesState> | null>(null);

const fonts = Object.keys(fontRegistry) as FontKey[];

function safe<T extends string>(raw: string | null, allowed: readonly T[]): T | undefined {
  if (!raw) return undefined;
  return allowed.includes(raw as T) ? (raw as T) : undefined;
}

function snapshot(): Partial<PreferencesState> {
  const root = document.documentElement;
  const attr = safe(root.getAttribute("data-theme-mode"), THEME_MODE_VALUES);
  const resolved = root.classList.contains("dark") ? "dark" : "light";

  return {
    themeMode: attr ?? resolved,
    resolvedThemeMode: resolved,
    themePreset: safe(root.getAttribute("data-theme-preset"), THEME_PRESET_VALUES),
    font: safe(root.getAttribute("data-font"), fonts),
    contentLayout: safe(root.getAttribute("data-content-layout"), CONTENT_LAYOUT_VALUES),
    navbarStyle: safe(root.getAttribute("data-navbar-style"), NAVBAR_STYLE_VALUES),
    sidebarVariant: safe(root.getAttribute("data-sidebar-variant"), SIDEBAR_VARIANT_VALUES),
    sidebarCollapsible: safe(root.getAttribute("data-sidebar-collapsible"), SIDEBAR_COLLAPSIBLE_VALUES),
  };
}

export const PreferencesStoreProvider = ({
  children,
  themeMode,
  themePreset,
  font,
  contentLayout,
  navbarStyle,
}: {
  children: React.ReactNode;
  themeMode: PreferencesState["themeMode"];
  themePreset: PreferencesState["themePreset"];
  font: PreferencesState["font"];
  contentLayout: PreferencesState["contentLayout"];
  navbarStyle: PreferencesState["navbarStyle"];
}) => {
  const [store] = useState<StoreApi<PreferencesState>>(() =>
    createPreferencesStore({
      themeMode,
      themePreset,
      font,
      contentLayout,
      navbarStyle,
    }),
  );

  const snap = useRef<Partial<PreferencesState> | null>(null);

  useEffect(() => {
    const state = snapshot();
    snap.current = state;

    store.setState((prev) => ({
      ...prev,
      ...state,
      isSynced: true,
    }));
  }, [store]);

  useEffect(() => {
    let unsubMedia: (() => void) | undefined;

    const apply = (mode: PreferencesState["themeMode"]) => {
      unsubMedia?.();

      const resolved = applyThemeMode(mode);
      store.setState((prev) => ({ ...prev, resolvedThemeMode: resolved }));

      if (mode === "system") {
        unsubMedia = subscribeToSystemTheme(() => {
          const next = applyThemeMode("system");
          store.setState((prev) => ({ ...prev, resolvedThemeMode: next }));
        });
      }
    };

    const initial = snap.current?.themeMode ?? store.getState().themeMode;
    apply(initial);

    const unsubStore = store.subscribe((curr, prev) => {
      if (curr.themeMode !== prev.themeMode) apply(curr.themeMode);
    });

    return () => {
      unsubMedia?.();
      unsubStore();
    };
  }, [store]);

  return <context.Provider value={store}>{children}</context.Provider>;
};

export const usePreferencesStore = <T,>(selector: (state: PreferencesState) => T): T => {
  const store = useContext(context);
  if (!store) throw new Error("Missing PreferencesStoreProvider");

  return useStore(store, selector);
};
