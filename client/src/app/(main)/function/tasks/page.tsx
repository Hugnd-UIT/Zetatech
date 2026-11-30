"use client";

import * as React from "react";

import Link from "next/link";

import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  EyeIcon,
  FolderInputIcon,
  GripVerticalIcon,
  Loader2Icon,
  PaperclipIcon,
  PauseIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlayIcon,
  PlusIcon,
  SaveIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  StarIcon,
  TagsIcon,
  Trash2Icon,
  TrashIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";

import { AssetInterceptRulesEditor } from "@/components/asset-intercept-rules-editor";
import { StatusBadge } from "@/components/status-badge";
import { TablePagination } from "@/components/table-pagination";
import { TaskLLMProfileChain } from "@/components/task-llm-profile-chain";
import { TaskTemplateControls } from "@/components/task-template-controls";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
} from "@/components/ui/combobox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useQueryState } from "@/hooks/use-query-state";
import { intlLocale, t } from "@/i18n";
import { api } from "@/lib/api";
import { formatBytes, formatTokens } from "@/lib/format";
import { getLocalStorageValue, setLocalStorageValue } from "@/lib/local-storage.client";
import { setVisibleInterval } from "@/lib/polling";
import { type SortDirection, useStoredSortPreference } from "@/lib/sort-preference";
import type {
  AssetInterceptRuleInput,
  ChatAttachment,
  Company,
  DeleteTaskOptions,
  DeleteTaskResult,
  LLMProfile,
  Task,
  TaskArchive,
  TaskArchiveState,
  TaskCategory,
  TaskCredentialInput,
  TaskStatus,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { useActiveCompanyID } from "@/stores/company/company-store";

const MARKER = "[Uploaded Files (Absolute Paths)]";

function append(desc: string, files: ChatAttachment[]): string {
  const bullets = files.map((file) => `- ${file.abs ?? file.path} (${formatBytes(file.size)})`).join("\n");
  if (desc.includes(MARKER)) return `${desc.replace(/\s*$/, "")}\n${bullets}\n`;

  const head = desc.trim() ? `${desc.replace(/\s*$/, "")}\n\n` : "";
  return `${head}${MARKER} worker can open them by path with Read/Bash:\n${bullets}\n`;
}

const POLL = 10_000;
const MAX_SOURCES = 8;

function duration(sec: number): string {
  if (sec <= 0) return "—";

  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;

  if (d > 0) return t("{d}d {h}h", { d, h });
  if (h > 0) return t("{h}h {m}m", { h, m });
  if (m > 0) return t("{m}m {s}s", { m, s });
  return t("{s}s", { s });
}

function elapsed(task: Task, now: number): number {
  const start = task.created_unix ?? 0;
  if (!start) return 0;

  const end =
    task.status === "running"
      ? now
      : task.completed_unix && task.completed_unix > 0
        ? task.completed_unix
        : (task.last_activity_unix ?? 0);

  return end > start ? end - start : 0;
}

type Counts = Omit<DeleteTaskResult, "deleted" | "cleanup_warning">;

function detailsOf(result: Counts): string[] {
  const list: string[] = [];
  if (result.assets_deleted > 0) list.push(t("Deleted {count} assets", { count: result.assets_deleted }));
  if (result.assets_detached > 0) list.push(t("Detached {count} shared assets", { count: result.assets_detached }));
  if (result.traffic_deleted > 0) list.push(t("Deleted {count} traffic records", { count: result.traffic_deleted }));
  if (result.files_deleted) list.push(t("Deleted task files"));
  if (result.findings_deleted > 0) list.push(t("Deleted {count} findings", { count: result.findings_deleted }));
  if (result.llm_records_deleted > 0) {
    list.push(t("Deleted {count} LLM request/response records", { count: result.llm_records_deleted }));
  }
  return list;
}

function summaryOf(result: DeleteTaskResult): string {
  const list = detailsOf(result);
  return list.length > 0 ? t("Task deleted ({details})", { details: list.join(", ") }) : t("Task deleted");
}

function dateTime(unix?: number): string {
  if (!unix || unix <= 0) return "—";

  const date = new Date(unix * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const STATUSES: { value: TaskStatus; label: string }[] = [
  { value: "created", label: t("Created") },
  { value: "queued", label: t("Queued") },
  { value: "running", label: t("Running") },
  { value: "paused", label: t("Paused") },
  { value: "done", label: t("Completed") },
  { value: "failed", label: t("Failed") },
  { value: "timeout", label: t("Timed out") },
];

const NONE = "uncategorized";
const PAUSABLE = new Set<TaskStatus>(["created", "queued", "running"]);
const ARCHIVABLE = new Set<TaskStatus>(["paused", "done", "failed", "timeout"]);

function actionOf(status: TaskStatus): "pause" | "resume" | null {
  if (status === "paused") return "resume";
  if (PAUSABLE.has(status)) return "pause";
  return null;
}

type SortField = "id" | "created" | "duration" | "status";

const SORT_FIELDS: readonly SortField[] = ["id", "created", "duration", "status"];
const SORT_KEY = "zetatech_task_list_sort";
const FILTER_KEY = "zetatech_task_list_filters";
const RANKS = new Map(STATUSES.map((option, index) => [option.value, index]));

function isPinned(task: Task): boolean {
  return task.pinned ?? Boolean(task.pinned_at);
}

function compareIds(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

function createdUnix(task: Task): number {
  if (task.created_unix) return task.created_unix;
  const parsed = Date.parse(task.created_at);
  return Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
}

function compare(left: Task, right: Task, field: SortField, dir: SortDirection, now: number): number {
  const lp = isPinned(left);
  const rp = isPinned(right);
  if (lp !== rp) return lp ? -1 : 1;
  if (lp && left.pinned_at !== right.pinned_at) {
    return (right.pinned_at ?? "").localeCompare(left.pinned_at ?? "");
  }

  let diff = 0;
  switch (field) {
    case "created":
      diff = createdUnix(left) - createdUnix(right);
      break;
    case "duration":
      diff = elapsed(left, now) - elapsed(right, now);
      break;
    case "status":
      diff = (RANKS.get(left.status) ?? 0) - (RANKS.get(right.status) ?? 0);
      break;
    default:
      diff = compareIds(left.id, right.id);
  }

  if (diff !== 0) return dir === "asc" ? diff : -diff;
  return -compareIds(left.id, right.id);
}

export default function TasksPage() {
  const companyId = useActiveCompanyID();
  const [tab, setTab] = useQueryState("tab", "current", ["current", "archived"]);
  const [tasks, setTasks] = React.useState<Task[]>([]);
  const [categories, setCategories] = React.useState<TaskCategory[]>([]);
  const [catsLoaded, setCatsLoaded] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<TaskStatus | "all">("all");
  const [catFilter, setCatFilter] = React.useState("all");
  const [hydrated, setHydrated] = React.useState(false);
  const [sort, setSort] = useStoredSortPreference(SORT_KEY, SORT_FIELDS, "id", "desc");
  const { field, direction } = sort;
  const [page, setPage] = React.useState(1);
  const [size, setSize] = React.useState(20);
  const [now, setNow] = React.useState(() => Math.floor(Date.now() / 1000));
  const [batchAction, setBatchAction] = React.useState<"pause" | "resume" | null>(null);
  const [moving, setMoving] = React.useState(false);

  React.useEffect(() => {
    const raw = getLocalStorageValue(FILTER_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { status?: unknown; category?: unknown };
        if (parsed.status === "all" || STATUSES.some((option) => option.value === parsed.status)) {
          setStatusFilter(parsed.status as TaskStatus | "all");
        }
        if (
          typeof parsed.category === "string" &&
          (parsed.category === "all" || parsed.category === NONE || /^\d+$/.test(parsed.category))
        ) {
          setCatFilter(parsed.category);
        }
      } catch {}
    }

    setHydrated(true);
  }, []);

  React.useEffect(() => {
    if (!hydrated) return;
    setLocalStorageValue(FILTER_KEY, JSON.stringify({ status: statusFilter, category: catFilter }));
  }, [catFilter, hydrated, statusFilter]);

  const filtered = React.useMemo(() => {
    const text = query.trim().toLowerCase();
    return tasks.filter((task) => {
      if (statusFilter !== "all" && task.status !== statusFilter) return false;
      if (catFilter === NONE && task.category_id != null) return false;
      if (catFilter !== "all" && catFilter !== NONE && String(task.category_id) !== catFilter) return false;
      if (!text) return true;

      return (
        (task.name ?? "").toLowerCase().includes(text) ||
        (task.category_name ?? "").toLowerCase().includes(text) ||
        task.description.toLowerCase().includes(text) ||
        task.goal.toLowerCase().includes(text) ||
        task.id.toLowerCase().includes(text)
      );
    });
  }, [tasks, query, statusFilter, catFilter]);

  const sortNow = field === "duration" ? now : 0;
  const ordered = React.useMemo(
    () => [...filtered].sort((left, right) => compare(left, right, field, direction, sortNow)),
    [filtered, direction, field, sortNow],
  );

  const sortBy = React.useCallback(
    (next: SortField) => {
      setSort((cur) => {
        if (cur.field !== next) return { field: next, direction: "desc" };
        return { field: next, direction: cur.direction === "asc" ? "desc" : "asc" };
      });
    },
    [setSort],
  );

  React.useEffect(() => {
    setPage(1);
  }, [query, statusFilter, catFilter, field, direction]);

  const paginated = React.useMemo(() => ordered.slice((page - 1) * size, page * size), [ordered, page, size]);

  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());

  React.useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(tasks.map((task) => task.id));
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [tasks]);

  const toggleOne = React.useCallback((id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const pageIds = React.useMemo(() => paginated.map((task) => task.id), [paginated]);
  const pageCount = React.useMemo(() => pageIds.filter((id) => selected.has(id)).length, [pageIds, selected]);

  let headCheck: boolean | "indeterminate" = false;
  if (pageIds.length > 0 && pageCount === pageIds.length) headCheck = true;
  else if (pageCount > 0) headCheck = "indeterminate";

  const togglePage = React.useCallback(
    (checked: boolean) => {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of pageIds) {
          if (checked) next.add(id);
          else next.delete(id);
        }
        return next;
      });
    },
    [pageIds],
  );

  const lastRef = React.useRef<string>("");

  const load = React.useCallback(() => {
    api
      .tasks(companyId)
      .then((res) => {
        const next = res.tasks.map((task) => (task.id === res.active ? { ...task, active: true } : task));
        const sig = JSON.stringify(next);
        if (sig === lastRef.current) return;

        lastRef.current = sig;
        setTasks(next);
      })
      .catch(() => {});
  }, [companyId]);

  const loadCats = React.useCallback(() => {
    api
      .taskCategories()
      .then((next) => {
        setCategories(next);
        setCatsLoaded(true);
      })
      .catch(() => {});
  }, []);

  React.useEffect(() => {
    load();
    loadCats();
    const stop = setVisibleInterval(load, POLL);
    return stop;
  }, [load, loadCats]);

  const refresh = React.useCallback(() => {
    lastRef.current = "";
    loadCats();
    load();
  }, [load, loadCats]);

  const moveCategory = React.useCallback(
    (id: string, cat: TaskCategory | null) => {
      setTasks((cur) => {
        const next = cur.map((task) =>
          task.id === id ? { ...task, category_id: cat?.id, category_name: cat?.name } : task,
        );
        lastRef.current = JSON.stringify(next);
        return next;
      });
      loadCats();
    },
    [loadCats],
  );

  React.useEffect(() => {
    if (!catsLoaded) return;
    if (catFilter === "all" || catFilter === NONE) return;
    if (!categories.some((cat) => String(cat.id) === catFilter)) setCatFilter("all");
  }, [categories, catsLoaded, catFilter]);

  const hasRunning = React.useMemo(() => tasks.some((task) => task.status === "running"), [tasks]);

  React.useEffect(() => {
    if (!hasRunning) return;

    setNow(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, [hasRunning]);

  const remove = React.useCallback(
    async (id: string, options: DeleteTaskOptions) => {
      try {
        const result = await api.deleteTask(id, options);
        if (result.cleanup_warning) {
          toast.warning(
            t("{summary}; some external data cleanup did not finish: {warning}", {
              summary: summaryOf(result),
              warning: result.cleanup_warning,
            }),
          );
        } else {
          toast.success(summaryOf(result));
        }
        load();
      } catch (err) {
        toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
        throw err;
      }
    },
    [load],
  );

  const control = React.useCallback(
    async (id: string, action: "pause" | "resume") => {
      try {
        const result = await api.controlTask(id, action);
        toast.success(
          action === "pause"
            ? t("Task #{id} paused", { id })
            : result.queued
              ? t("Task #{id} resumed, queued", { id })
              : t("Task #{id} resumed", { id }),
        );
      } catch (err) {
        toast.error(
          action === "pause"
            ? t("Pause failed: {error}", { error: (err as Error).message })
            : t("Resume failed: {error}", { error: (err as Error).message }),
        );
      } finally {
        lastRef.current = "";
        load();
      }
    },
    [load],
  );

  const rename = React.useCallback(
    async (task: Task, name: string) => {
      try {
        await api.renameTask(task.id, name);
        toast.success(t("Task #{id} renamed", { id: task.id }));
        lastRef.current = "";
        load();
      } catch (err) {
        toast.error(t("Rename failed: {error}", { error: (err as Error).message }));
        throw err;
      }
    },
    [load],
  );

  const togglePin = React.useCallback(
    async (task: Task) => {
      const pinned = isPinned(task);
      try {
        await api.pinTask(task.id, !pinned);
        toast.success(pinned ? t("Task #{id} unpinned", { id: task.id }) : t("Task #{id} pinned", { id: task.id }));
        lastRef.current = "";
        load();
      } catch (err) {
        toast.error(
          pinned
            ? t("Unpin failed: {error}", { error: (err as Error).message })
            : t("Pin failed: {error}", { error: (err as Error).message }),
        );
        throw err;
      }
    },
    [load],
  );

  const archive = React.useCallback(
    async (task: Task) => {
      try {
        await api.archiveTask(task.id);
        toast.success(t("Task #{id} queued for archiving", { id: task.id }));
        setTab("archived");
        lastRef.current = "";
        load();
      } catch (err) {
        toast.error(t("Archive failed: {error}", { error: (err as Error).message }));
        throw err;
      }
    },
    [load, setTab],
  );

  const removeMany = React.useCallback(
    async (ids: string[], options: DeleteTaskOptions, onProgress: (done: number) => void) => {
      const total: Counts = {
        assets_deleted: 0,
        assets_detached: 0,
        traffic_deleted: 0,
        files_deleted: false,
        findings_deleted: 0,
        llm_records_deleted: 0,
      };
      const deleted: string[] = [];
      const failed: { id: string; message: string }[] = [];
      const warnings: string[] = [];

      for (const id of ids) {
        try {
          const res = await api.deleteTask(id, options);
          total.assets_deleted += res.assets_deleted;
          total.assets_detached += res.assets_detached;
          total.traffic_deleted += res.traffic_deleted;
          total.files_deleted = total.files_deleted || res.files_deleted;
          total.findings_deleted += res.findings_deleted;
          total.llm_records_deleted += res.llm_records_deleted;
          if (res.cleanup_warning) warnings.push(`#${id}: ${res.cleanup_warning}`);
          deleted.push(id);
        } catch (err) {
          failed.push({ id, message: (err as Error).message });
        }
        onProgress(deleted.length + failed.length);
      }

      if (deleted.length > 0) {
        setSelected((prev) => {
          const next = new Set(prev);
          for (const id of deleted) next.delete(id);
          return next;
        });

        const list = detailsOf(total);
        const msg =
          list.length > 0
            ? t("Deleted {count} tasks ({details})", { count: deleted.length, details: list.join(", ") })
            : t("Deleted {count} tasks", { count: deleted.length });

        if (warnings.length > 0) {
          toast.warning(t("{summary}; some external data cleanup did not finish: {warning}", { summary: msg, warning: warnings.join("; ") }));
        } else {
          toast.success(msg);
        }
      }

      if (failed.length > 0) {
        const head = failed
          .slice(0, 3)
          .map((item) => `#${item.id} (${item.message})`)
          .join("; ");
        toast.error(
          failed.length > 3
            ? t("{count} tasks failed to delete: {details} and more", { count: failed.length, details: head })
            : t("{count} tasks failed to delete: {details}", { count: failed.length, details: head }),
        );
      }

      load();
    },
    [load],
  );

  const selectedList = React.useMemo(() => tasks.filter((task) => selected.has(task.id)), [tasks, selected]);
  const pausableIds = React.useMemo(
    () => selectedList.filter((task) => actionOf(task.status) === "pause").map((task) => task.id),
    [selectedList],
  );
  const resumableIds = React.useMemo(
    () => selectedList.filter((task) => actionOf(task.status) === "resume").map((task) => task.id),
    [selectedList],
  );
  const archivableIds = React.useMemo(
    () => selectedList.filter((task) => ARCHIVABLE.has(task.status) && !task.queued).map((task) => task.id),
    [selectedList],
  );

  const archiveMany = React.useCallback(async () => {
    if (archivableIds.length === 0) return;

    const result = await api.archiveTasks(archivableIds);
    const ok = result.items.filter((item) => item.ok);
    const fail = result.items.filter((item) => !item.ok);

    if (ok.length > 0) toast.success(t("Queued {count} tasks for archiving", { count: ok.length }));
    if (fail.length > 0) {
      toast.error(
        t("{count} tasks could not be archived: {details}", {
          count: fail.length,
          details: fail
            .slice(0, 3)
            .map((item) => `#${item.id} (${item.error || t("state changed")})`)
            .join("; "),
        }),
      );
    }

    setSelected(new Set());
    setTab("archived");
    lastRef.current = "";
    load();
  }, [archivableIds, load, setTab]);

  const controlMany = React.useCallback(
    async (action: "pause" | "resume", ids: string[]) => {
      if (ids.length === 0 || batchAction) return;
      if (ids.length > 100) {
        toast.error(t("You can control at most 100 tasks at once"));
        return;
      }

      setBatchAction(action);
      try {
        const result = await api.controlTasksBatch(ids, action);
        const ok = result.items.filter((item) => item.ok);
        const fail = result.items.filter((item) => !item.ok);

        if (ok.length > 0) {
          toast.success(
            action === "pause"
              ? t("Paused {count} tasks", { count: ok.length })
              : ok.some((item) => item.queued)
                ? t("Resumed {count} tasks, some tasks were queued", { count: ok.length })
                : t("Resumed {count} tasks", { count: ok.length }),
          );
        }

        if (fail.length > 0) {
          const text = fail
            .slice(0, 3)
            .map((item) => `#${item.id} (${item.error || t("state changed")})`)
            .join("; ");
          toast.error(
            fail.length > 3
              ? t("{count} tasks failed: {details} and more", { count: fail.length, details: text })
              : t("{count} tasks failed: {details}", { count: fail.length, details: text }),
          );
        }

        lastRef.current = "";
        load();
      } catch (err) {
        toast.error(
          action === "pause"
            ? t("Bulk pause failed: {error}", { error: (err as Error).message })
            : t("Bulk resume failed: {error}", { error: (err as Error).message }),
        );
      } finally {
        setBatchAction(null);
      }
    },
    [batchAction, load],
  );

  const moveMany = React.useCallback(
    async (catId?: number) => {
      const ids = [...selected];
      if (ids.length === 0 || moving) return;
      if (ids.length > 100) {
        toast.error(t("You can change the category of at most 100 tasks at once"));
        return;
      }

      setMoving(true);
      try {
        const result = await api.updateTasksCategory(ids, catId);
        const ok = result.items.filter((item) => item.ok);
        const fail = result.items.filter((item) => !item.ok);
        const target = result.category?.name ?? t("Uncategorized");

        if (ok.length > 0) {
          toast.success(t("Moved {count} tasks to \"{target}\"", { count: ok.length, target }));
          setSelected(new Set());
        }

        if (fail.length > 0) {
          const text = fail
            .slice(0, 3)
            .map((item) => `#${item.id} (${item.error || t("task no longer exists")})`)
            .join("; ");
          toast.error(
            fail.length > 3
              ? t("{count} tasks could not be moved: {details} and more", { count: fail.length, details: text })
              : t("{count} tasks could not be moved: {details}", { count: fail.length, details: text }),
          );
        }

        refresh();
      } catch (err) {
        toast.error(t("Failed to change category: {error}", { error: (err as Error).message }));
      } finally {
        setMoving(false);
      }
    },
    [moving, refresh, selected],
  );

  return (
    <Tabs value={tab} onValueChange={setTab} className="gap-4">
      <TabsList className="mx-4 lg:mx-6">
        <TabsTrigger value="current">{t("Current tasks")}</TabsTrigger>
        <TabsTrigger value="archived">{t("Archived")}</TabsTrigger>
      </TabsList>

      <TabsContent value="current">
        <Card>
          <CardContent className="flex flex-col gap-4 px-0 pt-6">
            <div className="flex flex-wrap items-center gap-2 px-4 lg:px-6">
              <div className="relative w-full sm:max-w-xs">
                <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
                <Input
                  placeholder={t("Search description / goal / ID")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="pl-8"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("Clear search")}
                    className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2"
                  >
                    <XIcon className="size-4" />
                  </button>
                )}
              </div>

              <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as TaskStatus | "all")}>
                <SelectTrigger className="w-36">
                  <SelectValue placeholder={t("Status")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">{t("All statuses")}</SelectItem>
                    {STATUSES.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>

              <Select value={catFilter} onValueChange={setCatFilter}>
                <SelectTrigger className="w-40">
                  <SelectValue placeholder={t("Task category")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">{t("All categories")}</SelectItem>
                    <SelectItem value={NONE}>{t("Uncategorized")}</SelectItem>
                    {categories.map((cat) => (
                      <SelectItem key={cat.id} value={String(cat.id)}>
                        {cat.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>

              <span className="text-muted-foreground text-xs tabular-nums">
                {t("{shown}/{total} tasks", { shown: filtered.length, total: tasks.length })}
              </span>

              {selected.size > 0 && (
                <>
                  <span className="text-xs tabular-nums">{t("{count} selected", { count: selected.size })}</span>
                  <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                    {t("Clear selection")}
                  </Button>

                  {pausableIds.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={batchAction !== null}
                      onClick={() => void controlMany("pause", pausableIds)}
                    >
                      {batchAction === "pause" ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <PauseIcon data-icon="inline-start" />
                      )}
                      {t("Pause {count}", { count: pausableIds.length })}
                    </Button>
                  )}

                  {resumableIds.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={batchAction !== null}
                      onClick={() => void controlMany("resume", resumableIds)}
                    >
                      {batchAction === "resume" ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <PlayIcon data-icon="inline-start" />
                      )}
                      {t("Resume {count}", { count: resumableIds.length })}
                    </Button>
                  )}

                  {archivableIds.length > 0 && (
                    <ArchiveDialog
                      count={archivableIds.length}
                      onConfirm={archiveMany}
                      trigger={
                        <Button size="sm" variant="outline">
                          <ArchiveIcon data-icon="inline-start" />
                          {t("Archive {count}", { count: archivableIds.length })}
                        </Button>
                      }
                    />
                  )}

                  <MoveDialog
                    categories={categories}
                    count={selected.size}
                    moving={moving}
                    onMove={moveMany}
                  />
                  <BulkDeleteDialog ids={[...selected]} onDelete={removeMany} />
                </>
              )}

              <ConcurrencyDialog />
              <CategorySheet
                categories={categories}
                tasks={tasks}
                onChanged={refresh}
                onMoved={moveCategory}
              />
              <CreateSheet
                tasks={tasks}
                categories={categories}
                onCreated={refresh}
                onCatsChanged={refresh}
              />
            </div>

            {tasks.length === 0 ? (
              <div className="text-muted-foreground mx-4 flex items-center justify-center rounded-lg border border-dashed py-20 text-sm lg:mx-6">
                {t('No tasks yet. Click "New task" at the top right to start.')}
              </div>
            ) : filtered.length === 0 ? (
              <div className="text-muted-foreground mx-4 flex items-center justify-center rounded-lg border border-dashed py-20 text-sm lg:mx-6">
                {t("No matching tasks.")}
              </div>
            ) : (
              <Table className="**:data-[slot='table-cell']:px-4 **:data-[slot='table-head']:px-4">
                <TableHeader className="[&_tr]:border-t">
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        checked={headCheck}
                        onCheckedChange={(checked) => togglePage(checked === true)}
                        aria-label={t("Select all tasks on this page")}
                      />
                    </TableHead>
                    <SortHead
                      field="id"
                      label="ID"
                      activeField={field}
                      direction={direction}
                      className="font-mono"
                      onSort={sortBy}
                    />
                    <TableHead>{t("Name")}</TableHead>
                    <TableHead>{t("Description")}</TableHead>
                    <TableHead>{t("Goal")}</TableHead>
                    <SortHead
                      field="status"
                      label={t("Status")}
                      activeField={field}
                      direction={direction}
                      onSort={sortBy}
                    />
                    <TableHead className="text-center">{t("Goal progress")}</TableHead>
                    <TableHead className="text-center" title={t("Critical / High / Medium / Low")}>
                      {t("Findings")} <span className="text-muted-foreground font-normal">{t("C/H/M/L")}</span>
                    </TableHead>
                    <TableHead className="text-center">{t("Running workers")}</TableHead>
                    <SortHead
                      field="created"
                      label={t("Created at")}
                      activeField={field}
                      direction={direction}
                      align="right"
                      onSort={sortBy}
                    />
                    <SortHead
                      field="duration"
                      label={t("Duration")}
                      activeField={field}
                      direction={direction}
                      align="right"
                      onSort={sortBy}
                    />
                    <TableHead className="text-right">{t("Token")}</TableHead>
                    <TableHead className="sticky right-0 z-10 bg-card text-right shadow-[-1px_0_0_0_hsl(var(--border))]">
                      {t("Actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginated.map((task) => (
                    <Row
                      key={task.id}
                      task={task}
                      now={task.status === "running" ? now : 0}
                      onDelete={remove}
                      onControl={control}
                      onRename={rename}
                      onPin={togglePin}
                      onArchive={archive}
                      selected={selected.has(task.id)}
                      onSelect={toggleOne}
                    />
                  ))}
                </TableBody>
              </Table>
            )}

            <TablePagination
              page={page}
              pageSize={size}
              total={filtered.length}
              onPageChange={setPage}
              onPageSizeChange={(next) => {
                setSize(next);
                setPage(1);
              }}
            />
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="archived">
        <ArchivesPanel onChanged={load} />
      </TabsContent>
    </Tabs>
  );
}

function sortIcon(active: boolean, direction: SortDirection) {
  if (!active) {
    return <ArrowUpDownIcon className="size-3.5 opacity-40 transition-opacity group-hover/sort:opacity-100" />;
  }
  if (direction === "asc") return <ArrowUpIcon className="size-3.5" />;
  return <ArrowDownIcon className="size-3.5" />;
}

function SortHead({
  field,
  label,
  activeField,
  direction,
  align = "left",
  className,
  onSort,
}: {
  field: SortField;
  label: string;
  activeField: SortField;
  direction: SortDirection;
  align?: "left" | "right";
  className?: string;
  onSort: (field: SortField) => void;
}) {
  const active = activeField === field;
  let ariaSort: React.AriaAttributes["aria-sort"] = "none";
  if (active) ariaSort = direction === "asc" ? "ascending" : "descending";

  let actionLabel = t("Sort by {label} descending", { label });
  if (active) {
    actionLabel =
      direction === "asc"
        ? t("{label} is currently ascending; click to toggle sort direction", { label })
        : t("{label} is currently descending; click to toggle sort direction", { label });
  }

  return (
    <TableHead className={className} aria-sort={ariaSort}>
      <button
        type="button"
        className={cn(
          "group/sort inline-flex h-full w-full items-center gap-1 outline-none focus-visible:underline",
          align === "right" && "justify-end",
        )}
        aria-label={actionLabel}
        onClick={() => onSort(field)}
      >
        <span>{label}</span>
        {sortIcon(active, direction)}
      </button>
    </TableHead>
  );
}

function ConcurrencyDialog() {
  const [open, setOpen] = React.useState(false);
  const [enabled, setEnabled] = React.useState(false);
  const [limit, setLimit] = React.useState("5");
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;

    setLoading(true);
    api
      .settings()
      .then((res) => {
        setEnabled(!!res.task_concurrency_enabled);
        setLimit(String(res.task_concurrency_limit ?? 5));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [open]);

  async function save() {
    const next = Math.max(1, Math.floor(Number(limit) || 5));
    setSaving(true);
    try {
      await api.setSettings({ task_concurrency_enabled: enabled, task_concurrency_limit: next });
      toast.success(
        enabled
          ? t("Concurrency limit enabled: at most {count} tasks can run simultaneously", { count: next })
          : t("Task concurrency limit disabled"),
      );
      setOpen(false);
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="ml-auto" aria-label={t("Task concurrency settings")}>
          <SlidersHorizontalIcon /> {t("Concurrency")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Task concurrency limit")}</DialogTitle>
          <DialogDescription>
            {t(
              "Limit how many tasks can run simultaneously. Once the limit is reached, new tasks queue in creation order and start automatically as slots free up.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-5 py-2">
          <div className="flex items-center justify-between gap-4">
            <div className="grid gap-1">
              <Label htmlFor="task-concurrency-enabled">{t("Enable task concurrency limit")}</Label>
              <span className="text-muted-foreground text-xs">{t("Off by default")}</span>
            </div>
            <Switch id="task-concurrency-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={loading} />
          </div>
          {enabled && (
            <div className="grid gap-2">
              <Label htmlFor="task-concurrency-limit">{t("Max concurrent tasks")}</Label>
              <Input
                id="task-concurrency-limit"
                type="number"
                min={1}
                className="w-32"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                disabled={loading}
              />
            </div>
          )}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{t("Cancel")}</Button>
          </DialogClose>
          <Button onClick={save} disabled={loading || saving}>
            {saving && <Spinner data-icon="inline-start" />} {t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const Row = React.memo(function Row({
  task,
  now,
  onDelete,
  onControl,
  onRename,
  onPin,
  onArchive,
  selected,
  onSelect,
}: {
  task: Task;
  now: number;
  onDelete: (id: string, options: DeleteTaskOptions) => Promise<void>;
  onControl: (id: string, action: "pause" | "resume") => Promise<void>;
  onRename: (task: Task, name: string) => Promise<void>;
  onPin: (task: Task) => Promise<void>;
  onArchive: (task: Task) => Promise<void>;
  selected: boolean;
  onSelect: (id: string, checked: boolean) => void;
}) {
  return (
    <TableRow className="group border-border/60" data-state={selected ? "selected" : undefined}>
      <TableCell>
        <Checkbox
          checked={selected}
          onCheckedChange={(checked) => onSelect(task.id, checked === true)}
          aria-label={t("Select task {id}", { id: task.id })}
        />
      </TableCell>
      <TableCell>
        <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs">{task.id}</code>
      </TableCell>
      <TableCell className="font-medium">
        <div className="flex max-w-xs items-center gap-2">
          <NameEditor task={task} onRename={onRename} />
          {task.active && <StarIcon className="size-4 shrink-0 fill-amber-400 text-amber-400" />}
          {isPinned(task) && <PinIcon className="text-primary size-4 shrink-0" aria-label={t("Pinned")} />}
        </div>
      </TableCell>
      <TableCell className="text-muted-foreground max-w-40">
        <Link
          href={`/function/tasks/detail?id=${encodeURIComponent(task.id)}`}
          className="block truncate rounded-sm hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={task.description}
        >
          {task.description}
        </Link>
      </TableCell>
      <TableCell className="text-muted-foreground max-w-40 truncate" title={task.goal}>
        {task.goal}
      </TableCell>
      <TableCell>
        <StatusBadge domain="task" value={task.status} dot />
      </TableCell>
      <TableCell className="text-muted-foreground text-center text-xs tabular-nums">
        {typeof task.goals_total === "number" && task.goals_total > 0 ? (
          `${task.goals_met}/${task.goals_total}`
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="text-center text-xs tabular-nums">
        {(() => {
          const counts = task.findings;
          const total = counts ? counts.critical + counts.high + counts.medium + counts.low : 0;
          if (!counts || total === 0) return <span className="text-muted-foreground">0</span>;

          const part = (count: number, cls: string) => (
            <span className={count > 0 ? cls : "text-muted-foreground"}>{count}</span>
          );

          return (
            <span className="font-medium whitespace-nowrap" title={t("Critical / High / Medium / Low")}>
              {part(counts.critical, "text-rose-600 dark:text-rose-400")}
              <span className="text-muted-foreground">/</span>
              {part(counts.high, "text-red-600 dark:text-red-400")}
              <span className="text-muted-foreground">/</span>
              {part(counts.medium, "text-amber-600 dark:text-amber-400")}
              <span className="text-muted-foreground">/</span>
              {part(counts.low, "text-slate-600 dark:text-slate-400")}
            </span>
          );
        })()}
      </TableCell>
      <TableCell className="text-center text-xs tabular-nums">
        {task.in_flight && task.in_flight > 0 ? (
          <span className="text-foreground font-medium">{task.in_flight}</span>
        ) : (
          <span className="text-muted-foreground">0</span>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground text-right text-xs whitespace-nowrap tabular-nums">
        {dateTime(task.created_unix)}
      </TableCell>
      <TableCell className="text-right text-xs whitespace-nowrap tabular-nums">
        {(() => {
          const secs = elapsed(task, now);
          if (secs <= 0) return <span className="text-muted-foreground">—</span>;
          return (
            <span className={task.status === "running" ? "text-foreground" : "text-muted-foreground"}>
              {duration(secs)}
            </span>
          );
        })()}
      </TableCell>
      <TableCell
        className="text-right text-xs whitespace-nowrap tabular-nums"
        title={
          task.tokens
            ? t("Input {input} · Cache {cache} · Output {output}", {
                input: task.tokens.input_tokens,
                cache: task.tokens.cache_read_tokens,
                output: task.tokens.output_tokens,
              })
            : undefined
        }
      >
        {task.tokens ? (
          <span className="text-muted-foreground">
            {t("In")} <span className="text-foreground">{formatTokens(task.tokens.input_tokens)}</span>
            {" · "}
            {t("Cache")} <span className="text-foreground">{formatTokens(task.tokens.cache_read_tokens)}</span>
            {" · "}
            {t("Out")} <span className="text-foreground">{formatTokens(task.tokens.output_tokens)}</span>
          </span>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell className="sticky right-0 z-10 bg-card text-right shadow-[-1px_0_0_0_hsl(var(--border))] group-hover:bg-muted/50">
        <div className="flex items-center justify-end gap-0.5">
          <Button size="icon" variant="ghost" asChild aria-label={t("View task details")} title={t("View task details")}>
            <Link href={`/function/tasks/detail?id=${encodeURIComponent(task.id)}`}>
              <EyeIcon />
            </Link>
          </Button>
          <ControlBtn task={task} onControl={onControl} />
          <PinAction task={task} onPin={onPin} />
          <ArchiveAction task={task} onArchive={onArchive} />
          <DeleteDialog task={task} onDelete={onDelete} />
        </div>
      </TableCell>
    </TableRow>
  );
});

function NameEditor({ task, onRename }: { task: Task; onRename: (task: Task, name: string) => Promise<void> }) {
  const [editing, setEditing] = React.useState(false);
  const [name, setName] = React.useState(task.name ?? "");
  const [saving, setSaving] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const cancelRef = React.useRef(false);

  React.useEffect(() => {
    if (!editing) setName(task.name ?? "");
  }, [editing, task.name]);

  async function commit() {
    if (cancelRef.current) {
      cancelRef.current = false;
      setName(task.name ?? "");
      setEditing(false);
      return;
    }

    const next = name.trim();
    if (!next || next === task.name?.trim()) {
      setName(task.name ?? "");
      setEditing(false);
      return;
    }

    setSaving(true);
    try {
      await onRename(task, next);
      setEditing(false);
    } catch {
      requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div className="flex min-w-0 items-center gap-1">
        <Input
          ref={inputRef}
          value={name}
          maxLength={200}
          autoFocus
          disabled={saving}
          aria-label={t("Task #{id} name", { id: task.id })}
          className="h-7 min-w-28 max-w-48 px-2 font-medium"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelRef.current = true;
              e.currentTarget.blur();
            }
          }}
        />
        {saving && <Spinner className="shrink-0" />}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1">
      <Link
        href={`/function/tasks/detail?id=${encodeURIComponent(task.id)}`}
        className="min-w-0 truncate rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={task.name?.trim() ? task.name : task.description}
      >
        {task.name?.trim() ? task.name : <span className="text-muted-foreground">{t("Unnamed")}</span>}
      </Link>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0 opacity-100 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"
        aria-label={t("Rename task #{id}", { id: task.id })}
        title={t("Rename")}
        onClick={() => {
          setName(task.name ?? "");
          setEditing(true);
        }}
      >
        <PencilIcon />
      </Button>
    </div>
  );
}

function pinIcon(pinning: boolean, pinned: boolean) {
  if (pinning) return <Spinner />;
  if (pinned) return <PinOffIcon />;
  return <PinIcon />;
}

function PinAction({ task, onPin }: { task: Task; onPin: (task: Task) => Promise<void> }) {
  const [pinning, setPinning] = React.useState(false);
  const pinned = isPinned(task);

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      disabled={pinning}
      aria-label={pinned ? t("Unpin task #{id}", { id: task.id }) : t("Pin task #{id}", { id: task.id })}
      title={pinned ? t("Unpin") : t("Pin")}
      onClick={async () => {
        setPinning(true);
        try {
          await onPin(task);
        } finally {
          setPinning(false);
        }
      }}
    >
      {pinIcon(pinning, pinned)}
    </Button>
  );
}

function controlIcon(pending: boolean, action: "pause" | "resume" | null) {
  if (pending) return <Loader2Icon className="animate-spin" />;
  if (action === "resume") return <PlayIcon />;
  return <PauseIcon />;
}

function ControlBtn({
  task,
  onControl,
}: {
  task: Task;
  onControl: (id: string, action: "pause" | "resume") => Promise<void>;
}) {
  const [pending, setPending] = React.useState(false);
  const action = actionOf(task.status);
  const label = action === "resume" ? t("Resume task") : t("Pause task");

  return (
    <Button
      size="icon"
      variant="ghost"
      aria-label={label}
      title={action ? label : t("Cannot pause or resume in this state")}
      disabled={!action || pending}
      onClick={async () => {
        if (!action) return;
        setPending(true);
        try {
          await onControl(task.id, action);
        } finally {
          setPending(false);
        }
      }}
    >
      {controlIcon(pending, action)}
    </Button>
  );
}

function blockReason(task: Task): string {
  if (task.queued) return t("Queued tasks must be paused first");
  if (!ARCHIVABLE.has(task.status)) return t("Running or unfinished tasks must be paused first");
  if (task.archive_blocked_by_task_id) {
    return t("The task is directly inherited by unarchived task #{id}; archive the dependent task first", {
      id: task.archive_blocked_by_task_id,
    });
  }
  return "";
}

function ArchiveDialog({
  count,
  trigger,
  onConfirm,
}: {
  count: number;
  trigger: React.ReactNode;
  onConfirm: () => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);

  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{count === 1 ? t("Archive task") : t("Archive {count} tasks", { count })}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {t(
              'Archiving stops task scheduling and compresses the graph, LLM history, files, and exclusive assets and traffic into the configured archive storage. Once archived, a task can be restored from "Archived". Restoring requires free space on this server.',
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("Cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={async (e) => {
              e.preventDefault();
              setPending(true);
              try {
                await onConfirm();
                setOpen(false);
              } finally {
                setPending(false);
              }
            }}
          >
            {pending && <Spinner data-icon="inline-start" />}
            {t("Confirm archive")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ArchiveAction({ task, onArchive }: { task: Task; onArchive: (task: Task) => Promise<void> }) {
  const reason = blockReason(task);
  const trigger = (
    <Button size="icon" variant="ghost" disabled={Boolean(reason)} aria-label={t("Archive task #{id}", { id: task.id })}>
      <ArchiveIcon />
    </Button>
  );

  if (reason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">{trigger}</span>
        </TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
    );
  }

  return <ArchiveDialog count={1} trigger={trigger} onConfirm={() => onArchive(task)} />;
}

const PROCESSING = new Set<TaskArchiveState>([
  "archive_queued",
  "archiving",
  "restore_queued",
  "restoring",
  "delete_queued",
  "deleting",
]);

const FAILED = new Set<TaskArchiveState>(["archive_failed", "restore_failed", "delete_failed"]);

function stateLabel(state: TaskArchiveState): string {
  const labels: Record<TaskArchiveState, string> = {
    archive_queued: t("Archive queued"),
    archiving: t("Archiving"),
    archive_failed: t("Archive failed"),
    ready: t("Restorable"),
    restore_queued: t("Restore queued"),
    restoring: t("Restoring"),
    restore_failed: t("Restore failed"),
    delete_queued: t("Delete queued"),
    deleting: t("Deleting"),
    delete_failed: t("Delete failed"),
  };
  return labels[state];
}

function StateBadge({ state }: { state: TaskArchiveState }) {
  let variant: "default" | "secondary" | "destructive" | "outline" = "outline";
  if (state === "ready") variant = "secondary";
  if (PROCESSING.has(state)) variant = "default";
  if (FAILED.has(state)) variant = "destructive";
  return <Badge variant={variant}>{stateLabel(state)}</Badge>;
}

function compression(archive: TaskArchive): string {
  if (archive.original_size <= 0 || archive.compressed_size <= 0) return "—";
  const saved = Math.max(0, 100 - (archive.compressed_size / archive.original_size) * 100);
  return t("{size} · saves {percent}%", {
    size: formatBytes(archive.compressed_size, { empty: "—" }),
    percent: saved.toFixed(0),
  });
}

function countRows(archive: TaskArchive): number {
  return Object.values(archive.data_counts).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

function formatDate(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(intlLocale);
}

function ArchiveDelDialog({
  archives,
  onConfirm,
  trigger,
}: {
  archives: TaskArchive[];
  onConfirm: () => Promise<void>;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const rows = archives.reduce((sum, archive) => sum + countRows(archive), 0);
  const bytes = archives.reduce((sum, archive) => sum + archive.compressed_size, 0);

  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Permanently delete {count} task archives?", { count: archives.length })}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {t(
              "About {size} of archive packages and {rows} related data snapshots will be permanently deleted. This action cannot be undone.",
              { size: formatBytes(bytes, { empty: "—" }), rows: rows.toLocaleString(intlLocale) },
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("Cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={async (e) => {
              e.preventDefault();
              setPending(true);
              try {
                await onConfirm();
                setOpen(false);
              } finally {
                setPending(false);
              }
            }}
          >
            {pending && <Spinner data-icon="inline-start" />}
            {t("Delete permanently")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ArchivesPanel({ onChanged }: { onChanged: () => void }) {
  const [archives, setArchives] = React.useState<TaskArchive[]>([]);
  const [query, setQuery] = React.useState("");
  const [stateFilter, setStateFilter] = React.useState("all");
  const [page, setPage] = React.useState(1);
  const [size, setSize] = React.useState(20);
  const [total, setTotal] = React.useState(0);
  const [selected, setSelected] = React.useState<Set<number>>(() => new Set());
  const [loading, setLoading] = React.useState(true);
  const restoreRef = React.useRef(new Set<number>());

  const load = React.useCallback(async () => {
    try {
      const result = await api.taskArchives({
        page,
        size,
        q: query.trim(),
        state: stateFilter === "all" ? undefined : stateFilter,
      });

      setArchives(result.items);
      setTotal(result.total);
      setSelected((cur) => {
        const visible = new Set(result.items.map((archive) => archive.id));
        return new Set([...cur].filter((id) => visible.has(id)));
      });

      const pending = [...restoreRef.current];
      if (pending.length > 0) {
        const states = await Promise.allSettled(pending.map((id) => api.taskArchive(id)));
        let restored = false;

        states.forEach((state, index) => {
          if (state.status !== "rejected" || !(state.reason instanceof Error)) return;
          if (!state.reason.message.includes("archive not found")) return;
          restoreRef.current.delete(pending[index]);
          restored = true;
        });

        if (restored) onChanged();
      }
    } catch (err) {
      toast.error(t("Failed to load the archive list: {error}", { error: (err as Error).message }));
    } finally {
      setLoading(false);
    }
  }, [onChanged, page, size, query, stateFilter]);

  React.useEffect(() => {
    void load();
    const stop = setVisibleInterval(() => void load(), 2_000);
    return stop;
  }, [load]);

  const selectable = React.useMemo(
    () => archives.filter((archive) => !PROCESSING.has(archive.state)),
    [archives],
  );
  const selectedList = React.useMemo(
    () => archives.filter((archive) => selected.has(archive.id)),
    [archives, selected],
  );
  const restorable = selectedList.filter((archive) => archive.state === "ready" || archive.state === "restore_failed");
  const deletable = selectedList.filter((archive) => archive.state === "ready" || archive.state === "delete_failed");
  const allChecked = selectable.length > 0 && selectable.every((archive) => selected.has(archive.id));
  const someChecked = selectable.some((archive) => selected.has(archive.id));

  const reload = React.useCallback(() => {
    setSelected(new Set());
    void load();
    onChanged();
  }, [load, onChanged]);

  async function restore(items: TaskArchive[]) {
    try {
      const result =
        items.length === 1
          ? {
              items: [
                {
                  id: String(items[0].id),
                  ok: true,
                  queued: true,
                  archive_id: (await api.restoreTaskArchive(items[0].id)).id,
                },
              ],
            }
          : await api.restoreTaskArchives(items.map((archive) => archive.id));

      const ok = result.items.filter((item) => item.ok).length;
      const fail = result.items.length - ok;

      for (const item of result.items) {
        const archiveId = Number(item.archive_id ?? item.id);
        if (item.ok && Number.isSafeInteger(archiveId) && archiveId > 0) restoreRef.current.add(archiveId);
      }

      if (ok > 0) toast.success(t("Queued {count} tasks for restore", { count: ok }));
      if (fail > 0) toast.error(t("{count} tasks could not be restored", { count: fail }));
      reload();
    } catch (err) {
      toast.error(t("Restore failed: {error}", { error: (err as Error).message }));
    }
  }

  async function remove(items: TaskArchive[]) {
    try {
      const result =
        items.length === 1
          ? {
              items: [
                {
                  id: String(items[0].id),
                  ok: true,
                  queued: true,
                  archive_id: (await api.deleteTaskArchive(items[0].id)).id,
                },
              ],
            }
          : await api.deleteTaskArchives(items.map((archive) => archive.id));

      const ok = result.items.filter((item) => item.ok).length;
      const fail = result.items.length - ok;

      if (ok > 0) toast.success(t("Queued {count} archives for permanent deletion", { count: ok }));
      if (fail > 0) toast.error(t("{count} archives could not be deleted", { count: fail }));
      reload();
    } catch (err) {
      toast.error(t("Permanent delete failed: {error}", { error: (err as Error).message }));
      throw err;
    }
  }

  async function retry(archive: TaskArchive) {
    try {
      if (archive.state === "archive_failed") await api.archiveTask(String(archive.task_id));
      if (archive.state === "restore_failed") await api.restoreTaskArchive(archive.id);
      if (archive.state === "delete_failed") await api.deleteTaskArchive(archive.id);

      toast.success(t("Re-queued for processing"));
      reload();
    } catch (err) {
      toast.error(t("Retry failed: {error}", { error: (err as Error).message }));
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 px-0 pt-6">
        <div className="flex flex-wrap items-center gap-2 px-4 lg:px-6">
          <div className="relative w-full sm:max-w-xs">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder={t("Search task name / description / ID")}
              className="pl-8"
            />
          </div>

          <Select
            value={stateFilter}
            onValueChange={(value) => {
              setStateFilter(value);
              setPage(1);
            }}
          >
            <SelectTrigger className="w-36">
              <SelectValue placeholder={t("State")} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">{t("All statuses")}</SelectItem>
                <SelectItem value="archive_queued">{t("Archive queued")}</SelectItem>
                <SelectItem value="archiving">{t("Archiving")}</SelectItem>
                <SelectItem value="ready">{t("Restorable")}</SelectItem>
                <SelectItem value="restore_queued">{t("Restore queued")}</SelectItem>
                <SelectItem value="restoring">{t("Restoring")}</SelectItem>
                <SelectItem value="delete_queued">{t("Delete queued")}</SelectItem>
                <SelectItem value="deleting">{t("Deleting")}</SelectItem>
                <SelectItem value="archive_failed">{t("Archive failed")}</SelectItem>
                <SelectItem value="restore_failed">{t("Restore failed")}</SelectItem>
                <SelectItem value="delete_failed">{t("Delete failed")}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>

          <span className="text-muted-foreground text-xs tabular-nums">{t("{count} archives", { count: total })}</span>

          {selectedList.length > 0 && (
            <>
              <span className="text-xs tabular-nums">{t("{count} selected", { count: selectedList.length })}</span>
              {restorable.length > 0 && (
                <Button size="sm" variant="outline" onClick={() => void restore(restorable)}>
                  <Undo2Icon data-icon="inline-start" />
                  {t("Restore {count}", { count: restorable.length })}
                </Button>
              )}
              {deletable.length > 0 && (
                <ArchiveDelDialog
                  archives={deletable}
                  onConfirm={() => remove(deletable)}
                  trigger={
                    <Button size="sm" variant="destructive">
                      <Trash2Icon data-icon="inline-start" />
                      {t("Permanently delete {count}", { count: deletable.length })}
                    </Button>
                  }
                />
              )}
            </>
          )}
        </div>

        {loading ? (
          <div className="flex justify-center py-20">
            <Spinner />
          </div>
        ) : archives.length === 0 ? (
          <Empty className="mx-4 border border-dashed lg:mx-6">
            <EmptyHeader>
              <EmptyTitle>{t("No task archives")}</EmptyTitle>
              <EmptyDescription>{t("Paused or terminal tasks can be archived from the current task list.")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Table className="**:data-[slot='table-cell']:px-4 **:data-[slot='table-head']:px-4">
            <TableHeader className="[&_tr]:border-t">
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allChecked || (someChecked ? "indeterminate" : false)}
                    onCheckedChange={(checked) =>
                      setSelected(checked === true ? new Set(selectable.map((archive) => archive.id)) : new Set())
                    }
                    aria-label={t("Select the archives on this page")}
                  />
                </TableHead>
                <TableHead>{t("Task")}</TableHead>
                <TableHead>{t("Original status")}</TableHead>
                <TableHead>{t("Category")}</TableHead>
                <TableHead>{t("Archived at")}</TableHead>
                <TableHead>{t("Compressed size")}</TableHead>
                <TableHead>{t("Data records")}</TableHead>
                <TableHead className="min-w-44">{t("State")}</TableHead>
                <TableHead className="text-right">{t("Actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {archives.map((archive) => {
                const busy = PROCESSING.has(archive.state);
                const canRestore = archive.state === "ready" || archive.state === "restore_failed";
                const canDelete = archive.state === "ready" || archive.state === "delete_failed";

                return (
                  <TableRow key={archive.id} data-state={selected.has(archive.id) ? "selected" : undefined}>
                    <TableCell>
                      <Checkbox
                        checked={selected.has(archive.id)}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          setSelected((cur) => {
                            const next = new Set(cur);
                            if (checked === true) next.add(archive.id);
                            else next.delete(archive.id);
                            return next;
                          })
                        }
                        aria-label={t("Select task archive #{id}", { id: archive.task_id })}
                      />
                    </TableCell>
                    <TableCell className="max-w-sm">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="truncate font-medium">
                          {archive.task_name || archive.task_description || t("Task #{id}", { id: archive.task_id })}
                        </span>
                        <span className="text-muted-foreground truncate text-xs">
                          #{archive.task_id} · {archive.task_description}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge domain="task" value={archive.original_status} dot />
                    </TableCell>
                    <TableCell className="text-muted-foreground">{archive.category_name || t("Uncategorized")}</TableCell>
                    <TableCell className="text-muted-foreground whitespace-nowrap text-xs">
                      {formatDate(archive.archived_at || archive.requested_at)}
                    </TableCell>
                    <TableCell
                      className="whitespace-nowrap text-xs"
                      title={t("Before compression: {size}", {
                        size: formatBytes(archive.original_size, { empty: "—" }),
                      })}
                    >
                      {compression(archive)}
                      {(archive.storage === "s3" || archive.storage === "local") && (
                        <div className="text-muted-foreground">
                          {archive.storage === "s3" ? t("Object storage") : t("Local storage")}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">{countRows(archive).toLocaleString(intlLocale)}</TableCell>
                    <TableCell>
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <StateBadge state={archive.state} />
                        {busy && <Progress value={archive.progress} />}
                        {archive.error && (
                          <p className="text-destructive text-xs [overflow-wrap:anywhere]">{archive.error}</p>
                        )}
                        {[...new Set(archive.warnings ?? [])].map((warning) => (
                          <p
                            key={warning}
                            className="text-amber-700 text-xs [overflow-wrap:anywhere] dark:text-amber-400"
                          >
                            {warning}
                          </p>
                        ))}
                        <span className="text-muted-foreground text-xs">
                          {archive.phase === "upload_and_verify"
                            ? t("Uploading and verifying")
                            : archive.phase === "download_and_verify"
                              ? t("Downloading and verifying")
                              : t(archive.phase)}{" "}
                          · {archive.progress}%
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-0.5">
                        {FAILED.has(archive.state) && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => void retry(archive)}
                            aria-label={t("Retry archive operation")}
                            title={t("Retry")}
                          >
                            <Undo2Icon />
                          </Button>
                        )}
                        {canRestore && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => void restore([archive])}
                            aria-label={t("Restore task")}
                            title={t("Restore task")}
                          >
                            <Undo2Icon />
                          </Button>
                        )}
                        {canDelete && (
                          <ArchiveDelDialog
                            archives={[archive]}
                            onConfirm={() => remove([archive])}
                            trigger={
                              <Button
                                size="icon"
                                variant="ghost"
                                aria-label={t("Permanently delete archive")}
                                title={t("Permanently delete")}
                              >
                                <Trash2Icon />
                              </Button>
                            }
                          />
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        <TablePagination
          page={page}
          pageSize={size}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setSize(next);
            setPage(1);
          }}
        />
      </CardContent>
    </Card>
  );
}

const emptyOpts = (): DeleteTaskOptions => ({
  delete_assets: false,
  delete_traffic: false,
  delete_files: false,
  delete_findings: false,
  delete_llm_records: false,
});

const OPT_KEYS: (keyof DeleteTaskOptions)[] = [
  "delete_assets",
  "delete_traffic",
  "delete_files",
  "delete_findings",
  "delete_llm_records",
];

function DeleteFields({
  prefix,
  options,
  onChange,
  disabled,
}: {
  prefix: string;
  options: DeleteTaskOptions;
  onChange: React.Dispatch<React.SetStateAction<DeleteTaskOptions>>;
  disabled: boolean;
}) {
  const count = OPT_KEYS.filter((key) => options[key]).length;
  let all: boolean | "indeterminate" = false;
  if (count === OPT_KEYS.length) all = true;
  else if (count > 0) all = "indeterminate";

  const update = (key: keyof DeleteTaskOptions, checked: boolean) => {
    onChange((cur) => ({ ...cur, [key]: checked }));
  };

  const updateAll = (checked: boolean) => {
    onChange({
      delete_assets: checked,
      delete_traffic: checked,
      delete_files: checked,
      delete_findings: checked,
      delete_llm_records: checked,
    });
  };

  return (
    <FieldSet disabled={disabled}>
      <FieldLegend variant="label">{t("Also clean up related data")}</FieldLegend>
      <FieldGroup className="gap-3">
        <Field orientation="horizontal">
          <Checkbox
            id={`delete-all-${prefix}`}
            checked={all}
            onCheckedChange={(checked) => updateAll(checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`delete-all-${prefix}`}>{t("Delete all")}</FieldLabel>
            <FieldDescription>
              {t("Check every related data type below, including assets, traffic, files, findings, and LLM request/response records.")}
            </FieldDescription>
          </FieldContent>
        </Field>

        <Field orientation="horizontal">
          <Checkbox
            id={`delete-assets-${prefix}`}
            checked={options.delete_assets}
            onCheckedChange={(checked) => update("delete_assets", checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`delete-assets-${prefix}`}>{t("Related assets")}</FieldLabel>
            <FieldDescription>
              {t("Delete assets that belong only to this task; shared assets are only detached from the current task.")}
            </FieldDescription>
          </FieldContent>
        </Field>

        <Field orientation="horizontal">
          <Checkbox
            id={`delete-traffic-${prefix}`}
            checked={options.delete_traffic}
            onCheckedChange={(checked) => update("delete_traffic", checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`delete-traffic-${prefix}`}>{t("Related traffic")}</FieldLabel>
            <FieldDescription>
              {t("Deleted by the related assets' exact hostnames; traffic of shared hosts still referenced by other tasks is kept.")}
            </FieldDescription>
          </FieldContent>
        </Field>

        <Field orientation="horizontal">
          <Checkbox
            id={`delete-files-${prefix}`}
            checked={options.delete_files}
            onCheckedChange={(checked) => update("delete_files", checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`delete-files-${prefix}`}>{t("Task files")}</FieldLabel>
            <FieldDescription>
              {t("Delete uploaded files, command output, and other artifacts in the task's working directory.")}
            </FieldDescription>
          </FieldContent>
        </Field>

        <Field orientation="horizontal">
          <Checkbox
            id={`delete-findings-${prefix}`}
            checked={options.delete_findings}
            onCheckedChange={(checked) => update("delete_findings", checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`delete-findings-${prefix}`}>{t("Related findings")}</FieldLabel>
            <FieldDescription>
              {t("Permanently delete the standalone finding records and finding reports produced by this task.")}
            </FieldDescription>
          </FieldContent>
        </Field>

        <Field orientation="horizontal">
          <Checkbox
            id={`delete-llm-records-${prefix}`}
            checked={options.delete_llm_records}
            onCheckedChange={(checked) => update("delete_llm_records", checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`delete-llm-records-${prefix}`}>{t("LLM request/response records")}</FieldLabel>
            <FieldDescription>
              {t("Permanently delete the LLM requests, responses, tokens, and error details recorded for this task.")}
            </FieldDescription>
          </FieldContent>
        </Field>
      </FieldGroup>
    </FieldSet>
  );
}

function DeleteDialog({
  task,
  onDelete,
}: {
  task: Task;
  onDelete: (id: string, options: DeleteTaskOptions) => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [options, setOptions] = React.useState<DeleteTaskOptions>(emptyOpts);

  const toggle = (next: boolean) => {
    if (deleting) return;
    setOpen(next);
    if (next) setOptions(emptyOpts());
  };

  const confirm = async () => {
    setDeleting(true);
    try {
      await onDelete(task.id, options);
      setOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={toggle}>
      <AlertDialogTrigger asChild>
        <Button size="icon" variant="outline" aria-label={t("Delete task")}>
          <Trash2Icon className="text-destructive" />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Delete task #{id}?", { id: task.id })}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {task.description
              ? t("“{description}” will be permanently deleted together with its execution records and exploration graph.", {
                  description: task.description.length > 80 ? `${task.description.slice(0, 80)}…` : task.description,
                })
              : t("This task will be permanently deleted together with its execution records and exploration graph.")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <DeleteFields prefix={task.id} options={options} onChange={setOptions} disabled={deleting} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>{t("Cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={deleting}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {deleting && <Spinner data-icon="inline-start" />}
            {deleting ? t("Deleting") : t("Delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function MoveDialog({
  categories,
  count,
  moving,
  onMove,
}: {
  categories: TaskCategory[];
  count: number;
  moving: boolean;
  onMove: (catId?: number) => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  const [target, setTarget] = React.useState(NONE);

  const toggle = (next: boolean) => {
    if (moving) return;
    setOpen(next);
    if (next) setTarget(NONE);
  };

  return (
    <Dialog open={open} onOpenChange={toggle}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <FolderInputIcon data-icon="inline-start" /> {t("Change category")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Change the category of {count} selected tasks", { count })}</DialogTitle>
          <DialogDescription>
            {t(
              'The target category applies to all selected tasks; choosing "Uncategorized" moves them out of their current category.',
            )}
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="bulk-category">{t("Target category")}</FieldLabel>
          <Select value={target} onValueChange={setTarget} disabled={moving}>
            <SelectTrigger id="bulk-category" className="w-full">
              <SelectValue placeholder={t("Select a category")} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={NONE}>{t("Uncategorized")}</SelectItem>
                {categories.map((cat) => (
                  <SelectItem key={cat.id} value={String(cat.id)}>
                    {cat.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {categories.length === 0 && (
            <FieldDescription>{t('No categories yet; create one in "Category management" first.')}</FieldDescription>
          )}
        </Field>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={moving}>
              {t("Cancel")}
            </Button>
          </DialogClose>
          <Button
            disabled={moving}
            onClick={() => {
              void onMove(target === NONE ? undefined : Number(target)).then(() => setOpen(false));
            }}
          >
            {moving && <Spinner data-icon="inline-start" />}
            {t("Move")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkDeleteDialog({
  ids,
  onDelete,
}: {
  ids: string[];
  onDelete: (ids: string[], options: DeleteTaskOptions, onProgress: (done: number) => void) => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [done, setDone] = React.useState(0);
  const [options, setOptions] = React.useState<DeleteTaskOptions>(emptyOpts);

  const toggle = (next: boolean) => {
    if (deleting) return;
    setOpen(next);
    if (next) {
      setOptions(emptyOpts());
      setDone(0);
    }
  };

  const confirm = async () => {
    setDeleting(true);
    setDone(0);
    try {
      await onDelete(ids, options, setDone);
      setOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={toggle}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Trash2Icon className="text-destructive" /> {t("Delete selected {count}", { count: ids.length })}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-h-[85vh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Delete {count} selected tasks?", { count: ids.length })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "The execution records and exploration graphs of these tasks will be permanently deleted; the cleanup options below apply to all selected tasks.",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="text-muted-foreground flex flex-wrap gap-1 text-xs">
          {ids.slice(0, 30).map((id) => (
            <code key={id} className="bg-muted rounded px-1.5 py-0.5 font-mono">
              #{id}
            </code>
          ))}
          {ids.length > 30 && <span className="self-center">{t("…{count} in total", { count: ids.length })}</span>}
        </div>
        <DeleteFields prefix="bulk" options={options} onChange={setOptions} disabled={deleting} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>{t("Cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={deleting}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {deleting && <Spinner data-icon="inline-start" />}
            {deleting ? t("Deleting {done}/{total}", { done, total: ids.length }) : t("Delete {count} tasks", { count: ids.length })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function SourcePicker({
  tasks,
  value,
  onValueChange,
  portal,
}: {
  tasks: Task[];
  value: string[];
  onValueChange: (value: string[]) => void;
  portal?: React.RefObject<HTMLElement | null>;
}) {
  const map = React.useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const ids = React.useMemo(() => tasks.map((task) => task.id), [tasks]);
  const full = value.length >= MAX_SOURCES;

  const change = (next: string[]) => {
    onValueChange(next.slice(0, MAX_SOURCES));
  };

  return (
    <Combobox
      items={ids}
      itemToStringValue={(id) => {
        const task = map.get(id);
        return task ? `${task.id} ${task.description} ${task.goal}` : id;
      }}
      multiple
      value={value}
      onValueChange={change}
    >
      <ComboboxChips>
        <ComboboxValue>
          {value.map((id) => (
            <ComboboxChip key={id}>#{id}</ComboboxChip>
          ))}
        </ComboboxValue>
        <ComboboxChipsInput
          id="source-tasks"
          placeholder={full ? t("Link up to {count} tasks", { count: MAX_SOURCES }) : t("Search task ID, description, or goal")}
          disabled={full}
        />
      </ComboboxChips>
      <ComboboxContent portalContainer={portal}>
        <ComboboxEmpty>{t("No matching tasks")}</ComboboxEmpty>
        <ComboboxList>
          {(id) => {
            const task = map.get(id);
            return (
              <ComboboxItem key={id} value={id} disabled={full && !value.includes(id)}>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      #{id} · {task?.description ?? t("Unknown task")}
                    </p>
                    {task?.goal && <p className="text-muted-foreground truncate text-xs">{task.goal}</p>}
                  </div>
                  {task && <StatusBadge domain="task" value={task.status} />}
                </div>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

function CategoryPicker({
  categories,
  value,
  onValueChange,
  onCreated,
  portal,
}: {
  categories: TaskCategory[];
  value?: number;
  onValueChange: (catId?: number) => void;
  onCreated: () => void;
  portal?: React.RefObject<HTMLElement | null>;
}) {
  const [input, setInput] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [extra, setExtra] = React.useState<TaskCategory[]>([]);

  const all = React.useMemo(() => {
    const map = new Map<number, TaskCategory>();
    for (const cat of categories) map.set(cat.id, cat);
    for (const cat of extra) if (!map.has(cat.id)) map.set(cat.id, cat);
    return [...map.values()];
  }, [categories, extra]);

  const byId = React.useMemo(() => new Map(all.map((cat) => [String(cat.id), cat])), [all]);
  const ids = React.useMemo(() => all.map((cat) => String(cat.id)), [all]);
  const selected = value != null ? [String(value)] : [];

  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();
  const matches = trimmed ? all.filter((cat) => cat.name.toLowerCase().includes(lower)).length : all.length;

  const create = async () => {
    if (!trimmed || creating) return;

    const existing = all.find((cat) => cat.name.toLowerCase() === lower);
    if (existing) {
      onValueChange(existing.id);
      setInput("");
      return;
    }

    setCreating(true);
    try {
      const created = await api.createTaskCategory(trimmed);
      setExtra((prev) => [...prev, created]);
      onValueChange(created.id);
      setInput("");
      onCreated();
      toast.success(t('Category "{name}" created', { name: created.name }));
    } catch (err) {
      toast.error(t("Failed to create category: {error}", { error: (err as Error).message }));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Combobox
      items={ids}
      itemToStringValue={(id) => byId.get(id)?.name ?? id}
      multiple
      value={selected}
      onValueChange={(next: string[]) => {
        const last = next[next.length - 1];
        onValueChange(last ? Number(last) : undefined);
        setInput("");
      }}
      inputValue={input}
      onInputValueChange={setInput}
    >
      <ComboboxChips>
        <ComboboxValue>
          {selected.map((id) => (
            <ComboboxChip key={id}>{byId.get(id)?.name ?? t("Unknown category")}</ComboboxChip>
          ))}
        </ComboboxValue>
        <ComboboxChipsInput
          id="task-category"
          placeholder={selected.length ? "" : t("Search categories, or type a new name and press Enter to create")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches === 0 && trimmed) {
              e.preventDefault();
              void create();
            }
          }}
        />
      </ComboboxChips>
      <ComboboxContent portalContainer={portal}>
        <ComboboxList>
          {(id: string) => (
            <ComboboxItem key={id} value={id}>
              {byId.get(id)?.name ?? id}
            </ComboboxItem>
          )}
        </ComboboxList>
        {matches === 0 &&
          (trimmed ? (
            <button
              type="button"
              disabled={creating}
              onClick={() => void create()}
              className="flex w-full items-center gap-2 px-2 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
            >
              {creating ? <Spinner className="size-4" /> : <PlusIcon className="size-4" />}
              {t('Create category "{name}"', { name: trimmed })}
            </button>
          ) : (
            <div className="px-2 py-2 text-sm text-muted-foreground">{t("Type a name to search or create a category")}</div>
          ))}
      </ComboboxContent>
    </Combobox>
  );
}

const SCOPE_LABELS: Record<string, string> = {
  domain: t("Domain"),
  ip: "IP",
  cidr: "CIDR",
  icp: "ICP",
  keyword: t("Keyword"),
};

function scopeSummary(company: Company): string {
  const rows = company.scope ?? [];
  if (rows.length === 0) return t("No asset scope configured");

  const preview = rows.slice(0, 3).map((row) => {
    const value = row.raw || row.value || row.domain || row.net || "";
    return `${SCOPE_LABELS[row.kind] ?? row.kind}: ${value}`;
  });

  const more = rows.length > preview.length ? ` · ${t("{count} more", { count: rows.length - preview.length })}` : "";
  return `${preview.join(" · ")}${more}`;
}

function CompanyPicker({
  companies,
  value,
  onValueChange,
  portal,
}: {
  companies: Company[];
  value: number[];
  onValueChange: (value: number[]) => void;
  portal?: React.RefObject<HTMLElement | null>;
}) {
  const map = React.useMemo(() => new Map(companies.map((company) => [String(company.id), company])), [companies]);
  const ids = React.useMemo(() => companies.map((company) => String(company.id)), [companies]);
  const selected = React.useMemo(() => value.map(String), [value]);

  return (
    <Combobox
      items={ids}
      itemToStringValue={(id) => {
        const company = map.get(id);
        return company ? `${company.name} ${scopeSummary(company)}` : id;
      }}
      multiple
      value={selected}
      onValueChange={(next) => onValueChange(next.map(Number).filter(Number.isFinite))}
    >
      <ComboboxChips>
        <ComboboxValue>
          {selected.map((id) => (
            <ComboboxChip key={id}>{map.get(id)?.name ?? t("Company #{id}", { id })}</ComboboxChip>
          ))}
        </ComboboxValue>
        <ComboboxChipsInput id="task-companies" placeholder={t("Search company name or asset scope")} />
      </ComboboxChips>
      <ComboboxContent portalContainer={portal}>
        <ComboboxEmpty>{t("No matching companies")}</ComboboxEmpty>
        <ComboboxList>
          {(id) => {
            const company = map.get(id);
            return (
              <ComboboxItem key={id} value={id}>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{company?.name ?? t("Company #{id}", { id })}</span>
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {t("{count} assets", { count: company?.asset_count ?? 0 })}
                    </span>
                  </div>
                  {company && (
                    <span className="text-muted-foreground truncate text-xs" title={scopeSummary(company)}>
                      {scopeSummary(company)}
                    </span>
                  )}
                </div>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

type CatView = number | "uncategorized" | "new";

function DropTarget({
  value,
  name,
  count,
  selected,
  disabled,
  onSelect,
}: {
  value: string;
  name: string;
  count: number;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: `category:${value}`, disabled });

  return (
    <button
      ref={setNodeRef}
      type="button"
      className={cn(
        "min-w-0 rounded-md border border-transparent px-2.5 py-2 text-left transition-colors",
        selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
        isOver && "border-primary bg-primary/10 text-foreground",
      )}
      onClick={onSelect}
    >
      <span className="block truncate font-medium text-sm">{name}</span>
      <span className="block truncate text-muted-foreground text-xs">
        {isOver ? t("Release to move") : t("{count} tasks", { count })}
      </span>
    </button>
  );
}

function DragTask({ task, disabled, moving }: { task: Task; disabled: boolean; moving: boolean }) {
  const { attributes, isDragging, listeners, setNodeRef } = useDraggable({
    id: `task:${task.id}`,
    disabled,
  });

  return (
    <Item ref={setNodeRef} variant="outline" size="sm" className={cn(isDragging && "opacity-40")}>
      <ItemMedia className="group-has-data-[slot=item-description]/item:self-center group-has-data-[slot=item-description]/item:translate-y-0">
        {moving ? (
          <Spinner />
        ) : (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="touch-none cursor-grab active:cursor-grabbing"
            disabled={disabled}
            {...listeners}
            {...attributes}
            aria-label={t("Drag task #{id}", { id: task.id })}
            title={t("Drag task")}
          >
            <GripVerticalIcon />
          </Button>
        )}
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full min-w-0">
          <Link href={`/function/tasks/detail?id=${encodeURIComponent(task.id)}`} className="truncate hover:underline">
            {task.name?.trim() || task.description || t("Task #{id}", { id: task.id })}
          </Link>
        </ItemTitle>
        <ItemDescription className="line-clamp-1">
          #{task.id} · {task.description}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <StatusBadge domain="task" value={task.status} />
      </ItemActions>
    </Item>
  );
}

function DragPreview({ task }: { task: Task }) {
  return (
    <Item variant="outline" size="sm" className="w-80 bg-background shadow-lg">
      <ItemMedia className="group-has-data-[slot=item-description]/item:self-center group-has-data-[slot=item-description]/item:translate-y-0">
        <GripVerticalIcon className="size-4 text-muted-foreground" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full min-w-0 truncate">
          {task.name?.trim() || task.description || t("Task #{id}", { id: task.id })}
        </ItemTitle>
        <ItemDescription className="line-clamp-1">#{task.id}</ItemDescription>
      </ItemContent>
    </Item>
  );
}

function CategorySheet({
  categories,
  tasks,
  onChanged,
  onMoved,
}: {
  categories: TaskCategory[];
  tasks: Task[];
  onChanged: () => void;
  onMoved: (taskId: string, cat: TaskCategory | null) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [view, setView] = React.useState<CatView>("new");
  const [draft, setDraft] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [delOpen, setDelOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [movingId, setMovingId] = React.useState<string | null>(null);
  const [dragId, setDragId] = React.useState<string | null>(null);
  const wasOpen = React.useRef(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  React.useEffect(() => {
    if (open && !wasOpen.current) {
      const first = categories[0];
      if (first) {
        setView(first.id);
        setDraft(first.name);
      } else if (tasks.some((task) => task.category_id == null)) {
        setView("uncategorized");
        setDraft("");
      } else {
        setView("new");
        setDraft("");
      }
    }
    wasOpen.current = open;
  }, [categories, open, tasks]);

  const current = React.useMemo(
    () => (typeof view === "number" ? (categories.find((cat) => cat.id === view) ?? null) : null),
    [categories, view],
  );

  const uncatCount = React.useMemo(() => tasks.filter((task) => task.category_id == null).length, [tasks]);

  const visible = React.useMemo(() => {
    if (view === "uncategorized") return tasks.filter((task) => task.category_id == null);
    if (typeof view === "number") return tasks.filter((task) => task.category_id === view);
    return [];
  }, [view, tasks]);

  const active = React.useMemo(() => tasks.find((task) => task.id === dragId) ?? null, [dragId, tasks]);

  const selectCat = (cat: TaskCategory) => {
    setView(cat.id);
    setDraft(cat.name);
  };

  const selectUncat = () => {
    setView("uncategorized");
    setDraft("");
  };

  const startNew = () => {
    setView("new");
    setDraft("");
  };

  async function save() {
    const name = draft.trim();
    if (!name || saving || view === "uncategorized") return;

    setSaving(true);
    try {
      if (view === "new") {
        const created = await api.createTaskCategory(name);
        setView(created.id);
        setDraft(created.name);
        toast.success(t("Category created"));
      } else {
        const updated = await api.renameTaskCategory(view, name);
        setDraft(updated.name);
        toast.success(t("Category updated"));
      }
      onChanged();
    } catch (err) {
      toast.error(
        view === "new"
          ? t("Failed to create category: {error}", { error: (err as Error).message })
          : t("Failed to update category: {error}", { error: (err as Error).message }),
      );
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!current || deleting) return;

    const deletedId = current.id;
    setDeleting(true);
    try {
      await api.deleteTaskCategory(deletedId);
      const next = categories.find((cat) => cat.id !== deletedId);
      if (next) selectCat(next);
      else selectUncat();

      toast.success(t("Category deleted; its tasks moved to Uncategorized"));
      setDelOpen(false);
      onChanged();
    } catch (err) {
      toast.error(t("Failed to delete category: {error}", { error: (err as Error).message }));
    } finally {
      setDeleting(false);
    }
  }

  async function move(task: Task, dest: string) {
    if (movingId) return;

    const cat = dest === "uncategorized" ? null : (categories.find((item) => item.id === Number(dest)) ?? null);
    if (dest !== "uncategorized" && !cat) {
      toast.error(t("Target category does not exist; refresh and try again"));
      return;
    }
    if (task.category_id === cat?.id || (task.category_id == null && cat == null)) return;

    setMovingId(task.id);
    try {
      await api.updateTaskCategory(task.id, cat?.id);
      onMoved(task.id, cat);
      toast.success(t('Task #{id} moved to "{category}"', { id: task.id, category: cat?.name ?? t("Uncategorized") }));
    } catch (err) {
      toast.error(t("Failed to move task: {error}", { error: (err as Error).message }));
    } finally {
      setMovingId(null);
    }
  }

  function dragStart(event: DragStartEvent) {
    const id = String(event.active.id);
    setDragId(id.startsWith("task:") ? id.slice("task:".length) : null);
  }

  function dragEnd(event: DragEndEvent) {
    const raw = String(event.active.id);
    const taskId = raw.startsWith("task:") ? raw.slice("task:".length) : null;
    setDragId(null);

    if (!taskId || !event.over) return;
    const dest = String(event.over.id);
    if (!dest.startsWith("category:")) return;

    const task = tasks.find((item) => item.id === taskId);
    if (!task) return;
    void move(task, dest.slice("category:".length));
  }

  const label = saving ? t("Saving") : view === "new" ? t("Create category") : t("Save changes");

  return (
    <>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button size="sm" variant="outline">
            <TagsIcon data-icon="inline-start" />
            {t("Category management")}
          </Button>
        </SheetTrigger>
        <SheetContent className="grid h-full w-full! max-w-none! grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:w-[48rem]! sm:max-w-[48rem]!">
          <SheetHeader className="border-b px-6 py-5">
            <SheetTitle>{t("Task category management")}</SheetTitle>
            <SheetDescription>
              {t(
                "Categories are used for task filtering and archiving; edits never affect task execution, and deletion moves tasks to Uncategorized.",
              )}
            </SheetDescription>
          </SheetHeader>

          <DndContext
            sensors={sensors}
            onDragStart={dragStart}
            onDragCancel={() => setDragId(null)}
            onDragEnd={dragEnd}
          >
            <div className="grid min-h-0 overflow-y-auto lg:grid-cols-[15rem_minmax(0,1fr)] lg:overflow-hidden">
              <div className="flex min-h-0 flex-col border-b p-3 lg:border-r lg:border-b-0">
                <Button type="button" variant="outline" className="w-full" onClick={startNew}>
                  <PlusIcon data-icon="inline-start" />
                  {t("New category")}
                </Button>
                <ScrollArea className="mt-2 max-h-44 lg:max-h-none lg:flex-1">
                  <div className="flex flex-col gap-1 pr-2">
                    <DropTarget
                      value="uncategorized"
                      name={t("Uncategorized")}
                      count={uncatCount}
                      selected={view === "uncategorized"}
                      disabled={movingId != null}
                      onSelect={selectUncat}
                    />
                    {categories.map((cat) => (
                      <DropTarget
                        key={cat.id}
                        value={String(cat.id)}
                        name={cat.name}
                        count={cat.task_count}
                        selected={view === cat.id}
                        disabled={movingId != null}
                        onSelect={() => selectCat(cat)}
                      />
                    ))}
                  </div>
                </ScrollArea>
              </div>

              <ScrollArea className="min-h-0">
                <FieldGroup className="p-6">
                  {view !== "uncategorized" && (
                    <Field>
                      <FieldLabel htmlFor="task-category-name">{t("Category name")}</FieldLabel>
                      <Input
                        id="task-category-name"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder={t("e.g. External assessment")}
                        maxLength={80}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void save();
                        }}
                      />
                      <FieldDescription>
                        {current
                          ? t("{count} tasks currently use this category. Renaming updates the task list accordingly.", {
                              count: current.task_count,
                            })
                          : t("Once created, it is usable in the create-task form and task list filters.")}
                      </FieldDescription>
                    </Field>
                  )}

                  {view !== "new" && (
                    <Field>
                      <div className="flex flex-wrap items-end justify-between gap-2">
                        <div className="flex min-w-0 flex-col gap-1">
                          <FieldLabel>{current ? t("Category tasks") : t("Uncategorized tasks")}</FieldLabel>
                          <FieldDescription>
                            {current
                              ? t("This category contains {count} tasks.", { count: visible.length })
                              : t("{count} tasks are not yet categorized.", { count: visible.length })}
                          </FieldDescription>
                        </div>
                      </div>
                      {visible.length === 0 ? (
                        <Empty className="min-h-36 border">
                          <EmptyHeader>
                            <EmptyTitle>{current ? t("No tasks in this category") : t("No uncategorized tasks")}</EmptyTitle>
                            <EmptyDescription>{t("Content appears here once tasks are assigned.")}</EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        <ItemGroup className="gap-2">
                          {visible.map((task) => (
                            <DragTask
                              key={task.id}
                              task={task}
                              moving={movingId === task.id}
                              disabled={movingId != null}
                            />
                          ))}
                        </ItemGroup>
                      )}
                    </Field>
                  )}
                </FieldGroup>
              </ScrollArea>
            </div>

            <DragOverlay>{active ? <DragPreview task={active} /> : null}</DragOverlay>
          </DndContext>

          <SheetFooter className="border-t px-6 py-4 sm:flex-row sm:items-center">
            {current && (
              <Button
                type="button"
                variant="destructive"
                className="sm:mr-auto"
                disabled={saving || deleting}
                onClick={() => setDelOpen(true)}
              >
                <Trash2Icon data-icon="inline-start" />
                {t("Delete category")}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("Close")}
            </Button>
            {view !== "uncategorized" && (
              <Button
                type="button"
                disabled={!draft.trim() || saving || deleting}
                onClick={() => void save()}
              >
                {saving ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
                {label}
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <AlertDialog open={delOpen} onOpenChange={setDelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('Delete category "{name}"?', { name: current?.name || t("Unnamed category") })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                'After the category is deleted, its {count} tasks move to "Uncategorized" automatically; task data is not deleted.',
                { count: current?.task_count ?? 0 },
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
            >
              {deleting && <Spinner data-icon="inline-start" />}
              {deleting ? t("Deleting") : t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function CreateSheet({
  tasks,
  categories,
  onCreated,
  onCatsChanged,
}: {
  tasks: Task[];
  categories: TaskCategory[];
  onCreated: () => void;
  onCatsChanged: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [categoryId, setCategoryId] = React.useState<number | undefined>(undefined);
  const [description, setDescription] = React.useState("");
  const [goal, setGoal] = React.useState("");
  const [templateId, setTemplateId] = React.useState<number | null>(null);
  const [profiles, setProfiles] = React.useState<LLMProfile[]>([]);
  const [companies, setCompanies] = React.useState<Company[]>([]);
  const [sourceIds, setSourceIds] = React.useState<string[]>([]);
  const [companyIds, setCompanyIds] = React.useState<number[]>([]);
  const [profileIds, setProfileIds] = React.useState<string[]>([]);
  const [rotate, setRotate] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [timeoutMin, setTimeoutMin] = React.useState("");
  const [heartbeatMin, setHeartbeatMin] = React.useState("10");
  const [seedIntent, setSeedIntent] = React.useState(false);
  const [coverage, setCoverage] = React.useState(true);
  const [rules, setRules] = React.useState<AssetInterceptRuleInput[]>([]);
  const [credentials, setCredentials] = React.useState<TaskCredentialInput[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const [uploadCount, setUploadCount] = React.useState(0);

  const draftRef = React.useRef<string>("");
  const fileRef = React.useRef<HTMLInputElement>(null);
  const sheetRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    api
      .llmProfiles()
      .then(setProfiles)
      .catch(() => setProfiles([]));
    api
      .companies()
      .then(setCompanies)
      .catch(() => setCompanies([]));
  }, []);

  async function pick(files: FileList | null) {
    if (!files || files.length === 0) return;

    if (!draftRef.current) {
      draftRef.current =
        globalThis.crypto?.randomUUID?.() ?? `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    }

    setUploading(true);
    try {
      const res = await api.chatUpload("staging", draftRef.current, Array.from(files));
      setDescription((prev) => append(prev, res.attachments));
      setUploadCount((cur) => cur + res.attachments.length);
    } catch (err) {
      toast.error(t("Upload failed: {error}", { error: (err as Error).message }));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function create() {
    if (!description.trim() || !goal.trim()) {
      toast.error(t("Please fill in the description and goal"));
      return;
    }

    if (sourceIds.length > MAX_SOURCES) {
      toast.error(t("Link up to {count} source tasks", { count: MAX_SOURCES }));
      return;
    }

    setCreating(true);
    try {
      const timeoutSec = Math.max(0, Math.floor(Number(timeoutMin) || 0)) * 60;
      const heartbeatSec = Math.max(10, Math.floor(Number(heartbeatMin) || 10)) * 60;

      await api.createTask({
        name: name.trim(),
        categoryId,
        description: description.trim(),
        goal: goal.trim(),
        llmProfileIds: profileIds.map(Number),
        llmRotate: rotate,
        sourceTaskIds: sourceIds,
        companyIds,
        timeoutSeconds: timeoutSec,
        seedFirstIntent: seedIntent,
        planHeartbeatSeconds: heartbeatSec,
        coverageEnabled: coverage,
        interceptRules: rules.map((rule) => ({ ...rule, pattern: rule.pattern.trim() })).filter((rule) => rule.pattern !== ""),
        credentials: credentials
          .map((item) => ({
            domain: item.domain.trim(),
            username: item.username.trim(),
            password: item.password,
            note: item.note?.trim() ?? "",
          }))
          .filter((item) => item.domain !== "" && item.username !== ""),
      });

      toast.success(t("Task created"));
      setName("");
      setCategoryId(undefined);
      setDescription("");
      setGoal("");
      setTemplateId(null);
      setSourceIds([]);
      setCompanyIds([]);
      setProfileIds([]);
      setRotate(false);
      setTimeoutMin("");
      setHeartbeatMin("10");
      setSeedIntent(false);
      setCoverage(true);
      setRules([]);
      setCredentials([]);
      setUploadCount(0);
      draftRef.current = "";
      setOpen(false);
      onCreated();
    } catch (err) {
      toast.error(t("Create failed: {error}", { error: (err as Error).message }));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button size="sm">
          <PlusIcon /> {t("New task")}
        </Button>
      </SheetTrigger>
      <SheetContent
        ref={sheetRef}
        side="right"
        className="w-full! max-w-none! gap-0 p-0 sm:w-[45vw]! sm:max-w-[45vw]!"
      >
        <SheetHeader className="border-b p-6">
          <SheetTitle>{t("New task")}</SheetTitle>
          <SheetDescription>{t("Fill in the test target and goal; advanced parameters can be expanded as needed.")}</SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto p-6">
          <div className="grid gap-5">
            <TaskTemplateControls
              description={description}
              goal={goal}
              categoryID={categoryId}
              interceptRules={rules}
              selectedTemplateID={templateId}
              onSelectedTemplateIDChange={setTemplateId}
              onApply={(template) => {
                setDescription(template.description);
                setGoal(template.goal);
                setCategoryId(template.category_id ?? undefined);
                setRules(template.intercept_rules ?? []);
                setUploadCount(0);
              }}
              portalContainer={sheetRef}
            />

            <div className="grid gap-2">
              <Label htmlFor="name">{t("Name (optional)")}</Label>
              <Input
                id="name"
                placeholder={t("A recognizable name for the task, e.g. Acme website penetration test")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <Field>
              <FieldLabel htmlFor="task-category">{t("Task category")}</FieldLabel>
              <CategoryPicker
                categories={categories}
                value={categoryId}
                onValueChange={setCategoryId}
                onCreated={onCatsChanged}
                portal={sheetRef}
              />
              <FieldDescription>{t("Optional, single category; used for task list filtering and archiving, never affecting agent execution.")}</FieldDescription>
            </Field>

            <div className="grid gap-2">
              <Label htmlFor="description">{t("Description")}</Label>
              <Textarea
                id="description"
                className="min-h-32"
                placeholder={t("Test target and background, e.g. test the example.com site")}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void pick(e.target.files)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                >
                  {uploading ? <Loader2Icon className="animate-spin" /> : <PaperclipIcon />}
                  {t("Upload files")}
                </Button>
                <span className="text-muted-foreground text-xs">
                  {uploadCount > 0
                    ? t("{count} files uploaded; their absolute paths were appended to the end of the description (editable)", {
                        count: uploadCount,
                      })
                    : t("Multi-select; after upload, absolute file paths are appended to the description for the worker to open with Read/Bash")}
                </span>
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="goal">{t("Goal")}</Label>
              <Textarea
                id="goal"
                className="min-h-32"
                placeholder={t("What to achieve, e.g. gain admin panel access or server privileges")}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
              />
            </div>

            <Field>
              <FieldLabel htmlFor="source-tasks">{t("Linked tasks")}</FieldLabel>
              <SourcePicker
                tasks={tasks}
                value={sourceIds}
                onValueChange={setSourceIds}
                portal={sheetRef}
              />
              <FieldDescription>
                {t(
                  "Link up to {count} tasks. Live, read-only inheritance of the selected tasks' persistent blackboards, asset scope, and related traffic; the new task writes to its own blackboard.",
                  { count: MAX_SOURCES },
                )}
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="task-companies">{t("Linked company asset scope")}</FieldLabel>
              <CompanyPicker
                companies={companies}
                value={companyIds}
                onValueChange={setCompanyIds}
                portal={sheetRef}
              />
              <FieldDescription>
                {t(
                  'On task creation, the selected companies\' current assets are added to "Test assets", and their domains, IPs, CIDRs, ICPs, and company keywords are provided to the agent as scope context; no intents are generated automatically and execution goals are not forced to change.',
                )}
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="task-intercept-rules">{t("Task-level asset intercept / allow rules (optional)")}</FieldLabel>
              <AssetInterceptRulesEditor value={rules} onChange={setRules} />
              <FieldDescription>
                {t(
                  'Applies to this task only and is not written to global rules. Evaluation order: "Block" rules (including global ones) match first, and a hit forbids testing; with no hit and "Allow" rules configured for this task, an asset must match an allow rule to be permitted, otherwise testing is likewise forbidden; with no allow rules configured, no whitelist is active.',
                )}
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="llm-profiles">{t("LLM config chain")}</FieldLabel>
              <TaskLLMProfileChain
                profiles={profiles}
                value={profileIds}
                rotate={rotate}
                onRotateChange={setRotate}
                onValueChange={setProfileIds}
                inputId="llm-profiles"
                portalContainer={sheetRef}
              />
              <FieldDescription>
                {t("Reorder profiles to choose worker rotation order or failover priority. Saving the chain resets exhausted profiles.")}
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="task-credentials">{t("Test accounts (optional)")}</FieldLabel>
              <div className="grid gap-2">
                {credentials.map((item, i) => (
                  <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                    <Input
                      placeholder={t("domain (e.g. target.example.com)")}
                      value={item.domain}
                      onChange={(e) => setCredentials((prev) => prev.map((cur, j) => (j === i ? { ...cur, domain: e.target.value } : cur)))}
                    />
                    <Input
                      placeholder={t("email or username")}
                      value={item.username}
                      onChange={(e) => setCredentials((prev) => prev.map((cur, j) => (j === i ? { ...cur, username: e.target.value } : cur)))}
                    />
                    <Input
                      type="password"
                      autoComplete="new-password"
                      placeholder={t("password (empty = agent generates)")}
                      value={item.password}
                      onChange={(e) => setCredentials((prev) => prev.map((cur, j) => (j === i ? { ...cur, password: e.target.value } : cur)))}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t("Remove account")}
                      onClick={() => setCredentials((prev) => prev.filter((_, j) => j !== i))}
                    >
                      <TrashIcon />
                    </Button>
                    <Input
                      className="sm:col-span-4"
                      placeholder={t("note (optional, e.g. program alias account)")}
                      value={item.note ?? ""}
                      onChange={(e) => setCredentials((prev) => prev.map((cur, j) => (j === i ? { ...cur, note: e.target.value } : cur)))}
                    />
                  </div>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-fit"
                  onClick={() => setCredentials((prev) => [...prev, { domain: "", username: "", password: "", note: "" }])}
                >
                  <PlusIcon className="size-4" /> {t("Add account")}
                </Button>
              </div>
              <FieldDescription>
                {t(
                  "Test accounts reused by the agent for authenticated testing. Leave the password empty to have the agent register that account itself and record the password it chose. Use dedicated test accounts only — anything declared here is sent to the configured LLM provider during the task.",
                )}
              </FieldDescription>
            </Field>

            <Collapsible>
              <CollapsibleTrigger className="group flex w-full items-center gap-2 border-t pt-4 text-sm font-medium">
                <ChevronRightIcon className="text-muted-foreground size-4 transition-transform group-data-[state=open]:rotate-90" />
                {t("Advanced settings")}
                <span className="text-muted-foreground ml-auto text-xs font-normal">{t("Timeout · Heartbeat · First intent")}</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-5 pt-5">
                <div className="grid gap-2">
                  <Label htmlFor="timeout-min">{t("Task timeout (minutes, optional)")}</Label>
                  <Input
                    id="timeout-min"
                    type="number"
                    min={0}
                    className="w-40"
                    placeholder={t("Empty = no limit")}
                    value={timeoutMin}
                    onChange={(e) => setTimeoutMin(e.target.value)}
                  />
                  <p className="text-muted-foreground text-xs">
                    {t(
                      "When the time is up, a graceful wind-down is triggered (each agent writes back + the planner makes the final verdict) and the task enters the timeout terminal state.",
                    )}
                  </p>
                </div>

                <div className="grid gap-2">
                  <Label htmlFor="heartbeat-min">{t("planner heartbeat (minutes)")}</Label>
                  <Input
                    id="heartbeat-min"
                    type="number"
                    min={10}
                    className="w-40"
                    placeholder={t("Default 10")}
                    value={heartbeatMin}
                    onChange={(e) => setHeartbeatMin(e.target.value)}
                  />
                  <p className="text-muted-foreground text-xs">
                    {t(
                      "When this much time has passed since the last planning round ended or the task started, with no triggers in between, a planning round fires automatically (deadlock backstop + wakes supervision of running workers). Minimum 10 minutes.",
                    )}
                  </p>
                </div>

                <div className="grid gap-2">
                  <label htmlFor="seed-first-intent" className="flex items-center gap-2 text-sm">
                    <Checkbox
                      id="seed-first-intent"
                      checked={seedIntent}
                      onCheckedChange={(checked) => setSeedIntent(!!checked)}
                    />
                    {t("Dispatch the first intent directly (description + goal)")}
                  </label>
                  <p className="text-muted-foreground text-xs">
                    {t(
                      'When enabled, the "description + goal" is dispatched as one intent right at creation; the worker starts without waiting for the first planning round and the planner takes over afterwards to judge/follow up. Recommended for settings like CTF where one run usually solves it directly; disabled follows the standard plan-then-execute flow.',
                    )}
                  </p>
                </div>

                <div className="grid gap-2">
                  <label htmlFor="coverage-enabled" className="flex items-center gap-2 text-sm">
                    <Checkbox
                      id="coverage-enabled"
                      checked={coverage}
                      onCheckedChange={(checked) => setCoverage(!!checked)}
                    />
                    {t("Asset coverage feature")}
                  </label>
                  <p className="text-muted-foreground text-xs">
                    {t(
                      'On by default: computes and displays test coverage, shows testing progress on the situational graph, and automatically accumulates the test scope. When off, coverage is no longer computed or displayed, the situational graph shows assets without progress, and agents no longer receive scope-related tools. Disabling does not affect "Linked company asset scope".',
                    )}
                  </p>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </div>

        <SheetFooter className="flex-row justify-end gap-2 border-t p-4">
          <SheetClose asChild>
            <Button variant="outline">{t("Cancel")}</Button>
          </SheetClose>
          <Button onClick={create} disabled={creating || uploading}>
            {creating && <Spinner data-icon="inline-start" />}
            {creating ? t("Creating") : t("Create")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
