"use client";

import * as React from "react";

import {
  AlertTriangleIcon,
  ChevronRightIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { formatShortDateTime } from "@/lib/format";
import type { Agent, MCPServer, MissingSkill, SkillCall, SkillItem } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Node {
  name: string;
  path: string;
  type: "file" | "dir";
  children: Node[];
}

function build(entries: string[]): Node[] {
  const root: Node[] = [];
  const dirs = new Map<string, Node>();

  function ensure(dir: string): Node[] {
    if (dirs.has(dir)) return dirs.get(dir)!.children;

    const parts = dir.split("/");
    let nodes = root;
    let cur = "";

    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!dirs.has(cur)) {
        const node: Node = { name: part, path: cur, type: "dir", children: [] };
        nodes.push(node);
        dirs.set(cur, node);
      }
      nodes = dirs.get(cur)!.children;
    }

    return nodes;
  }

  for (const entry of [...entries].sort()) {
    if (entry.endsWith("/")) {
      ensure(entry.slice(0, -1));
    } else {
      const parts = entry.split("/");
      let nodes = root;
      let cur = "";

      for (let i = 0; i < parts.length - 1; i++) {
        cur = cur ? `${cur}/${parts[i]}` : parts[i];
        if (!dirs.has(cur)) {
          const node: Node = { name: parts[i], path: cur, type: "dir", children: [] };
          nodes.push(node);
          dirs.set(cur, node);
        }
        nodes = dirs.get(cur)!.children;
      }

      const name = parts[parts.length - 1];
      if (name) nodes.push({ name, path: entry, type: "file", children: [] });
    }
  }

  sort(root);
  return root;
}

function sort(nodes: Node[]): void {
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  for (const node of nodes) {
    if (node.children.length > 0) sort(node.children);
  }
}

type Selected =
  | { skill: string; path: null }
  | { skill: string; path: string };

type Creating = {
  skill: string;
  dir: string;
  kind: "file" | "dir";
} | null;

type Deletion =
  | { kind: "skill"; skill: string }
  | { kind: "file"; skill: string; path: string }
  | { kind: "dir"; skill: string; path: string }
  | null;

function Overview({
  skills,
  missing,
  onSelect,
}: {
  skills: SkillItem[];
  missing: MissingSkill[];
  onSelect: (name: string) => void;
}) {
  const agg = React.useMemo(() => {
    const total = skills.reduce((sum, item) => sum + item.calls, 0);
    const used = skills.filter((item) => item.calls > 0);
    const ranked = [...used].sort((a, b) => b.calls - a.calls);
    const unused = skills.filter((item) => item.calls === 0);
    const recent = skills
      .filter((item) => item.last_used)
      .sort((a, b) => (a.last_used! < b.last_used! ? 1 : -1))
      .slice(0, 6);
    const missed = missing.reduce((sum, item) => sum + item.calls, 0);

    return {
      total,
      usedCount: used.length,
      ranked,
      top: ranked[0]?.calls ?? 0,
      unused,
      recent,
      missed,
    };
  }, [skills, missing]);

  if (skills.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-sm text-muted-foreground">
          {t('No skills yet — click "Create" or "Upload archive" on the left to get started')}
        </p>
      </div>
    );
  }

  const stats: { label: string; value: React.ReactNode; hint?: string }[] = [
    { label: t("Total skills"), value: skills.length, hint: t("{count} have been called", { count: agg.usedCount }) },
    { label: t("Total calls"), value: agg.total },
    {
      label: t("Unused"),
      value: agg.unused.length,
      hint: agg.unused.length > 0 ? t("never loaded by any agent") : t("all used"),
    },
    {
      label: t("Missed calls"),
      value: agg.missed,
      hint: missing.length > 0 ? t("{count} missing skills", { count: missing.length }) : t("none"),
    },
  ];

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div>
        <h2 className="text-base font-semibold">{t("Skill library overview")}</h2>
        <p className="text-muted-foreground text-sm">
          {t("Select a skill on the left to view details and call history, or get a quick picture of overall usage here.")}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-lg border p-3">
            <p className="text-2xl font-semibold tabular-nums">{stat.value}</p>
            <p className="text-xs font-medium">{stat.label}</p>
            {stat.hint && <p className="text-muted-foreground mt-0.5 text-[11px]">{stat.hint}</p>}
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <Label className="text-xs text-muted-foreground">{t("Call ranking")}</Label>
        {agg.ranked.length === 0 ? (
          <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-xs">
            {t("No skill call records yet.")}
          </p>
        ) : (
          <div className="space-y-1.5">
            {agg.ranked.slice(0, 8).map((item) => (
              <button
                key={item.name}
                type="button"
                onClick={() => onSelect(item.name)}
                className="group flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-muted"
              >
                <span className="w-40 shrink-0 truncate font-mono text-xs" title={item.name}>
                  {item.name}
                </span>
                <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-muted">
                  <span
                    className="absolute inset-y-0 left-0 rounded-full bg-primary/70"
                    style={{ width: `${agg.top > 0 ? (item.calls / agg.top) * 100 : 0}%` }}
                  />
                </span>
                <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {t("{count} calls", { count: item.calls })}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">{t("Recent calls")}</Label>
          {agg.recent.length === 0 ? (
            <p className="text-muted-foreground text-xs">{t("No records yet.")}</p>
          ) : (
            <div className="space-y-1">
              {agg.recent.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => onSelect(item.name)}
                  className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-muted"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={item.name}>
                    {item.name}
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    {formatShortDateTime(item.last_used, { seconds: false, empty: t("Never called") })}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">
            {t("Unused skills")}
            {agg.unused.length > 0 && <span className="ml-1 font-normal"> ({agg.unused.length})</span>}
          </Label>
          {agg.unused.length === 0 ? (
            <p className="text-muted-foreground text-xs">{t("All skills have been called.")}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {agg.unused.map((item) => (
                <button key={item.name} type="button" onClick={() => onSelect(item.name)} title={item.name}>
                  <Badge
                    variant="outline"
                    className="max-w-[12rem] cursor-pointer truncate font-mono text-xs font-normal hover:bg-muted"
                  >
                    {item.name}
                  </Badge>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function SkillsPage() {
  const [skills, setSkills] = React.useState<SkillItem[]>([]);
  const [agents, setAgents] = React.useState<Agent[]>([]);
  const [selected, setSelected] = React.useState<Selected | null>(null);
  const [visibility, setVisibility] = React.useState<Record<string, string[]>>({});
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());

  const [content, setContent] = React.useState("");
  const [loadingFile, setLoadingFile] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  const [creating, setCreating] = React.useState<Creating>(null);
  const [entryName, setEntryName] = React.useState("");
  const inlineRef = React.useRef<HTMLInputElement>(null);
  const cancelRef = React.useRef(false);

  const [newOpen, setNewOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [newDesc, setNewDesc] = React.useState("");
  const [newLicense, setNewLicense] = React.useState("");
  const [newCompat, setNewCompat] = React.useState("");
  const [newInst, setNewInst] = React.useState("");
  const [newMcps, setNewMcps] = React.useState<string[]>([]);
  const [newVis, setNewVis] = React.useState<string[]>([]);
  const [mcps, setMcps] = React.useState<MCPServer[]>([]);
  const [creatingSkill, setCreatingSkill] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const uploadRef = React.useRef<HTMLInputElement>(null);

  const [detailMcps, setDetailMcps] = React.useState<string[]>([]);
  const [pendingDel, setPendingDel] = React.useState<Deletion>(null);
  const [deleting, setDeleting] = React.useState(false);

  const [calls, setCalls] = React.useState<SkillCall[]>([]);
  const [loadingUsage, setLoadingUsage] = React.useState(false);
  const [missing, setMissing] = React.useState<MissingSkill[]>([]);

  const load = React.useCallback(() => {
    api.agents().then(setAgents).catch(() => {});
    api.mcpServers().then(setMcps).catch(() => {});
    api.missingSkills().then(setMissing).catch(() => {});
    api
      .skills()
      .then((list) => {
        setSkills(list);
        list.forEach((item) =>
          api
            .skillVisibility(item.name)
            .then((ids) => setVisibility((cur) => ({ ...cur, [item.name]: ids })))
            .catch(() => {}),
        );
      })
      .catch(() => {});
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  async function upload(file: File, overwrite = false) {
    setUploading(true);
    try {
      const res = await api.uploadSkill(file, overwrite);
      toast.success(t("Skill installed: {name} ({count} files)", { name: res.name, count: res.files }));
      load();
    } catch (err) {
      const msg = (err as Error).message;
      if (!overwrite && msg.includes("already exists")) {
        if (window.confirm(`${msg}\n\n${t("Overwrite the skill with the same name?")}`)) {
          await upload(file, true);
          return;
        }
      } else {
        toast.error(t("Upload failed: {error}", { error: msg }));
      }
    } finally {
      setUploading(false);
    }
  }

  function pickUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void upload(file);
  }

  React.useEffect(() => {
    if (creating) {
      setTimeout(() => inlineRef.current?.focus(), 20);
    }
  }, [creating]);

  React.useEffect(() => {
    if (!selected || selected.path !== null) return;
    const item = skills.find((entry) => entry.name === selected.skill);
    setDetailMcps(item?.mcps ?? []);
  }, [selected, skills]);

  React.useEffect(() => {
    if (!selected || selected.path !== null) {
      setCalls([]);
      return;
    }

    setLoadingUsage(true);
    api
      .skillUsage(selected.skill, 20)
      .then((res) => setCalls(res))
      .catch(() => setCalls([]))
      .finally(() => setLoadingUsage(false));
  }, [selected]);

  React.useEffect(() => {
    if (!selected || selected.path === null) {
      setContent("");
      setDirty(false);
      return;
    }

    setLoadingFile(true);
    api
      .readSkillFile(selected.skill, selected.path)
      .then((text) => {
        setContent(text);
        setDirty(false);
      })
      .catch(() => toast.error(t("Failed to read the file")))
      .finally(() => setLoadingFile(false));
  }, [selected]);

  function toggleExpand(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function ensureExpand(skill: string, dir: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.add(skill);
      if (dir) {
        let cur = "";
        for (const part of dir.split("/")) {
          cur = cur ? `${cur}/${part}` : part;
          next.add(`${skill}:${cur}`);
        }
      }
      return next;
    });
  }

  function startCreate(skill: string, dir: string, kind: "file" | "dir") {
    cancelRef.current = false;
    ensureExpand(skill, dir);
    setCreating({ skill, dir, kind });
    setEntryName("");
  }

  const creatingRef = React.useRef<Creating>(null);
  React.useEffect(() => {
    creatingRef.current = creating;
  }, [creating]);

  const entryRef = React.useRef("");
  React.useEffect(() => {
    entryRef.current = entryName;
  }, [entryName]);

  async function commitCreate() {
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }

    const cur = creatingRef.current;
    const name = entryRef.current.trim();
    setCreating(null);
    setEntryName("");
    if (!cur || !name) return;

    const full = cur.dir ? `${cur.dir}/${name}` : name;
    try {
      if (cur.kind === "dir") {
        await api.createSkillDir(cur.skill, full);
        toast.success(t("Folder created: {path}", { path: full }));
        ensureExpand(cur.skill, full);
      } else {
        await api.writeSkillFile(cur.skill, full, "");
        toast.success(t("File created: {path}", { path: full }));
        setSelected({ skill: cur.skill, path: full });
        ensureExpand(cur.skill, cur.dir);
      }
      load();
    } catch (err) {
      toast.error(t("Create failed: {error}", { error: (err as Error).message }));
    }
  }

  function cancelCreate() {
    cancelRef.current = true;
    setCreating(null);
    setEntryName("");
  }

  async function removePath(skill: string, path: string) {
    try {
      await api.deleteSkillPath(skill, path);
      toast.success(t("Deleted: {path}", { path }));
      if (selected?.skill === skill && selected.path === path) setSelected(null);
      load();
    } catch (err) {
      toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
    }
  }

  async function removeSkill(name: string) {
    try {
      await api.deleteSkill(name);
      toast.success(t("Skill deleted: {name}", { name }));
      if (selected?.skill === name) setSelected(null);
      load();
    } catch (err) {
      toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
    }
  }

  async function runDelete() {
    const item = pendingDel;
    if (!item) return;

    setDeleting(true);
    try {
      if (item.kind === "skill") await removeSkill(item.skill);
      else await removePath(item.skill, item.path);
    } finally {
      setDeleting(false);
      setPendingDel(null);
    }
  }

  async function save() {
    if (!selected || selected.path === null) return;

    setSaving(true);
    try {
      await api.writeSkillFile(selected.skill, selected.path, content);
      toast.success(t("Saved"));
      setDirty(false);
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  async function toggleMcp(skillName: string, mcpName: string, on: boolean) {
    const next = on ? [...detailMcps, mcpName] : detailMcps.filter((item) => item !== mcpName);
    setDetailMcps(next);

    try {
      await api.updateSkillMeta(skillName, { mcps: next });
      toast.success(on ? t('Linked "{name}"', { name: mcpName }) : t('Unlinked "{name}"', { name: mcpName }));
      load();
    } catch (err) {
      setDetailMcps(detailMcps);
      toast.error(t("Operation failed: {error}", { error: (err as Error).message }));
    }
  }

  async function toggleVis(skillName: string, agentId: string, agentName: string) {
    const on = (visibility[skillName] ?? []).includes(agentId);
    try {
      await api.toggleSkillVisibility(agentId, skillName, !on);
      toast.success(
        on
          ? t('Revoked visibility to "{name}"', { name: agentName })
          : t('Granted visibility to "{name}"', { name: agentName }),
      );
      const ids = await api.skillVisibility(skillName);
      setVisibility((cur) => ({ ...cur, [skillName]: ids }));
    } catch (err) {
      toast.error(t("Operation failed: {error}", { error: (err as Error).message }));
    }
  }

  async function create() {
    if (!newName.trim()) {
      toast.error(t("Please fill in the name"));
      return;
    }
    if (!newDesc.trim()) {
      toast.error(t("description is required"));
      return;
    }

    setCreatingSkill(true);
    try {
      const name = newName.trim();
      await api.createSkill({
        name,
        description: newDesc.trim(),
        license: newLicense.trim() || undefined,
        compatibility: newCompat.trim() || undefined,
        mcps: newMcps.length ? newMcps : undefined,
        instructions: newInst.trim() || undefined,
      });

      await Promise.all(newVis.map((id) => api.toggleSkillVisibility(id, name, true)));
      toast.success(t("Skill created"));
      setNewOpen(false);
      setNewName("");
      setNewDesc("");
      setNewLicense("");
      setNewCompat("");
      setNewInst("");
      setNewMcps([]);
      setNewVis([]);
      load();
    } catch (err) {
      toast.error(t("Create failed: {error}", { error: (err as Error).message }));
    } finally {
      setCreatingSkill(false);
    }
  }

  function inlineInput(indent: number) {
    return (
      <div key="__inline_create__" className="flex items-center gap-1 py-0.5 pr-2" style={{ paddingLeft: indent }}>
        {creating?.kind === "dir" ? (
          <FolderIcon className="size-3.5 shrink-0 text-amber-500" />
        ) : (
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <Input
          ref={inlineRef}
          className="h-6 flex-1 px-1 py-0 font-mono text-xs"
          placeholder={creating?.kind === "dir" ? "folder-name" : "filename.py"}
          value={entryName}
          onChange={(e) => setEntryName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              cancelRef.current = false;
              void commitCreate();
            }
            if (e.key === "Escape") cancelCreate();
          }}
          onBlur={() => {
            void commitCreate();
          }}
        />
      </div>
    );
  }

  function renderTree(nodes: Node[], skill: string, depth: number): React.ReactNode {
    const indent = 8 + (depth + 1) * 14;

    return nodes.map((node) => {
      if (node.type === "dir") {
        const key = `${skill}:${node.path}`;
        const open = expanded.has(key);

        return (
          <div key={node.path}>
            <div
              className="group relative flex cursor-pointer select-none items-center gap-1 rounded py-0.5 pr-1 text-sm hover:bg-muted"
              style={{ paddingLeft: indent }}
              onClick={() => toggleExpand(key)}
            >
              <ChevronRightIcon className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
              {open ? (
                <FolderOpenIcon className="size-3.5 shrink-0 text-amber-500" />
              ) : (
                <FolderIcon className="size-3.5 shrink-0 text-amber-500" />
              )}
              <span className="min-w-0 flex-1 truncate" title={node.path}>
                {node.name}
              </span>
              <span className="absolute inset-y-0 right-1 hidden items-center gap-0.5 rounded bg-muted pl-1 group-hover:flex">
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-5"
                  title={t("New file")}
                  onClick={(e) => {
                    e.stopPropagation();
                    startCreate(skill, node.path, "file");
                  }}
                >
                  <FilePlusIcon className="size-3 text-muted-foreground" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-5"
                  title={t("New folder")}
                  onClick={(e) => {
                    e.stopPropagation();
                    startCreate(skill, node.path, "dir");
                  }}
                >
                  <FolderPlusIcon className="size-3 text-muted-foreground" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-5"
                  title={t("Delete folder")}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPendingDel({ kind: "dir", skill, path: node.path });
                  }}
                >
                  <Trash2Icon className="size-3 text-destructive" />
                </Button>
              </span>
            </div>

            {open && (
              <>
                {renderTree(node.children, skill, depth + 1)}
                {creating?.skill === skill && creating.dir === node.path && inlineInput(indent + 14)}
              </>
            )}
          </div>
        );
      }

      const active = selected?.skill === skill && selected.path === node.path;

      return (
        <div
          key={node.path}
          className={cn(
            "group relative flex cursor-pointer select-none items-center gap-1 rounded py-0.5 pr-1 text-sm",
            active ? "bg-accent text-accent-foreground" : "hover:bg-muted",
          )}
          style={{ paddingLeft: indent + 16 }}
          onClick={() => setSelected({ skill, path: node.path })}
        >
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={node.path}>
            {node.name}
          </span>
          <span
            className={cn(
              "absolute inset-y-0 right-1 hidden items-center rounded pl-1 group-hover:flex",
              active ? "bg-accent" : "bg-muted",
            )}
          >
            <Button
              size="icon"
              variant="ghost"
              className="size-5"
              title={t("Delete file")}
              onClick={(e) => {
                e.stopPropagation();
                setPendingDel({ kind: "file", skill, path: node.path });
              }}
            >
              <Trash2Icon className="size-3 text-destructive" />
            </Button>
          </span>
        </div>
      );
    });
  }

  const currentSkill = selected ? (skills.find((item) => item.name === selected.skill) ?? null) : null;

  return (
    <div data-content-padding="false" className="flex flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-3 border-b px-4 py-2.5 lg:px-6">
        <div className="flex flex-col gap-0.5">
          <h1 className="text-sm font-semibold leading-tight">{t("Skill")}</h1>
          <p className="text-muted-foreground text-xs">{t("Skill library · agentskills.io spec · visibility granted per agent")}</p>
        </div>

        {missing.length > 0 && (
          <Popover>
            <PopoverTrigger asChild>
              <Button size="sm" variant="outline" className="ml-auto">
                <AlertTriangleIcon className="size-3.5 text-amber-500" />
                {t("{count} missed calls", { count: missing.length })}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80">
              <p className="mb-2 text-xs text-muted-foreground">
                {t("Skills agents invoke by name that do not exist in the library. Sorted by invocation count.")}
              </p>
              <div className="space-y-1">
                {missing.map((item) => (
                  <div key={item.skill} className="flex items-center gap-2 text-sm">
                    <code className="min-w-0 flex-1 truncate font-mono text-xs" title={item.skill}>
                      {item.skill}
                    </code>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {t("{count} calls", { count: item.calls })}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatShortDateTime(item.last_used, { seconds: false, empty: t("Never called") })}
                    </span>
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div className="flex w-64 shrink-0 flex-col border-r">
          <div className="flex flex-col gap-2 border-b p-2">
            <Button size="sm" variant="outline" className="w-full" onClick={() => setNewOpen(true)}>
              <PlusIcon className="size-3.5" />
              {t("Create skill")}
            </Button>
            <input ref={uploadRef} type="file" accept=".zip,application/zip" className="hidden" onChange={pickUpload} />
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              disabled={uploading}
              onClick={() => uploadRef.current?.click()}
              title={t("Upload a .zip archive containing SKILL.md")}
            >
              <UploadIcon className="size-3.5" />
              {uploading ? t("Uploading…") : t("Upload archive")}
            </Button>
          </div>

          <ScrollArea className="flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block">
            <div className="p-1">
              {skills.map((item) => {
                const open = expanded.has(item.name);
                const tree = build(item.files);
                const active = selected?.skill === item.name && selected.path === null;

                return (
                  <div key={item.name}>
                    <div
                      className={cn(
                        "group relative flex cursor-pointer select-none items-center gap-1 rounded px-2 py-1 text-sm",
                        active ? "bg-accent text-accent-foreground" : "hover:bg-muted",
                      )}
                      onClick={() => {
                        toggleExpand(item.name);
                        setSelected({ skill: item.name, path: null });
                      }}
                    >
                      <ChevronRightIcon className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
                      {open ? (
                        <FolderOpenIcon className="size-3.5 shrink-0 text-blue-500" />
                      ) : (
                        <FolderIcon className="size-3.5 shrink-0 text-blue-500" />
                      )}
                      <span className="min-w-0 flex-1 truncate font-semibold" title={item.name}>
                        {item.name}
                      </span>
                      {item.calls > 0 && (
                        <span
                          className="shrink-0 rounded bg-muted px-1 text-[10px] tabular-nums text-muted-foreground"
                          title={t("Called {count} times · last {time}", {
                            count: item.calls,
                            time: formatShortDateTime(item.last_used, { seconds: false, empty: t("Never called") }),
                          })}
                        >
                          {item.calls}
                        </span>
                      )}
                      <span
                        className={cn(
                          "absolute inset-y-0 right-1 hidden items-center gap-0.5 rounded pl-1 group-hover:flex",
                          active ? "bg-accent" : "bg-muted",
                        )}
                      >
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-5"
                          title={t("New file")}
                          onClick={(e) => {
                            e.stopPropagation();
                            startCreate(item.name, "", "file");
                          }}
                        >
                          <FilePlusIcon className="size-3 text-muted-foreground" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-5"
                          title={t("New folder")}
                          onClick={(e) => {
                            e.stopPropagation();
                            startCreate(item.name, "", "dir");
                          }}
                        >
                          <FolderPlusIcon className="size-3 text-muted-foreground" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-5"
                          title={t("Delete skill")}
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDel({ kind: "skill", skill: item.name });
                          }}
                        >
                          <Trash2Icon className="size-3 text-destructive" />
                        </Button>
                      </span>
                    </div>

                    {open && (
                      <>
                        {renderTree(tree, item.name, 0)}
                        {creating?.skill === item.name && creating.dir === "" && inlineInput(22)}
                      </>
                    )}
                  </div>
                );
              })}

              {skills.length === 0 && (
                <p className="p-3 text-xs text-muted-foreground">{t('No skills yet — click "Create" to get started')}</p>
              )}
            </div>
          </ScrollArea>
        </div>

        <div className="flex flex-1 flex-col overflow-auto p-4">
          {!selected && (
            <Overview
              skills={skills}
              missing={missing}
              onSelect={(name) => setSelected({ skill: name, path: null })}
            />
          )}

          {selected && selected.path === null && currentSkill && (
            <div className="max-w-5xl space-y-5">
              <div>
                <h2 className="font-mono text-base font-semibold">{currentSkill.name}</h2>
                {currentSkill.description && (
                  <p className="mt-1 text-sm text-muted-foreground">{currentSkill.description}</p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {currentSkill.license && (
                    <Badge variant="outline" className="text-xs font-normal">
                      {t("License: {license}", { license: currentSkill.license })}
                    </Badge>
                  )}
                  {currentSkill.compatibility && (
                    <Badge variant="secondary" className="text-xs font-normal">
                      {currentSkill.compatibility}
                    </Badge>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-6 lg:flex-row-reverse lg:items-start">
                <div className="space-y-2 lg:w-80 lg:shrink-0">
                  <Label className="text-xs text-muted-foreground">{t("Call stats")}</Label>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-md border p-2">
                      <p className="text-lg font-semibold tabular-nums">{currentSkill.calls}</p>
                      <p className="text-xs text-muted-foreground">{t("Total calls")}</p>
                    </div>
                    <div className="rounded-md border p-2">
                      <p className="text-lg font-semibold tabular-nums">{currentSkill.tasks}</p>
                      <p className="text-xs text-muted-foreground">{t("Tasks covered")}</p>
                    </div>
                    <div className="rounded-md border p-2">
                      <p
                        className="truncate text-sm font-medium"
                        title={formatShortDateTime(currentSkill.last_used, {
                          seconds: false,
                          empty: t("Never called"),
                        })}
                      >
                        {formatShortDateTime(currentSkill.last_used, { seconds: false, empty: t("Never called") })}
                      </p>
                      <p className="text-xs text-muted-foreground">{t("Last called")}</p>
                    </div>
                  </div>

                  {currentSkill.usage_agents.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-xs text-muted-foreground">{t("Called by:")}</span>
                      {currentSkill.usage_agents.map((agent) => (
                        <Badge key={agent} variant="secondary" className="text-xs font-normal">
                          {agent}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {loadingUsage ? (
                    <p className="text-xs text-muted-foreground">{t("Loading call details…")}</p>
                  ) : calls.length > 0 ? (
                    <div className="rounded-md border">
                      <div className="border-b px-2 py-1 text-xs text-muted-foreground">
                        {t("Last {count} calls", { count: calls.length })}
                      </div>
                      <div className="max-h-56 overflow-y-auto">
                        {calls.map((call, index) => (
                          <div key={`${call.ts}-${index}`} className="flex items-center gap-2 border-b px-2 py-1 text-xs last:border-b-0">
                            <span className="tabular-nums text-muted-foreground">
                              {formatShortDateTime(call.ts, { seconds: false, empty: t("Never called") })}
                            </span>
                            <Badge variant="outline" className="font-normal">
                              {call.agent_key || "—"}
                            </Badge>
                            <span className="ml-auto text-muted-foreground">
                              {call.task_id > 0 ? t("Task #{id}", { id: call.task_id }) : call.session_id ? t("Chat session") : "—"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("No call records yet.")}</p>
                  )}
                </div>

                <div className="space-y-5 lg:min-w-0 lg:flex-1">
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">
                      {t("Linked MCP")}
                      <span className="ml-1 font-normal"> {t("(tools are disclosed/unlocked only when the skill loads)")}</span>
                    </Label>
                    {mcps.length === 0 ? (
                      <p className="text-xs text-muted-foreground">{t('No MCP servers yet; add one on the "MCP" page.')}</p>
                    ) : (
                      <div className="flex flex-wrap gap-x-4 gap-y-2">
                        {mcps.map((mcp) => (
                          <label key={mcp.id} className="flex cursor-pointer items-center gap-2 text-sm">
                            <Checkbox
                              checked={detailMcps.includes(mcp.name)}
                              onCheckedChange={(on) => toggleMcp(currentSkill.name, mcp.name, !!on)}
                            />
                            {mcp.name}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">{t("Visibility (granted per agent)")}</Label>
                    <div className="space-y-2">
                      {agents.map((agent) => (
                        <label key={agent.key} className="flex cursor-pointer items-center gap-2 text-sm">
                          <Checkbox
                            checked={(visibility[currentSkill.name] ?? []).includes(agent.id)}
                            onCheckedChange={() => toggleVis(currentSkill.name, agent.id, agent.name)}
                          />
                          {agent.name}
                        </label>
                      ))}
                      {agents.length === 0 && <span className="text-xs text-muted-foreground">{t("(no agents)")}</span>}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {selected && selected.path !== null && (
            <div className="flex h-full flex-col gap-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{selected.skill}</span>
                <span>/</span>
                <span className="font-mono">{selected.path}</span>
                <Button size="sm" className="ml-auto" onClick={save} disabled={!dirty || saving}>
                  {saving ? t("Saving…") : t("Save")}
                </Button>
              </div>
              {loadingFile ? (
                <p className="text-xs text-muted-foreground">{t("Loading…")}</p>
              ) : (
                <Textarea
                  className="flex-1 resize-none font-mono text-xs"
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    setDirty(true);
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <AlertDialog open={!!pendingDel} onOpenChange={(open) => { if (!open) setPendingDel(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDel?.kind === "skill" && t('Delete skill "{name}"?', { name: pendingDel.skill })}
              {pendingDel?.kind === "dir" && t('Delete folder "{path}"?', { path: pendingDel.path })}
              {pendingDel?.kind === "file" && t('Delete file "{path}"?', { path: pendingDel.path })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDel?.kind === "skill"
                ? t("This deletes all of the skill's files, MCP links and visibility config. This action cannot be undone.")
                : pendingDel?.kind === "dir"
                  ? t("This also deletes all files under the folder. This action cannot be undone.")
                  : t("This action cannot be undone.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void runDelete();
              }}
            >
              {deleting ? t("Deleting…") : t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={newOpen} onOpenChange={setNewOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 data-[side=right]:sm:max-w-xl">
          <SheetHeader className="px-4 pt-4">
            <SheetTitle>{t("Create skill")}</SheetTitle>
          </SheetHeader>

          <Tabs defaultValue="basic" className="flex min-h-0 flex-1 flex-col">
            <TabsList className="mx-4 mt-3 shrink-0 justify-start">
              <TabsTrigger value="basic">{t("Basics")}</TabsTrigger>
              <TabsTrigger value="mcp">
                {t("Linked MCP")}
                {newMcps.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[10px] leading-none text-primary-foreground">
                    {newMcps.length}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="visibility">
                {t("Visibility")}
                {newVis.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[10px] leading-none text-primary-foreground">
                    {newVis.length}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="basic" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4 pt-4 data-[state=inactive]:hidden">
              <div className="grid gap-1.5">
                <Label htmlFor="sk-name">
                  {t("Name")} <span className="text-destructive">*</span>
                </Label>
                <Input id="sk-name" placeholder="sqli-deepdive" value={newName} onChange={(e) => setNewName(e.target.value)} />
                <p className="text-muted-foreground text-xs">{t("Lowercase letters / digits / hyphens, 1–64 characters")}</p>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="sk-desc">
                  {t("Description")} <span className="text-destructive">*</span>
                </Label>
                <Textarea
                  id="sk-desc"
                  rows={2}
                  className="resize-none"
                  placeholder={t("What this skill does and when to use it.")}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="sk-license" className="text-muted-foreground text-xs">
                    license
                  </Label>
                  <Input
                    id="sk-license"
                    placeholder={t("MIT / Proprietary")}
                    value={newLicense}
                    onChange={(e) => setNewLicense(e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="sk-compatibility" className="text-muted-foreground text-xs">
                    compatibility
                  </Label>
                  <Input
                    id="sk-compatibility"
                    placeholder={t("Requires sqlmap, python3")}
                    value={newCompat}
                    onChange={(e) => setNewCompat(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col gap-1.5">
                <Label htmlFor="sk-inst">
                  {t("Body")}{" "}
                  <span className="text-muted-foreground text-xs font-normal">{t("(skeleton generated automatically when empty)")}</span>
                </Label>
                <Textarea
                  id="sk-inst"
                  className="min-h-40 flex-1 resize-none font-mono text-sm leading-relaxed"
                  placeholder={t(
                    "## How to run\n\n1. Probe for errors first\n2. Distinguish blind injection types\n\nScripts go in the scripts/ directory.",
                  )}
                  value={newInst}
                  onChange={(e) => setNewInst(e.target.value)}
                />
              </div>
            </TabsContent>

            <TabsContent value="mcp" className="overflow-y-auto px-4 pb-4 pt-4 data-[state=inactive]:hidden">
              <p className="mb-3 text-xs text-muted-foreground">{t("The selected MCP's tools are disclosed and unlocked only when the skill loads.")}</p>
              {mcps.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('No MCP servers yet; add one on the "MCP" page.')}</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {mcps.map((mcp) => (
                    <label key={mcp.id} className="flex cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={newMcps.includes(mcp.name)}
                        onCheckedChange={(on) =>
                          setNewMcps((cur) => (on ? [...cur, mcp.name] : cur.filter((name) => name !== mcp.name)))
                        }
                      />
                      {mcp.name}
                    </label>
                  ))}
                </div>
              )}
            </TabsContent>

            <TabsContent value="visibility" className="overflow-y-auto px-4 pb-4 pt-4 data-[state=inactive]:hidden">
              <p className="mb-3 text-xs text-muted-foreground">{t("The selected agents will see this skill once it is created.")}</p>
              {agents.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("(no agents)")}</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {agents.map((agent) => (
                    <label key={agent.key} className="flex cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={newVis.includes(agent.id)}
                        onCheckedChange={(on) =>
                          setNewVis((cur) => (on ? [...cur, agent.id] : cur.filter((id) => id !== agent.id)))
                        }
                      />
                      {agent.name}
                    </label>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>

          <SheetFooter className="flex-row justify-end gap-2 border-t px-4 py-3">
            <Button variant="outline" onClick={() => setNewOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button onClick={create} disabled={creatingSkill}>
              {creatingSkill ? t("Creating…") : t("Create")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
