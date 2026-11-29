"use client";

import { Settings } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { type FontKey, fontOptions } from "@/lib/fonts/registry";
import type { ContentLayout, NavbarStyle, SidebarCollapsible, SidebarVariant } from "@/lib/preferences/layout";
import {
  applyContentLayout,
  applyFont,
  applyNavbarStyle,
  applySidebarCollapsible,
  applySidebarVariant,
} from "@/lib/preferences/layout-utils";
import { PREFERENCE_DEFAULTS } from "@/lib/preferences/preferences-config";
import { persistPreference } from "@/lib/preferences/preferences-storage";
import { THEME_PRESET_OPTIONS, type ThemeMode, type ThemePreset } from "@/lib/preferences/theme";
import { applyThemePreset } from "@/lib/preferences/theme-utils";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import { type Locale, LOCALES, locale, setLocale, t } from "@/i18n";

export function LayoutControls() {
  const mode = usePreferencesStore((s) => s.themeMode);
  const resolved = usePreferencesStore((s) => s.resolvedThemeMode);
  const setMode = usePreferencesStore((s) => s.setThemeMode);
  const preset = usePreferencesStore((s) => s.themePreset);
  const setPreset = usePreferencesStore((s) => s.setThemePreset);
  const layout = usePreferencesStore((s) => s.contentLayout);
  const setLayout = usePreferencesStore((s) => s.setContentLayout);
  const navbar = usePreferencesStore((s) => s.navbarStyle);
  const setNavbar = usePreferencesStore((s) => s.setNavbarStyle);
  const variant = usePreferencesStore((s) => s.sidebarVariant);
  const setVariant = usePreferencesStore((s) => s.setSidebarVariant);
  const collapsible = usePreferencesStore((s) => s.sidebarCollapsible);
  const setCollapsible = usePreferencesStore((s) => s.setSidebarCollapsible);
  const font = usePreferencesStore((s) => s.font);
  const setFont = usePreferencesStore((s) => s.setFont);

  const pickPreset = (v: ThemePreset) => {
    applyThemePreset(v);
    setPreset(v);
    void persistPreference("theme_preset", v);
  };

  const pickMode = (v: ThemeMode | "") => {
    if (!v) return;
    setMode(v);
    void persistPreference("theme_mode", v);
  };

  const pickLayout = (v: ContentLayout | "") => {
    if (!v) return;
    applyContentLayout(v);
    setLayout(v);
    void persistPreference("content_layout", v);
  };

  const pickNavbar = (v: NavbarStyle | "") => {
    if (!v) return;
    applyNavbarStyle(v);
    setNavbar(v);
    void persistPreference("navbar_style", v);
  };

  const pickVariant = (v: SidebarVariant | "") => {
    if (!v) return;
    setVariant(v);
    applySidebarVariant(v);
    void persistPreference("sidebar_variant", v);
  };

  const pickCollapse = (v: SidebarCollapsible | "") => {
    if (!v) return;
    setCollapsible(v);
    applySidebarCollapsible(v);
    void persistPreference("sidebar_collapsible", v);
  };

  const pickFont = (v: FontKey | "") => {
    if (!v) return;
    applyFont(v);
    setFont(v);
    void persistPreference("font", v);
  };

  const restore = () => {
    pickPreset(PREFERENCE_DEFAULTS.theme_preset);
    pickMode(PREFERENCE_DEFAULTS.theme_mode);
    pickLayout(PREFERENCE_DEFAULTS.content_layout);
    pickNavbar(PREFERENCE_DEFAULTS.navbar_style);
    pickVariant(PREFERENCE_DEFAULTS.sidebar_variant);
    pickCollapse(PREFERENCE_DEFAULTS.sidebar_collapsible);
    pickFont(PREFERENCE_DEFAULTS.font);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="icon">
          <Settings />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <div className="flex flex-col gap-5">
          <div className="space-y-1.5">
            <h4 className="font-medium text-sm leading-none">{t("Preferences")}</h4>
            <p className="text-muted-foreground text-xs">{t("Customize your dashboard layout preferences.")}</p>
          </div>
          <div className="space-y-3 **:data-[slot=toggle-group]:w-full **:data-[slot=toggle-group-item]:flex-1 **:data-[slot=toggle-group-item]:text-xs">
            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Language")}</Label>
              <ToggleGroup
                size="sm"
                spacing={0}
                variant="outline"
                type="single"
                value={locale}
                onValueChange={(v: string) => v && setLocale(v as Locale)}
              >
                {LOCALES.map((l) => (
                  <ToggleGroupItem key={l.code} value={l.code} aria-label={l.label}>
                    {l.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>

            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Theme Preset")}</Label>
              <Select value={preset} onValueChange={pickPreset}>
                <SelectTrigger size="sm" className="w-full text-xs">
                  <SelectValue placeholder={t("Preset")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {THEME_PRESET_OPTIONS.map((item) => (
                      <SelectItem key={item.value} className="text-xs" value={item.value}>
                        <span
                          className="size-2.5 rounded-full"
                          style={{
                            backgroundColor:
                              (resolved ?? "light") === "dark" ? item.primary.dark : item.primary.light,
                          }}
                        />
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Fonts")}</Label>
              <Select value={font} onValueChange={pickFont}>
                <SelectTrigger size="sm" className="w-full text-xs">
                  <SelectValue placeholder={t("Select font")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {fontOptions.map((item) => (
                      <SelectItem key={item.key} className="text-xs" value={item.key}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Theme Mode")}</Label>
              <ToggleGroup
                size="sm"
                spacing={0}
                variant="outline"
                type="single"
                value={mode}
                onValueChange={pickMode}
              >
                <ToggleGroupItem value="light" aria-label={t("Light")}>
                  {t("Light")}
                </ToggleGroupItem>
                <ToggleGroupItem value="dark" aria-label={t("Dark")}>
                  {t("Dark")}
                </ToggleGroupItem>
                <ToggleGroupItem value="system" aria-label={t("System")}>
                  {t("System")}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Page Layout")}</Label>
              <ToggleGroup
                size="sm"
                spacing={0}
                variant="outline"
                type="single"
                value={layout}
                onValueChange={pickLayout}
              >
                <ToggleGroupItem value="centered" aria-label={t("Centered")}>
                  {t("Centered")}
                </ToggleGroupItem>
                <ToggleGroupItem value="full-width" aria-label={t("Full Width")}>
                  {t("Full Width")}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Navbar Behavior")}</Label>
              <ToggleGroup
                size="sm"
                spacing={0}
                variant="outline"
                type="single"
                value={navbar}
                onValueChange={pickNavbar}
              >
                <ToggleGroupItem value="sticky" aria-label={t("Sticky")}>
                  {t("Sticky")}
                </ToggleGroupItem>
                <ToggleGroupItem value="scroll" aria-label={t("Scroll")}>
                  {t("Scroll")}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Sidebar Style")}</Label>
              <ToggleGroup
                size="sm"
                spacing={0}
                variant="outline"
                type="single"
                value={variant}
                onValueChange={pickVariant}
              >
                <ToggleGroupItem value="inset" aria-label={t("Inset")}>
                  {t("Inset")}
                </ToggleGroupItem>
                <ToggleGroupItem value="sidebar" aria-label={t("Sidebar")}>
                  {t("Sidebar")}
                </ToggleGroupItem>
                <ToggleGroupItem value="floating" aria-label={t("Floating")}>
                  {t("Floating")}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div className="space-y-1">
              <Label className="font-medium text-xs">{t("Sidebar Collapse Mode")}</Label>
              <ToggleGroup
                size="sm"
                spacing={0}
                variant="outline"
                type="single"
                value={collapsible}
                onValueChange={pickCollapse}
              >
                <ToggleGroupItem value="icon" aria-label={t("Icon")}>
                  {t("Icon")}
                </ToggleGroupItem>
                <ToggleGroupItem value="offcanvas" aria-label={t("OffCanvas")}>
                  {t("OffCanvas")}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <Button type="button" size="sm" variant="outline" className="w-full text-xs" onClick={restore}>
              {t("Restore Defaults")}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
