"use client";

import * as React from "react";

import { CheckIcon, CopyIcon, WrapTextIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { httpStatusTone } from "@/lib/status";
import { cn, copyText } from "@/lib/utils";
import { t } from "@/i18n";

function StartLine({ line }: { line: string }) {
  const response = /^(HTTP\/\S+)(\s+)(\d{3})(.*)$/.exec(line);
  if (response) {
    return (
      <>
        <span className="text-muted-foreground">{response[1]}</span>
        {response[2]}
        <span className={httpStatusTone(Number(response[3]))}>{response[3]}</span>
        {response[4]}
      </>
    );
  }

  const request = /^([A-Z]+)(\s+)(\S+)(\s+)(HTTP\/\S+)$/.exec(line);
  if (request) {
    return (
      <>
        <span className="font-semibold text-primary">{request[1]}</span>
        {request[2]}
        <span className="text-chart-2">{request[3]}</span>
        {request[4]}
        <span className="text-muted-foreground">{request[5]}</span>
      </>
    );
  }

  return line;
}

function HeaderLine({ line }: { line: string }) {
  const sep = line.indexOf(":");
  if (sep <= 0) return line;

  return (
    <>
      <span className="text-primary">{line.slice(0, sep)}</span>
      <span className="text-muted-foreground">:</span>
      <span className="text-chart-2">{line.slice(sep + 1)}</span>
    </>
  );
}

function JsonBody({ body }: { body: string }) {
  const parts: React.ReactNode[] = [];
  const tokens = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let cursor = 0;

  for (const match of body.matchAll(tokens)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push(body.slice(cursor, index));

    let style = "text-chart-4";
    if (match[1]) style = match[2] ? "text-primary" : "text-chart-2";
    else if (match[3]) style = "text-chart-3";

    parts.push(
      <span key={`${index}-${match[0].length}`} className={style}>
        {match[0]}
      </span>,
    );

    cursor = index + match[0].length;
  }

  if (cursor < body.length) parts.push(body.slice(cursor));
  return parts;
}

function MarkupBody({ body }: { body: string }) {
  const parts: React.ReactNode[] = [];
  const tags = /<\/?[A-Za-z][^>]*>|<!--[\s\S]*?-->/g;
  let cursor = 0;

  for (const match of body.matchAll(tags)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push(body.slice(cursor, index));

    parts.push(
      <span key={`${index}-${match[0].length}`} className="text-primary">
        {match[0]}
      </span>,
    );

    cursor = index + match[0].length;
  }

  if (cursor < body.length) parts.push(body.slice(cursor));
  return parts;
}

type Format = "json" | "markup" | "plain";

function detect(body: string): Format {
  const trimmed = body.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
  if (trimmed.startsWith("<")) return "markup";
  return "plain";
}

function HighlightedBody({ body, format }: { body: string; format: Format }) {
  if (format === "json") return <JsonBody body={body} />;
  if (format === "markup") return <MarkupBody body={body} />;
  return body;
}

export function HttpCodeBlock({ raw }: { raw: string }) {
  const [wrap, setWrap] = React.useState(true);
  const [copied, setCopied] = React.useState(false);

  const value = raw || t("(empty)");
  const lines = value.replaceAll("\r\n", "\n").split("\n");
  const sep = lines.indexOf("");
  const body = sep >= 0 ? lines.slice(sep + 1).join("\n") : "";
  const format = detect(body);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    const ok = await copyText(value);
    if (ok) {
      setCopied(true);
      return;
    }
    toast.error(t("Copy failed; use Ctrl/Cmd+A then copy"));
  };

  const render = (line: string, index: number) => {
    if (index === 0) return <StartLine line={line} />;
    if (sep < 0 || index < sep) return <HeaderLine line={line} />;
    if (index === sep) return null;
    return <HighlightedBody body={line} format={format} />;
  };

  return (
    <div className="relative mx-3 my-4 overflow-hidden rounded-md border bg-background shadow-xs">
      <div className="absolute top-2 right-2 flex items-center gap-0.5 rounded-md border bg-background/95 p-0.5 shadow-xs">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={wrap ? t("Disable word wrap") : t("Enable word wrap")}
              aria-pressed={wrap}
              onClick={() => setWrap((current) => !current)}
            >
              <WrapTextIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{wrap ? t("Disable word wrap") : t("Enable word wrap")}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={copied ? t("Message copied") : t("Copy message")}
              onClick={() => void copy()}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{copied ? t("Copied") : t("Copy message")}</TooltipContent>
        </Tooltip>
      </div>

      <div
        role="textbox"
        aria-label={t("HTTP message code")}
        aria-multiline="true"
        aria-readonly="true"
        tabIndex={0}
        className="max-h-[calc(100vh-15rem)] min-w-0 overflow-auto bg-background py-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onKeyDown={(event) => {
          if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "a") return;
          event.preventDefault();

          const selection = window.getSelection();
          if (!selection) return;

          const range = document.createRange();
          range.selectNodeContents(event.currentTarget);
          selection.removeAllRanges();
          selection.addRange(range);
        }}
      >
        {lines.map((line, index) => (
          <div
            key={`${index}-${line}`}
            data-line={index + 1}
            className="grid min-w-0 grid-cols-[1.5rem_minmax(0,1fr)] leading-relaxed before:sticky before:left-0 before:self-stretch before:border-r before:bg-muted/20 before:px-1 before:text-right before:text-muted-foreground/60 before:content-[attr(data-line)]"
          >
            <code
              className={cn(
                "min-h-[1lh] min-w-0 pr-16 pl-1.5 [tab-size:4]",
                wrap ? "break-words whitespace-pre-wrap" : "whitespace-pre",
              )}
            >
              {render(line, index)}
            </code>
          </div>
        ))}
      </div>
    </div>
  );
}
