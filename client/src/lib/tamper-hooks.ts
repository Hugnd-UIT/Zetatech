import { parseRawRequest } from "./replay";
import type { TamperDryRunIO, TamperHookHeaderMatcher, TamperHookMatchers, TamperTraceLine } from "./types";

export const DEFAULT_REQUEST_HOOK_SOURCE = `package hook

func OnRequest(req *Request) error {
\treq.SetHeader("X-Zetatech-Hook", "1")
\treturn nil
}
`;

export const DEFAULT_RESPONSE_HOOK_SOURCE = `package hook

func OnResponse(req *Request, resp *Response) error {
\tresp.SetHeader("X-Zetatech-Hook", "1")
\treturn nil
}
`;

const marker = /\n?…\[truncated\] @blob sha256:[0-9a-f]{64} \(len=\d+\)$/;

export interface ParsedRawResponse {
  status: number;
  headers: Record<string, string[]>;
  body: string;
  binary: boolean;
  bodyPreviewOnly: boolean;
}

export function parseRawResponse(raw: string): ParsedRawResponse {
  if (!raw.trim()) {
    return { status: 200, headers: {}, body: "", binary: false, bodyPreviewOnly: false };
  }

  const sep = /\r?\n\r?\n/.exec(raw);
  const head = sep ? raw.slice(0, sep.index) : raw;
  let body = sep ? raw.slice(sep.index + sep[0].length) : "";

  const [first = "", ...lines] = head.split(/\r?\n/);
  const match = /^HTTP\/\S+\s+(\d{3})\b/i.exec(first.trim());
  const status = match ? Number.parseInt(match[1], 10) : 200;
  const headers: Record<string, string[]> = {};

  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!name) continue;
    if (!headers[name]) headers[name] = [];
    headers[name].push(value);
  }

  const preview = marker.test(body);
  if (preview) body = body.replace(marker, "");

  return {
    status,
    headers,
    body,
    binary: raw.includes("\u0000"),
    bodyPreviewOnly: preview,
  };
}

export interface ExchangeDryRunConversion {
  io: TamperDryRunIO;
  reqBinary: boolean;
  respBinary: boolean;
  reqPreviewOnly: boolean;
  respPreviewOnly: boolean;
}

export function exchangeDetailToDryRunIO(
  detail: { req: string; resp: string },
  fallbackUrl?: string,
): ExchangeDryRunConversion {
  const req = parseRawRequest(detail.req || "");
  const resp = parseRawResponse(detail.resp || "");

  const headers: Record<string, string[]> = {};
  let hostHeader = "";

  for (const header of req.headers) {
    if (!header.name) continue;
    if (header.name.toLowerCase() === "host") {
      if (!hostHeader) hostHeader = header.value;
      continue;
    }
    if (!headers[header.name]) headers[header.name] = [];
    headers[header.name].push(header.value);
  }

  let url = fallbackUrl?.trim() || "";
  if (!url) {
    const target = req.target || "/";
    if (/^https?:\/\//i.test(target)) {
      url = target;
    } else {
      const host = hostHeader || "example.test";
      const path = target.startsWith("/") ? target : `/${target}`;
      url = `https://${host}${path}`;
    }
  }

  return {
    io: {
      request: {
        method: req.method || "GET",
        url,
        headers,
        body: req.body,
      },
      response: {
        status: resp.status || 200,
        headers: resp.headers,
        body: resp.body,
      },
    },
    reqBinary: req.binary,
    respBinary: resp.binary,
    reqPreviewOnly: req.bodyPreviewOnly,
    respPreviewOnly: resp.bodyPreviewOnly,
  };
}

export function parseHeaderLines(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!name) continue;
    if (!out[name]) out[name] = [];
    out[name].push(value);
  }

  return out;
}

export function formatHeaderLines(headers?: Record<string, string[]> | null): string {
  if (!headers) return "";

  const lines: string[] = [];
  for (const name of Object.keys(headers).sort()) {
    for (const value of headers[name] ?? []) {
      lines.push(`${name}: ${value}`);
    }
  }

  return lines.join("\n");
}

export function parseHeaderMatcherLines(text: string): TamperHookHeaderMatcher[] {
  const out: TamperHookHeaderMatcher[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) {
      out.push({ name: line });
      continue;
    }
    const name = line.slice(0, colon).trim();
    const regex = line.slice(colon + 1).trim();
    if (!name) continue;
    out.push(regex ? { name, value_regex: regex } : { name });
  }

  return out;
}

export function formatHeaderMatcherLines(matchers?: TamperHookHeaderMatcher[]): string {
  if (!matchers?.length) return "";
  return matchers.map((item) => (item.value_regex ? `${item.name}: ${item.value_regex}` : item.name)).join("\n");
}

export function parseCsvList(text: string, upper = false): string[] {
  return text
    .split(",")
    .map((item) => (upper ? item.trim().toUpperCase() : item.trim()))
    .filter(Boolean);
}

export function buildMatchers(fields: {
  methods: string;
  host: string;
  urlRegex: string;
  headers: string;
  bodyRegex: string;
  status: string;
  respHeaders: string;
  respBodyRegex: string;
  phase: "request" | "response";
}): TamperHookMatchers {
  const out: TamperHookMatchers = {};
  const methods = parseCsvList(fields.methods, true);

  if (methods.length) out.methods = methods;
  if (fields.host.trim()) out.host = fields.host.trim();
  if (fields.urlRegex.trim()) out.url_regex = fields.urlRegex.trim();

  const headers = parseHeaderMatcherLines(fields.headers);
  if (headers.length) out.headers = headers;
  if (fields.bodyRegex.trim()) out.body_regex = fields.bodyRegex.trim();

  if (fields.phase === "response") {
    const status = parseCsvList(fields.status, false);
    if (status.length) out.status = status;

    const respHeaders = parseHeaderMatcherLines(fields.respHeaders);
    if (respHeaders.length) out.resp_headers = respHeaders;
    if (fields.respBodyRegex.trim()) out.resp_body_regex = fields.respBodyRegex.trim();
  }

  return out;
}

export function decodeTraceAfter(after: string | null | undefined): string | null {
  if (after === null || after === undefined) return null;
  if (after === "") return "";

  try {
    const binary = atob(after);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return after;
  }
}

export function isTraceLineMasked(line: TamperTraceLine): boolean {
  const hmac = (hash: string) => /^[0-9a-f]{32}$/i.test(hash);
  if (hmac(line.BeforeHash) || hmac(line.AfterHash)) return true;
  return line.Outcome === "applied" && line.After === null;
}
