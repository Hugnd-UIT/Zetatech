export const OPENAI_COMPATIBLE_PRESET = "openai-compatible";
export const OPENAI_COMPATIBLE_BASE_PLACEHOLDER = "https://<host>/v1";
export const PUBLIC_OPENAI_HOST = "api.openai.com";

export function isCustomOpenAIBaseURL(raw: string | null | undefined): boolean {
  const text = (raw ?? "").trim();
  if (text === "") return false;

  try {
    return new URL(text).hostname.toLowerCase() !== PUBLIC_OPENAI_HOST;
  } catch {
    return true;
  }
}

export function openAICompatiblePresetSelected(
  format: string | null | undefined,
  baseURL: string | null | undefined,
): boolean {
  return format === "openai" && isCustomOpenAIBaseURL(baseURL);
}
