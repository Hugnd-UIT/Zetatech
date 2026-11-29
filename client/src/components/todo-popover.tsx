"use client";

import * as React from "react";
import { ListTodo } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

const marks: Record<string, string> = { pending: "☐", in_progress: "▶", completed: "✔" };

export function TodoPopover({
  seq,
  fetchDetail,
}: {
  seq: number | null;
  fetchDetail: (seq: number) => Promise<string>;
}) {
  const [open, setOpen] = React.useState(false);
  const [todos, setTodos] = React.useState<{ content: string; status: string }[] | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");

  const load = React.useCallback(async () => {
    if (seq == null) return;

    setLoading(true);
    setError("");

    try {
      const detail = await fetchDetail(seq);
      const start = detail.indexOf("{");
      const parsed = JSON.parse(start >= 0 ? detail.slice(start) : detail);
      setTodos(Array.isArray(parsed?.todos) ? parsed.todos : []);
    } catch {
      setError(t("Failed to parse todos"));
      setTodos(null);
    } finally {
      setLoading(false);
    }
  }, [seq, fetchDetail]);

  React.useEffect(() => {
    if (open) load();
  }, [open, load]);

  const disabled = seq == null;

  return (
    <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          title={disabled ? t("No todos in this session") : t("View latest todos")}
          className="text-muted-foreground/70 hover:text-primary flex items-center gap-0.5 text-xs disabled:pointer-events-none disabled:opacity-40"
        >
          <ListTodo className="size-3" />
          {t("Todo")}
        </button>
      </PopoverTrigger>

      <PopoverContent align="end" className="max-h-80 w-80 overflow-auto p-2">
        <p className="text-muted-foreground px-1 pb-1 text-[11px] font-medium">
          {t("Latest todos")}
          {loading ? ` · ${t("Loading…")}` : ""}
        </p>

        {error && <p className="text-destructive px-1 text-xs">{error}</p>}

        {todos && todos.length === 0 && !loading && (
          <p className="text-muted-foreground px-1 text-xs">{t("(empty)")}</p>
        )}

        <ul className="space-y-0.5">
          {(todos ?? []).map((todo, index) => (
            <li
              key={`${index}:${todo.content}`}
              className={cn("flex gap-1.5 px-1 text-xs", todo.status === "completed" && "text-muted-foreground line-through")}
            >
              <span className="shrink-0">{marks[todo.status] ?? "☐"}</span>
              <span className="break-words">{todo.content}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
