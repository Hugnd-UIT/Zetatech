export function httpHref(raw: string | undefined | null): string | undefined {
  const text = (raw ?? "").trim();
  if (!text) return undefined;

  try {
    const url = new URL(text);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.href;
    }
  } catch {}

  return undefined;
}
