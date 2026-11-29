import tr from "./locales/tr.json";
import zhCN from "./locales/zh-CN.json";
import vi from "./locales/vi.json";

export type Locale = "tr" | "en" | "zh-CN" | "vi";

export const DEFAULT_LOCALE: Locale = "en";

export const LOCALES: { code: Locale; label: string }[] = [
  { code: "tr", label: "Türkçe" },
  { code: "en", label: "English" },
  { code: "zh-CN", label: "简体中文" },
  { code: "vi", label: "Tiếng Việt" },
];

const key = "zetatech.locale";

const dicts: Record<Locale, Record<string, string>> = {
  tr: tr as Record<string, string>,
  en: {},
  "zh-CN": zhCN as Record<string, string>,
  vi: vi as Record<string, string>,
};

const tags: Record<Locale, string> = {
  tr: "tr-TR",
  en: "en-US",
  "zh-CN": "zh-CN",
  vi: "vi-VN",
};

function detect(): Locale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;

  try {
    const saved = window.localStorage.getItem(key);
    const match = LOCALES.find((item) => item.code === saved);
    if (match) return match.code;
  } catch {}

  for (const lang of window.navigator.languages ?? [window.navigator.language]) {
    const tag = lang?.toLowerCase();
    const base = tag?.split("-")[0];
    const match =
      LOCALES.find((item) => item.code.toLowerCase() === tag) ??
      LOCALES.find((item) => item.code.toLowerCase().split("-")[0] === base);
    if (match) return match.code;
  }

  return DEFAULT_LOCALE;
}

export const locale: Locale = detect();

if (typeof document !== "undefined") document.documentElement.lang = locale;

export const intlLocale = tags[locale];

const dict = dicts[locale];

export type TVars = Record<string, string | number>;

export function t(text: string, vars?: TVars): string {
  const value = Object.prototype.hasOwnProperty.call(dict, text) ? dict[text] : text;
  if (!vars) return value;

  return value.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

export function setLocale(next: Locale) {
  if (next === locale) return;

  try {
    window.localStorage.setItem(key, next);
  } catch {}

  window.location.reload();
}
