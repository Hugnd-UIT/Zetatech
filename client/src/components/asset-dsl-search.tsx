"use client";

import * as React from "react";

import { SearchIcon } from "lucide-react";

import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

const fields: { name: string; desc: string; ops: { op: string; desc: string }[] }[] = [
  {
    name: "domain",
    desc: t("Domain (root domain/subdomain/service domain)"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "ip",
    desc: t("IPv4/IPv6 address"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "url",
    desc: t("Full URL (service/endpoint)"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "root_domain",
    desc: t("Root domain"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "page_title",
    desc: t("Page title (HTTP service)"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "icp",
    desc: t("ICP filing number"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "service_name",
    desc: t("Service name (non-HTTP service)"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "app_name",
    desc: t("App name"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "bundle_id",
    desc: t("App Bundle ID"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "category",
    desc: t("App category"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "app_icp",
    desc: t("App ICP filing"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "method",
    desc: t("HTTP method GET/POST/PUT/…"),
    ops: [
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "service_type",
    desc: t("Service type: http | other"),
    ops: [
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "record_type",
    desc: t("DNS record type A/CNAME/MX/…"),
    ops: [
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "technology",
    desc: t("Technology fingerprint (array field)"),
    ops: [
      { op: "=", desc: t("fuzzy match") },
      { op: "==", desc: t("exact match") },
      { op: "!=", desc: t("exclude") },
    ],
  },
  {
    name: "port",
    desc: t("Port number (integer)"),
    ops: [
      { op: "==", desc: t("equals") },
      { op: "!=", desc: t("not equals") },
      { op: ">", desc: t("greater than") },
      { op: ">=", desc: t("greater than or equal") },
      { op: "<", desc: t("less than") },
      { op: "<=", desc: t("less than or equal") },
    ],
  },
  {
    name: "status_code",
    desc: t("HTTP status code (integer)"),
    ops: [
      { op: "==", desc: t("equals") },
      { op: "!=", desc: t("not equals") },
      { op: ">", desc: t("greater than") },
      { op: ">=", desc: t("greater than or equal") },
      { op: "<", desc: t("less than") },
      { op: "<=", desc: t("less than or equal") },
    ],
  },
  { name: "company_id", desc: t("Owning company ID (integer)"), ops: [{ op: "==", desc: t("equals") }] },
  { name: "task_id", desc: t("Source task ID (integer)"), ops: [{ op: "==", desc: t("equals") }] },
];

const logic = [
  { label: "AND", desc: t("AND (both conditions must match)") },
  { label: "OR", desc: t("OR (either one matches)") },
];

interface Suggestion {
  kind: "field" | "operator" | "logic";
  label: string;
  desc: string;
  start: number;
  end: number;
  insert: string;
}

function suggest(text: string, cursor: number): Suggestion[] {
  const before = text.slice(0, cursor);
  const match = before.match(/([^\s()]*$)/);
  const token = match?.[1] ?? "";
  const start = cursor - token.length;

  if (/^[a-z_]+(==|!=|>=|<=|=|>|<)/.test(token)) return [];

  const exact = fields.find((item) => item.name === token.toLowerCase());
  if (exact) {
    return exact.ops.map(({ op, desc }) => ({
      kind: "operator",
      label: `${exact.name}${op}`,
      desc,
      start,
      end: cursor,
      insert: `${exact.name}${op}`,
    }));
  }

  const head = before.slice(0, start).trimEnd();
  const after = head.length > 0 && !/\b(AND|OR)\s*$/i.test(head) && !head.endsWith("(");

  if (/^(a|an|and|o|or)$/i.test(token) && after) {
    return logic
      .filter((item) => item.label.startsWith(token.toUpperCase()))
      .map(({ label, desc }) => ({
        kind: "logic",
        label,
        desc,
        start,
        end: cursor,
        insert: `${label} `,
      }));
  }

  if (!token && after) {
    return logic.map(({ label, desc }) => ({
      kind: "logic",
      label,
      desc,
      start: cursor,
      end: cursor,
      insert: `${label} `,
    }));
  }

  const prefix = token.toLowerCase();

  return fields
    .filter((item) => item.name.startsWith(prefix))
    .map((item) => ({
      kind: "field",
      label: item.name,
      desc: item.desc,
      start,
      end: cursor,
      insert: item.name,
    }));
}

function applySuggestion(text: string, item: Suggestion): { text: string; cursor: number } {
  const next = text.slice(0, item.start) + item.insert + text.slice(item.end);
  return { text: next, cursor: item.start + item.insert.length };
}

const styles: Record<string, string> = {
  field: "text-blue-500 dark:text-blue-400",
  operator: "text-amber-500 dark:text-amber-400",
  logic: "text-emerald-500 dark:text-emerald-400",
};

export function AssetDslSearch({
  query,
  onChange,
  loading,
  error,
  count,
}: {
  query: string;
  onChange: (value: string) => void;
  loading: boolean;
  error: string;
  count?: number;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [items, setItems] = React.useState<Suggestion[]>([]);
  const [index, setIndex] = React.useState(0);
  const [open, setOpen] = React.useState(false);

  const refresh = React.useCallback((value: string, pos: number) => {
    const next = suggest(value, pos);
    setItems(next);
    setIndex(0);
    setOpen(next.length > 0);
  }, []);

  const change = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    onChange(value);
    refresh(value, event.target.selectionStart ?? value.length);
  };

  const apply = React.useCallback(
    (item: Suggestion) => {
      const cursor = inputRef.current?.selectionStart ?? query.length;
      const adjusted: Suggestion =
        item.kind === "logic" && !query.slice(item.start, item.end)
          ? { ...item, start: cursor, end: cursor }
          : item;
      const next = applySuggestion(query, adjusted);

      onChange(next.text);

      requestAnimationFrame(() => {
        if (!inputRef.current) return;
        inputRef.current.setSelectionRange(next.cursor, next.cursor);
        inputRef.current.focus();
        refresh(next.text, next.cursor);
      });
    },
    [query, onChange, refresh],
  );

  const keyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || items.length === 0) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setIndex((prev) => Math.min(prev + 1, items.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((prev) => Math.max(prev - 1, 0));
    } else if (event.key === "Tab" || event.key === "Enter") {
      const item = items[index];
      if (item) {
        event.preventDefault();
        apply(item);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  };

  const pos = () => inputRef.current?.selectionStart ?? query.length;

  return (
    <div className="flex flex-col gap-1">
      <div className="relative max-w-lg">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          placeholder={t("DSL search: {example}", { example: "domain=example AND status_code>=400" })}
          value={query}
          onChange={change}
          onKeyDown={keyDown}
          onFocus={() => refresh(query, pos())}
          onClick={() => refresh(query, pos())}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          className="h-8 pl-8 font-mono text-xs"
        />

        {open && items.length > 0 && (
          <div className="absolute top-full left-0 z-50 mt-1 w-max min-w-full max-w-sm rounded-md border bg-popover py-1 shadow-md">
            {items.map((item, idx) => (
              <button
                type="button"
                key={idx}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 px-3 py-1.5 text-left",
                  idx === index ? "bg-accent" : "hover:bg-accent/50",
                )}
                onMouseEnter={() => setIndex(idx)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  apply(item);
                }}
              >
                <span className={cn("shrink-0 font-mono text-xs font-semibold", styles[item.kind])}>{item.label}</span>
                <span className="text-xs text-muted-foreground">{item.desc}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {query.trim() && !open && (
        <p className="pl-1 text-[11px] text-muted-foreground">
          {loading ? (
            t("Searching…")
          ) : error ? (
            <span className="text-destructive">{error}</span>
          ) : (
            t("Found {count}", { count: count ?? 0 })
          )}
        </p>
      )}
    </div>
  );
}
