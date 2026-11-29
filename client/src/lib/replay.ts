export interface ParsedHeader {
  name: string;
  value: string;
}

export interface ParsedRawRequest {
  method: string;
  target: string;
  headers: ParsedHeader[];
  body: string;
  binary: boolean;
  bodyPreviewOnly: boolean;
}

const marker = /\n?…\[truncated\] @blob sha256:[0-9a-f]{64} \(len=\d+\)$/;

export function parseRawRequest(raw: string): ParsedRawRequest {
  const sep = /\r?\n\r?\n/.exec(raw);
  const head = sep ? raw.slice(0, sep.index) : raw;
  let body = sep ? raw.slice(sep.index + sep[0].length) : "";

  const [first = "", ...lines] = head.split(/\r?\n/);
  const [method = "", target = ""] = first.trim().split(/\s+/);
  const headers: ParsedHeader[] = [];

  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
  }

  const preview = marker.test(body);
  if (preview) body = body.replace(marker, "");

  return {
    method: method.toUpperCase(),
    target,
    headers,
    body,
    binary: raw.includes("\u0000"),
    bodyPreviewOnly: preview,
  };
}

const ignored = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "proxy-connection",
  "proxy-authorization",
  "keep-alive",
  "te",
  "trailer",
  "expect",
  "upgrade",
]);

export function splitReplayHeaders(headers: ParsedHeader[]): { sent: ParsedHeader[]; notSent: string[] } {
  const hop = new Set<string>();

  for (const header of headers) {
    if (header.name.trim().toLowerCase() !== "connection") continue;
    for (const token of header.value.split(",")) {
      const name = token.trim().toLowerCase();
      if (name) hop.add(name);
    }
  }

  const sent: ParsedHeader[] = [];
  const skipped: string[] = [];

  for (const header of headers) {
    const key = header.name.trim().toLowerCase();
    if (!key) continue;

    if (ignored.has(key) || hop.has(key)) {
      if (!skipped.some((item) => item.toLowerCase() === key)) skipped.push(header.name.trim());
    } else {
      sent.push({ name: header.name.trim(), value: header.value });
    }
  }

  return { sent, notSent: skipped };
}
