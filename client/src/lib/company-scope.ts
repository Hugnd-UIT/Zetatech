import { t } from "@/i18n";
import type { CompanyScopeKind, CompanyScopeRule } from "@/lib/types";

export const MAX_COMPANY_SCOPE_VALUE_LENGTH = 1024;

export type CompanyScopeTextIssue = {
  line: number;
  rule?: CompanyScopeRule;
  error?: string;
};

export type ParsedCompanyScopeText = {
  rules: CompanyScopeRule[];
  errors: Array<{ line: number; error: string }>;
};

export const COMPANY_SCOPE_KINDS = new Set<CompanyScopeKind>(["domain", "ip", "cidr", "icp", "keyword"]);

export function isCompanyScopeKind(value: unknown): value is CompanyScopeKind {
  return typeof value === "string" && COMPANY_SCOPE_KINDS.has(value as CompanyScopeKind);
}

function ipv4(value: string): boolean {
  const parts = value.split(".");
  return (
    parts.length === 4 && parts.every((part) => (part === "0" || /^[1-9]\d{0,2}$/.test(part)) && Number(part) <= 255)
  );
}

function ipv6(value: string): boolean {
  if (!value.includes(":") || /[^0-9a-f:.]/i.test(value) || value.includes(":::")) return false;

  const halves = value.split("::");
  if (halves.length > 2) return false;

  const count = (half: string): number | null => {
    if (!half) return 0;
    const segments = half.split(":");
    let total = 0;

    for (const [index, segment] of segments.entries()) {
      if (segment.includes(".")) {
        if (index !== segments.length - 1 || !ipv4(segment)) return null;
        total += 2;
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(segment)) return null;
        total++;
      }
    }

    return total;
  };

  const left = count(halves[0]);
  const right = count(halves[1] ?? "");
  if (left === null || right === null) return false;

  return halves.length === 2 ? left + right < 8 : left === 8;
}

function version(value: string): 4 | 6 | null {
  if (ipv4(value)) return 4;
  if (ipv6(value)) return 6;
  return null;
}

function ipLike(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.includes("://") || /\s/.test(trimmed)) return false;

  if ((trimmed.match(/:/g) ?? []).length >= 2) {
    const parts = trimmed.split(":");
    let valid = 0;

    for (const part of parts) {
      if (!part) {
        if (valid > 0 || trimmed.startsWith("::")) return true;
        continue;
      }
      if (part.length > 4 || !/^[0-9a-f]+$/i.test(part)) return false;
      valid++;
      if (valid >= 2) return true;
    }

    return false;
  }

  return trimmed.includes(".") && /^[0-9.]+$/.test(trimmed);
}

function host(value: string): string | null {
  try {
    let candidate = value;
    if (value.startsWith("//")) candidate = `http:${value}`;
    else if (!value.includes("://")) candidate = `http://${value}`;

    const url = new URL(candidate);
    const name = url.hostname
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")
      .toLowerCase();

    if (name.startsWith("*.")) {
      const domain = name.slice(2);
      return version(domain) === null ? domain : null;
    }

    return name || null;
  } catch {
    return null;
  }
}

export function companyScopeRuleError(rule: CompanyScopeRule): string {
  const value = rule.value.trim();
  if (!value) return t("Please enter a scope value");

  if (Array.from(value).length > MAX_COMPANY_SCOPE_VALUE_LENGTH) {
    return t("At most {count} characters", { count: MAX_COMPANY_SCOPE_VALUE_LENGTH });
  }

  if (rule.kind === "domain") {
    if (/\s/.test(value)) return t("Enter a valid domain or URL without spaces");
    const name = host(value);
    if (!name || version(name) !== null) return t("Enter a valid domain or URL");

    const labels = name.split(".");
    if (
      name.length > 253 ||
      labels.length < 2 ||
      labels.some(
        (label) =>
          !label || label.length > 63 || label.startsWith("-") || label.endsWith("-") || !/^[a-z0-9-]+$/i.test(label),
      )
    ) {
      return t("Enter a valid domain or URL");
    }
  }

  if (rule.kind === "ip" && version(value) === null) return t("Enter a valid IP");

  if (rule.kind === "cidr") {
    const separator = value.lastIndexOf("/");
    if (separator <= 0) return t("Enter a valid CIDR network");

    const address = value.slice(0, separator);
    const prefixRaw = value.slice(separator + 1);
    const ver = version(address);

    if (ver === null || !/^\d+$/.test(prefixRaw)) return t("Enter a valid CIDR network");

    const prefix = Number(prefixRaw);
    if (ver === 4 && (prefix < 16 || prefix > 32)) return t("IPv4 prefix must be between /16 and /32");
    if (ver === 6 && (prefix < 32 || prefix > 128)) return t("IPv6 prefix must be between /32 and /128");
  }

  return "";
}

export function classifyCompanyScopeLine(
  raw: string,
  line: number,
  preserved?: CompanyScopeRule,
): CompanyScopeTextIssue {
  const value = raw.trim();

  if (Array.from(value).length > MAX_COMPANY_SCOPE_VALUE_LENGTH) {
    return { line, error: t("At most {count} characters", { count: MAX_COMPANY_SCOPE_VALUE_LENGTH }) };
  }

  if (preserved) {
    const rule = { kind: preserved.kind, value };
    const error = companyScopeRuleError(rule);
    return error ? { line, error } : { line, rule };
  }

  const separator = value.lastIndexOf("/");
  if (separator > 0 && (version(value.slice(0, separator)) !== null || ipLike(value.slice(0, separator)))) {
    const rule: CompanyScopeRule = { kind: "cidr", value };
    const error = companyScopeRuleError(rule);
    return error ? { line, error } : { line, rule };
  }

  if (version(value) !== null) return { line, rule: { kind: "ip", value } };
  if (ipLike(value)) return { line, error: t("Enter a valid IP") };

  const domainLike = value.includes("://") || (!/\s/.test(value) && value.includes("."));
  if (domainLike) {
    const name = host(value);
    if (name && version(name) !== null) return { line, rule: { kind: "ip", value: name } };

    const rule: CompanyScopeRule = { kind: "domain", value };
    const error = companyScopeRuleError(rule);
    return error ? { line, error } : { line, rule };
  }

  if (/icp|filing/i.test(value)) return { line, rule: { kind: "icp", value } };
  return { line, rule: { kind: "keyword", value } };
}

export function parseCompanyScopeText(
  value: string,
  options: { preservedRules?: CompanyScopeRule[] } = {},
): ParsedCompanyScopeText {
  const rows = value
    .split(/\r?\n/)
    .map((raw, index) => ({ raw, line: index + 1 }))
    .filter(({ raw }) => raw.trim());

  const preserved = new Map<string, CompanyScopeRule[]>();
  for (const rule of options.preservedRules ?? []) {
    const key = rule.value.trim();
    preserved.set(key, [...(preserved.get(key) ?? []), rule]);
  }

  const issues = rows.map(({ raw, line }) => {
    const queue = preserved.get(raw.trim());
    return classifyCompanyScopeLine(raw, line, queue?.shift());
  });

  return {
    rules: issues.flatMap((item) => (item.rule ? [item.rule] : [])),
    errors: issues.flatMap((item) => (item.error ? [{ line: item.line, error: item.error }] : [])),
  };
}

export function normalizeCompanyScopeValue(rule: CompanyScopeRule): string {
  const value = rule.value.trim();

  if (rule.kind === "domain") return host(value) ?? value.toLowerCase();
  if (rule.kind === "icp") return value.toLowerCase().replace(/\s/gu, "");
  if (rule.kind === "keyword") return value.toLowerCase().split(/\s+/u).filter(Boolean).join(" ");

  return value.toLowerCase();
}
