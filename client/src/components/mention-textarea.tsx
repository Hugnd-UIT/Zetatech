"use client";

import * as React from "react";

import { AtSignIcon, ChevronRightIcon, Loader2Icon, XIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { InputGroupTextarea } from "@/components/ui/input-group";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import {
  activeMention,
  type ChatMention,
  mentionKinds,
  mentionSearch,
  mentionToken,
  selectedMentions,
} from "@/lib/chat-mentions";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

type Props = Omit<React.ComponentProps<"textarea">, "value" | "onChange" | "ref"> & {
  value: string;
  onValueChange: (value: string) => void;
  inputGroup?: boolean;
};

export function MentionTextarea({ value, onValueChange, onKeyDown, className, inputGroup, disabled, ...props }: Props) {
  const area = React.useRef<HTMLTextAreaElement>(null);
  const composing = React.useRef(false);
  const pending = React.useRef<number | null>(null);
  const request = React.useRef<{ key: string; controller: AbortController; loadingMore: boolean } | null>(null);

  const [cursor, setCursor] = React.useState<number | null>(null);
  const [dismissed, setDismissed] = React.useState(false);
  const [index, setIndex] = React.useState(0);
  const [result, setResult] = React.useState<{
    key: string;
    items: ChatMention[];
    next_cursor?: string;
    error?: string;
    loadingMore?: boolean;
    pageError?: string;
  } | null>(null);

  const listId = React.useId();
  const active = cursor === null ? null : activeMention(value, cursor);
  const search = mentionSearch(active?.query ?? "");
  const open = !!active && !dismissed && !disabled;
  const categories = search.categories;
  const key = open && !categories.length ? `${search.kind}:${search.query}` : "";
  const loading = !!key && result?.key !== key;
  const items = result?.key === key ? result.items : [];
  const error = result?.key === key ? result.error : undefined;
  const nextCursor = result?.key === key ? result.next_cursor : undefined;
  const loadingMore = result?.key === key && result.loadingMore;
  const pageError = result?.key === key ? result.pageError : undefined;
  const count = categories.length || items.length;
  const selected = selectedMentions(value);

  React.useEffect(() => {
    if (!key) return;

    setResult(null);
    const controller = new AbortController();
    request.current = { key, controller, loadingMore: false };

    const timer = setTimeout(() => {
      api.chatMentions(search.kind, search.query, controller.signal).then(
        (page) => {
          if (!controller.signal.aborted) setResult({ key, ...page });
        },
        (err: Error) => {
          if (!controller.signal.aborted) setResult({ key, items: [], error: err.message });
        },
      );
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, search.kind, search.query]);

  function more() {
    const session = request.current;
    if (
      !nextCursor ||
      !session ||
      session.key !== key ||
      session.controller.signal.aborted ||
      session.loadingMore
    ) {
      return;
    }

    session.loadingMore = true;
    setResult((current) =>
      current?.key === key ? { ...current, loadingMore: true, pageError: undefined } : current,
    );

    api
      .chatMentions(search.kind, search.query, session.controller.signal, nextCursor)
      .then(
        (page) => {
          if (session.controller.signal.aborted) return;
          setResult((current) => {
            if (current?.key !== session.key) return current;
            const seen = new Set(current.items.map((item) => `${item.kind}:${item.id}`));
            return {
              ...current,
              items: [...current.items, ...page.items.filter((item) => !seen.has(`${item.kind}:${item.id}`))],
              next_cursor: page.next_cursor,
              loadingMore: false,
            };
          });
        },
        (err: Error) => {
          if (!session.controller.signal.aborted) {
            setResult((current) =>
              current?.key === session.key ? { ...current, loadingMore: false, pageError: err.message } : current,
            );
          }
        },
      )
      .finally(() => {
        session.loadingMore = false;
      });
  }

  React.useEffect(() => {
    if (open) document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index, listId, open]);

  React.useEffect(() => {
    if (open && pending.current !== null && pending.current < count) {
      document.getElementById(`${listId}-${pending.current}`)?.scrollIntoView({ block: "nearest" });
      pending.current = null;
    }
  }, [count, listId, open]);

  function replace(text: string, close: boolean) {
    if (!active) return;

    const next = value.slice(0, active.start) + text + value.slice(active.end);
    const caret = active.start + text.length;

    onValueChange(next);
    setCursor(caret);
    setDismissed(close);
    setIndex(0);

    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(caret, caret);
    });
  }

  function choose(pos: number) {
    if (categories[pos]) replace(`@${categories[pos].label} `, false);
    else if (items[pos]) replace(`${mentionToken(items[pos])} `, true);
  }

  function keyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (open) {
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(true);
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (event.key === "ArrowDown" && count && index >= count - 1 && nextCursor) {
          pending.current = count;
          setIndex(count);
          more();
          return;
        }
        if (count) setIndex((prev) => (prev + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
        return;
      }

      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === "Tab" && (loading || !count)) {
          setDismissed(true);
          return;
        }
        event.preventDefault();
        if (!loading && count) choose(Math.min(index, count - 1));
        return;
      }
    }

    onKeyDown?.(event);
  }

  const Control = inputGroup ? InputGroupTextarea : Textarea;

  return (
    <div className="min-w-0 flex-1 self-stretch">
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) setDismissed(true);
        }}
      >
        <PopoverAnchor asChild>
          <div>
            <Control
              {...props}
              ref={area}
              value={value}
              disabled={disabled}
              className={className}
              aria-label={props["aria-label"] ?? t("Message, type @ to reference records")}
              aria-autocomplete="list"
              aria-controls={open ? listId : undefined}
              aria-expanded={open}
              aria-activedescendant={open && count ? `${listId}-${Math.min(index, count - 1)}` : undefined}
              onChange={(event) => {
                pending.current = null;
                onValueChange(event.target.value);
                setCursor(event.target.selectionStart);
                setDismissed(false);
                setIndex(0);
              }}
              onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={keyDown}
            />
          </div>
        </PopoverAnchor>

        <PopoverContent
          side="top"
          align="start"
          className="w-[min(28rem,calc(100vw-2rem))] gap-1 p-1.5"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target === area.current) event.preventDefault();
          }}
          aria-label={t("Choose a reference record")}
        >
          <div className="flex items-center justify-between px-2 py-1 text-muted-foreground text-xs">
            <span>
              {categories.length
                ? t("Choose a reference type")
                : t("Search {kind}", {
                    kind: mentionKinds.find((item) => item.kind === search.kind)?.label ?? t("all records"),
                  })}
            </span>
            <span>{t("↑↓ Select · Enter Confirm · Esc Close")}</span>
          </div>

          <div
            id={listId}
            role="listbox"
            aria-label={t("Reference candidates")}
            className="max-h-60 overflow-y-auto"
            onScroll={(event) => {
              const list = event.currentTarget;
              if (list.scrollHeight - list.scrollTop - list.clientHeight < 64) more();
            }}
          >
            {categories.map((kind, idx) => (
              <button
                key={kind.kind}
                id={`${listId}-${idx}`}
                type="button"
                role="option"
                aria-selected={index === idx}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent",
                  index === idx && "bg-accent",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(idx)}
              >
                <AtSignIcon className="size-4 text-muted-foreground" />
                <span>{kind.label}</span>
                <ChevronRightIcon className="ml-auto size-4 text-muted-foreground" />
              </button>
            ))}

            {!categories.length && loading && (
              <div role="status" className="flex items-center gap-2 p-3 text-muted-foreground text-sm">
                <Loader2Icon className="size-4 animate-spin" />
                {t("Searching…")}
              </div>
            )}

            {!categories.length && !loading && error && (
              <div role="alert" className="p-3 text-destructive text-sm">
                {t("Search failed: {error}. Please retype and try again.", { error })}
              </div>
            )}

            {!categories.length && !loading && !error && !items.length && (
              <div role="status" className="p-3 text-muted-foreground text-sm">
                {t("No matching records; try a different name, address, or ID")}
              </div>
            )}

            {items.map((item, idx) => (
              <button
                key={`${item.kind}:${item.id}`}
                id={`${listId}-${idx}`}
                type="button"
                role="option"
                aria-selected={index === idx}
                className={cn(
                  "flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent",
                  index === idx && "bg-accent",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(idx)}
              >
                <span className="flex w-full items-center gap-2">
                  <Badge variant="outline">{mentionKinds.find((kind) => kind.kind === item.kind)?.label}</Badge>
                  <span className="truncate text-sm">{item.label}</span>
                  <span className="ml-auto shrink-0 text-muted-foreground text-xs">#{item.id}</span>
                </span>
                <span className="w-full truncate text-muted-foreground text-xs">{item.description}</span>
              </button>
            ))}
          </div>

          {!categories.length && (
            <p className="px-2 py-1 text-muted-foreground text-xs">
              {loadingMore && <span role="status">{t("Loading more…")}</span>}
              {!loadingMore && nextCursor && (
                <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={more}>
                  {pageError
                    ? t("Failed to load, click to retry")
                    : t("Showing {count}, scroll down for more", { count: items.length })}
                </button>
              )}
              {!loadingMore && !nextCursor && !loading && !error && items.length > 0 && t("All {count} shown", { count: items.length })}
              {!loadingMore &&
                !nextCursor &&
                (loading || !!error || items.length === 0) &&
                t("Type a name, address, or ID to search records")}
            </p>
          )}
        </PopoverContent>
      </Popover>

      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 px-1 pt-1">
          {selected.map((item) => (
            <Badge key={item.start} variant="secondary" className="max-w-full gap-1">
              <span className="max-w-64 truncate" title={item.label}>
                {item.label}
              </span>
              <button
                type="button"
                disabled={disabled}
                aria-label={t("Remove reference {label}", { label: item.label })}
                onClick={() => {
                  onValueChange(value.slice(0, item.start) + value.slice(item.start + item.token.length));
                  setCursor(null);
                }}
              >
                <XIcon className="size-3" />
              </button>
            </Badge>
          ))}
          <span className="text-muted-foreground text-xs">{t("Latest details read on send · Up to 10 records")}</span>
        </div>
      )}
    </div>
  );
}
