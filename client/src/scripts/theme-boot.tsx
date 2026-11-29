import { PREFERENCE_DEFAULTS, PREFERENCE_PERSISTENCE } from "@/lib/preferences/preferences-config";

export function ThemeBootScript() {
  const persistence = JSON.stringify({
    theme_mode: PREFERENCE_PERSISTENCE.theme_mode,
    theme_preset: PREFERENCE_PERSISTENCE.theme_preset,
    font: PREFERENCE_PERSISTENCE.font,
    content_layout: PREFERENCE_PERSISTENCE.content_layout,
    navbar_style: PREFERENCE_PERSISTENCE.navbar_style,
    sidebar_variant: PREFERENCE_PERSISTENCE.sidebar_variant,
    sidebar_collapsible: PREFERENCE_PERSISTENCE.sidebar_collapsible,
  });

  const defaults = JSON.stringify({
    theme_mode: PREFERENCE_DEFAULTS.theme_mode,
    theme_preset: PREFERENCE_DEFAULTS.theme_preset,
    font: PREFERENCE_DEFAULTS.font,
    content_layout: PREFERENCE_DEFAULTS.content_layout,
    navbar_style: PREFERENCE_DEFAULTS.navbar_style,
    sidebar_variant: PREFERENCE_DEFAULTS.sidebar_variant,
    sidebar_collapsible: PREFERENCE_DEFAULTS.sidebar_collapsible,
  });

  const code = `
    (function () {
      try {
        var root = document.documentElement;
        var PERSISTENCE = ${persistence};
        var DEFAULTS = ${defaults};

        function readCookie(name) {
          var match = document.cookie.split("; ").find(function(c) {
            return c.startsWith(name + "=");
          });
          return match ? decodeURIComponent(match.split("=")[1]) : null;
        }

        function readLocal(name) {
          try {
            return window.localStorage.getItem(name);
          } catch (e) {
            return null;
          }
        }

        function readPref(key, fallback) {
          var mode = PERSISTENCE[key];
          var value = null;

          if (mode === "localStorage") value = readLocal(key);
          if (!value && (mode === "client-cookie" || mode === "server-cookie")) value = readCookie(key);
          if (!value || typeof value !== "string") return fallback;

          return value;
        }

        var rawMode = readPref("theme_mode", DEFAULTS.theme_mode);
        var rawPreset = readPref("theme_preset", DEFAULTS.theme_preset);
        var rawFont = readPref("font", DEFAULTS.font);
        var rawLayout = readPref("content_layout", DEFAULTS.content_layout);
        var rawNavbar = readPref("navbar_style", DEFAULTS.navbar_style);
        var rawVariant = readPref("sidebar_variant", DEFAULTS.sidebar_variant);
        var rawCollapsible = readPref("sidebar_collapsible", DEFAULTS.sidebar_collapsible);

        var mode = rawMode === "dark" || rawMode === "light" || rawMode === "system" ? rawMode : DEFAULTS.theme_mode;
        var resolved =
          mode === "system" && window.matchMedia
            ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
            : mode;

        root.classList.toggle("dark", resolved === "dark");
        root.setAttribute("data-theme-mode", mode);
        root.setAttribute("data-theme-preset", rawPreset || DEFAULTS.theme_preset);
        root.setAttribute("data-font", rawFont || DEFAULTS.font);
        root.setAttribute("data-content-layout", rawLayout || DEFAULTS.content_layout);
        root.setAttribute("data-navbar-style", rawNavbar || DEFAULTS.navbar_style);
        root.setAttribute("data-sidebar-variant", rawVariant || DEFAULTS.sidebar_variant);
        root.setAttribute("data-sidebar-collapsible", rawCollapsible || DEFAULTS.sidebar_collapsible);
        root.style.colorScheme = resolved === "dark" ? "dark" : "light";
      } catch (e) {
        console.warn("ThemeBootScript error:", e);
      }
    })();
  `;

  return <script dangerouslySetInnerHTML={{ __html: code }} />;
}
