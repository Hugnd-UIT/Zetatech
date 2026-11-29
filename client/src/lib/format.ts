import { intlLocale } from "@/i18n";

const units = ["B", "KB", "MB", "GB"] as const;

export function formatBytes(bytes: number | null | undefined, { empty = "0 B" }: { empty?: string } = {}): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return empty;

  let value = bytes;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }

  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

export function formatTokens(count: number): string {
  const trim = (value: number) => value.toFixed(1).replace(/\.0$/, "");

  if (count >= 999_950) return `${trim(count / 1_000_000)}M`;
  if (count >= 1000) return `${trim(count / 1000)}k`;

  return String(count);
}

export function formatDurationMs(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;

  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m${String(sec % 60).padStart(2, "0")}s`;

  const hour = Math.floor(min / 60);
  return `${hour}h${String(min % 60).padStart(2, "0")}m`;
}

export function formatShortDateTime(
  value: string | number | null | undefined,
  { seconds = true, year = false, empty = "" }: { seconds?: boolean; year?: boolean; empty?: string } = {},
): string {
  if (value == null || value === "") return empty;

  return new Date(value).toLocaleString(intlLocale, {
    ...(year ? { year: "2-digit" as const } : {}),
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" as const } : {}),
  });
}
