"use client";

import * as React from "react";
import { toast } from "sonner";
import { PlayIcon, PlusIcon, RotateCcwIcon, SaveIcon, SearchIcon, Trash2Icon } from "lucide-react";

import { useQueryState } from "@/hooks/use-query-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import type { Agent, Tool } from "@/lib/types";

const GATED = new Set(["traffic_search", "traffic_get"]);

type Row = {
  name: string;
  type: string;
  required: boolean;
  description: string;
  fallback: string;
  scalar: boolean;
  parent?: string;
};

type Kind = "shell" | "command" | "script" | "http";

type Exec = {
  command: string;
  code: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  timeout_ms: string;
  proxy: string;
  use_recording_proxy: boolean;
};

function flatten(schema: Record<string, unknown>): Row[] {
  const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set<string>((schema?.required as string[]) ?? []);
  const rows: Row[] = [];

  for (const [name, prop] of Object.entries(props)) {
    const type = String(prop?.type ?? "");
    const hasDef = prop != null && "default" in prop && prop.default != null;

    rows.push({
      name,
      type,
      required: required.has(name),
      description: String(prop?.description ?? ""),
      fallback: hasDef ? String(prop.default) : "",
      scalar: ["string", "integer", "number", "boolean"].includes(type),
    });

    if (type === "array") {
      const items = prop?.items as Record<string, unknown> | undefined;
      const subProps = items?.properties as Record<string, Record<string, unknown>> | undefined;
      const subReq = new Set<string>((items?.required as string[]) ?? []);

      if (subProps) {
        for (const [subName, subProp] of Object.entries(subProps)) {
          const subType = String(subProp?.type ?? "");
          const subHasDef = subProp != null && "default" in subProp && subProp.default != null;

          rows.push({
            name: subName,
            type: subType,
            required: subReq.has(subName),
            description: String(subProp?.description ?? ""),
            fallback: subHasDef ? String(subProp.default) : "",
            scalar: ["string", "integer", "number", "boolean"].includes(subType),
            parent: name,
          });
        }
      }
    }
  }

  return rows;
}

function coerce(type: string, raw: string): unknown {
  const text = raw.trim();
  if (text === "") return undefined;

  if (type === "integer" || type === "number") {
    const num = Number(text);
    return Number.isNaN(num) ? undefined : num;
  }

  if (type === "boolean") return text === "true";

  return raw;
}

function apply(schema: Record<string, unknown>, rows: Row[]): Record<string, unknown> {
  const next = structuredClone(schema ?? {});
  const props = (next.properties ?? {}) as Record<string, Record<string, unknown>>;

  for (const row of rows) {
    if (row.parent) {
      const parent = props[row.parent] as Record<string, unknown> | undefined;
      const items = parent?.items as Record<string, unknown> | undefined;
      const subProps = items?.properties as Record<string, Record<string, unknown>> | undefined;
      const subProp = subProps?.[row.name];

      if (!subProp) continue;

      subProp.description = row.description;

      if (row.scalar) {
        const val = coerce(row.type, row.fallback);
        if (val === undefined) delete subProp.default;
        else subProp.default = val;
      }
    } else {
      const prop = props[row.name];
      if (!prop) continue;

      prop.description = row.description;

      if (row.scalar) {
        const val = coerce(row.type, row.fallback);
        if (val === undefined) delete prop.default;
        else prop.default = val;
      }
    }
  }

  return next;
}

function Editor({
  tool,
  agents,
  capturing,
  onSaved,
  onClose,
}: {
  tool: Tool;
  agents: Agent[];
  capturing: boolean;
  onSaved: () => void;
  onClose: () => void;
}) {
  const gated = GATED.has(tool.key) && !capturing;
  const [description, setDescription] = React.useState(tool.description);
  const [bound, setBound] = React.useState<string[]>(tool.agents);
  const [enabled, setEnabled] = React.useState(tool.enabled);
  const [rows, setRows] = React.useState<Row[]>(() => flatten(tool.schema));
  const [saving, setSaving] = React.useState(false);

  const patch = (index: number, next: Partial<Row>) =>
    setRows((list) => list.map((row, idx) => (idx === index ? { ...row, ...next } : row)));

  const toggle = (key: string) =>
    setBound((list) => (list.includes(key) ? list.filter((item) => item !== key) : [...list, key]));

  async function save() {
    setSaving(true);

    try {
      await api.saveTool(tool.key, {
        description,
        schema: apply(tool.schema, rows),
        agents: bound,
        enabled,
      });

      toast.success(t('Tool "{key}" saved', { key: tool.key }));
      onSaved();
      onClose();
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    try {
      await api.resetTool(tool.key);
      toast.success(t('Restored "{key}" to the code default', { key: tool.key }));
      onSaved();
      onClose();
    } catch (err) {
      toast.error(t("Restore failed: {error}", { error: (err as Error).message }));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
        {gated && (
          <div className="border-amber-500/40 bg-amber-500/10 text-muted-foreground rounded-md border px-3 py-2 text-xs">
            {(() => {
              const [before, after] = t("This tool depends on {capture}.").split("{capture}");
              return (
                <>
                  {before}
                  <b>{t("traffic capture")}</b>
                  {after}
                </>
              );
            })()}{" "}
            {t('Enable traffic capture under "System settings" first before binding it to agents and enabling it.')}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="grid gap-1.5">
            <Label className="text-muted-foreground text-xs">{t("Bind agents (controls which agents get this tool)")}</Label>
            <div className="flex flex-wrap gap-3">
              {agents.map((agent) => (
                <label key={agent.key} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={bound.includes(agent.key)}
                    disabled={gated}
                    onCheckedChange={() => toggle(agent.key)}
                  />
                  {agent.name}
                  <span className="text-muted-foreground font-mono text-xs">{agent.key}</span>
                </label>
              ))}
              {agents.length === 0 && <span className="text-muted-foreground text-xs">{t("(no agents)")}</span>}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Switch checked={enabled} onCheckedChange={setEnabled} id={`en-${tool.key}`} />
            <Label htmlFor={`en-${tool.key}`} className="text-sm">
              {t("Enable")}
            </Label>
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label className="text-muted-foreground text-xs">{t("Tool description (sent to the model)")}</Label>
          <Textarea
            className="font-mono text-xs"
            rows={6}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div className="grid gap-2">
          <Label className="text-muted-foreground text-xs">
            {t("Parameters (name / type / required are read-only; description and default are editable)")}
          </Label>
          {rows.length === 0 && <span className="text-muted-foreground text-xs">{t("(no parameters)")}</span>}

          {rows.map((row, index) => (
            <div
              key={(row.parent ?? "") + "." + row.name}
              className={
                row.parent
                  ? "border-l-2 border-muted ml-3 pl-3 grid gap-2 py-2"
                  : "grid gap-2 rounded-md border p-3"
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                {row.parent && <span className="text-muted-foreground font-mono text-[10px]">↳</span>}
                <span className="font-mono text-sm">{row.name}</span>
                <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                  {row.type || "?"}
                </Badge>
                {row.required && (
                  <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                    {t("Required")}
                  </Badge>
                )}
                {row.parent && (
                  <span className="text-muted-foreground text-[10px]">{t("items sub-field")}</span>
                )}
              </div>

              <div className="grid gap-2">
                <div className="grid gap-1">
                  <Label className="text-muted-foreground text-[11px]">{t("Description")}</Label>
                  <Input
                    className="text-xs"
                    value={row.description}
                    onChange={(e) => patch(index, { description: e.target.value })}
                  />
                </div>

                <div className="grid gap-1">
                  <Label className="text-muted-foreground text-[11px]">{t("Default")}</Label>
                  <Input
                    className="text-xs"
                    placeholder={row.scalar ? t("(empty = no default)") : t("scalars only")}
                    disabled={!row.scalar}
                    value={row.fallback}
                    onChange={(e) => patch(index, { fallback: e.target.value })}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <Separator className="mt-4" />
      <div className="flex flex-wrap gap-2 p-4">
        <Button size="sm" onClick={save} disabled={saving}>
          <SaveIcon /> {t("Save")}
        </Button>
        <Button size="sm" variant="outline" onClick={reset}>
          <RotateCcwIcon /> {t("Restore defaults")}
        </Button>
      </div>
    </div>
  );
}

function Tile({ tool, onClick }: { tool: Tool; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="hover:border-primary/50 hover:bg-muted/40 focus-visible:ring-ring flex flex-col gap-2 rounded-lg border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-medium">{tool.key}</span>
        {tool.system ? (
          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
            {t("System")}
          </Badge>
        ) : (
          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
            {t("Custom · {kind}", { kind: tool.kind ?? "" })}
          </Badge>
        )}
        {tool.deferred && (
          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
            {t("deferred")}
          </Badge>
        )}
        {!tool.enabled && (
          <Badge variant="outline" className="text-destructive px-1.5 py-0 text-[10px]">
            {t("Disabled")}
          </Badge>
        )}
        <Badge
          variant="secondary"
          className="ml-auto px-1.5 py-0 text-[10px] tabular-nums"
          title={t("{count} calls in total", { count: tool.calls ?? 0 })}
        >
          {t("{count} calls", { count: tool.calls ?? 0 })}
        </Badge>
      </div>

      <p className="text-muted-foreground line-clamp-1 h-4 text-xs">
        {tool.description || t("(no description)")}
      </p>

      <div className="mt-auto flex flex-wrap gap-1 pt-1">
        {tool.agents.length === 0 && (
          <span className="text-muted-foreground text-[10px]">{t("(no agents bound)")}</span>
        )}
        {tool.agents.map((agent) => (
          <Badge key={agent} variant="outline" className="px-1.5 py-0 text-[10px]">
            {agent}
          </Badge>
        ))}
      </div>
    </button>
  );
}

export default function ToolsPage() {
  const [tab, setTab] = useQueryState("tab", "system", ["system", "custom"]);
  const [tools, setTools] = React.useState<Tool[]>([]);
  const [agents, setAgents] = React.useState<Agent[]>([]);
  const [capturing, setCapturing] = React.useState(false);
  const [activeKey, setActiveKey] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<Tool | "new" | null>(null);
  const [query, setQuery] = React.useState("");

  const reload = React.useCallback(() => {
    api.tools().then(setTools).catch(() => setTools([]));
  }, []);

  React.useEffect(() => {
    reload();
    api.agents().then(setAgents).catch(() => {});
    api.settings().then((res) => setCapturing(!!res.traffic_capture)).catch(() => {});
  }, [reload]);

  const selected = tools.find((item) => item.key === activeKey) ?? null;

  const match = React.useCallback(
    (item: Tool) => {
      const needle = query.trim().toLowerCase();
      if (!needle) return true;

      return (
        item.key.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.agents.some((agent) => agent.toLowerCase().includes(needle))
      );
    },
    [query],
  );

  const sysTools = tools.filter((item) => item.system && match(item));
  const customTools = tools.filter((item) => !item.system && match(item));
  const sysCount = tools.filter((item) => item.system).length;
  const customCount = tools.filter((item) => !item.system).length;
  const open = (item: Tool) => (item.system ? setActiveKey(item.key) : setEditing(item));

  return (
    <div className="flex flex-1 flex-col gap-4 md:gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t("Tools")}</h1>
          <p className="text-muted-foreground text-sm">
            {t("Descriptions/bindings for system tools, plus custom tools (command/script/http)")}
          </p>
        </div>

        <div className="relative w-64">
          <SearchIcon className="text-muted-foreground absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2" />
          <Input
            className="h-8 pl-8 text-sm"
            placeholder={t("Search tool name, description, agent…")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="system">{t("System tools")}</TabsTrigger>
          <TabsTrigger value="custom">{t("Custom tools")}</TabsTrigger>
        </TabsList>

        <TabsContent value="system">
          <Card>
            <CardHeader>
              <CardTitle>{t("System tools")}</CardTitle>
              <CardDescription>
                {query.trim()
                  ? t(
                      "{count} / {total} matching; click a card to edit the description, parameter defaults and agent bindings",
                      { count: sysTools.length, total: sysCount },
                    )
                  : t("{total} total; click a card to edit the description, parameter defaults and agent bindings", {
                      total: sysCount,
                    })}
              </CardDescription>
            </CardHeader>

            <CardContent>
              {sysTools.length === 0 ? (
                <p className="text-muted-foreground py-6 text-center text-sm">
                  {query.trim() ? t("No matching system tools") : t("(no system tools yet, waiting for the backend seed)")}
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {sysTools.map((item) => (
                    <Tile key={item.key} tool={item} onClick={() => open(item)} />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="custom">
          <Card>
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle>{t("Custom tools")}</CardTitle>
                  <CardDescription>
                    {query.trim()
                      ? t("shell/command/script/http, {count} / {total} matching; click a card to edit", {
                          count: customTools.length,
                          total: customCount,
                        })
                      : t(
                          "shell (bash declaration) / command (command template) / script (Python) / http (API), {total} total; click a card to edit",
                          { total: customCount },
                        )}
                  </CardDescription>
                </div>

                <Button size="sm" onClick={() => setEditing("new")}>
                  <PlusIcon /> {t("Create custom tool")}
                </Button>
              </div>
            </CardHeader>

            <CardContent>
              {customTools.length === 0 ? (
                <p className="text-muted-foreground py-6 text-center text-sm">
                  {query.trim() ? t("No matching custom tools") : t("(no custom tools yet; click 'Create custom tool' in the top right)")}
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {customTools.map((item) => (
                    <Tile key={item.key} tool={item} onClick={() => open(item)} />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Sheet open={!!selected} onOpenChange={(flag) => !flag && setActiveKey(null)}>
        <SheetContent
          side="right"
          className="gap-0 p-0 data-[side=right]:w-[30vw] data-[side=right]:sm:max-w-[30vw]"
        >
          {selected && (
            <>
              <SheetHeader className="px-4">
                <SheetTitle className="font-mono">{selected.key}</SheetTitle>
                <SheetDescription>{t("Edit the description, parameter defaults and agent bindings")}</SheetDescription>
              </SheetHeader>
              <Editor
                key={selected.key}
                tool={selected}
                agents={agents}
                capturing={capturing}
                onSaved={reload}
                onClose={() => setActiveKey(null)}
              />
            </>
          )}
        </SheetContent>
      </Sheet>

      <Custom
        edit={editing}
        agents={agents}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    </div>
  );
}

function Custom({
  edit,
  agents,
  onClose,
  onSaved,
}: {
  edit: Tool | "new" | null;
  agents: Agent[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const fresh = edit === "new";
  const tool = edit && edit !== "new" ? edit : null;
  const [key, setKey] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [kind, setKind] = React.useState<Kind>("shell");
  const [exec, setExec] = React.useState<Exec>({
    command: "",
    code: "",
    method: "GET",
    url: "",
    headers: "",
    body: "",
    timeout_ms: "",
    proxy: "",
    use_recording_proxy: false,
  });
  const [schemaRaw, setSchemaRaw] = React.useState("");
  const [bound, setBound] = React.useState<string[]>([]);
  const [deferred, setDeferred] = React.useState(false);
  const [enabled, setEnabled] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [paramsRaw, setParamsRaw] = React.useState("");
  const [testing, setTesting] = React.useState(false);
  const [result, setResult] = React.useState<{ output: string; is_error: boolean } | null>(null);

  React.useEffect(() => {
    if (!edit) return;

    setParamsRaw("");
    setResult(null);

    if (edit === "new") {
      setKey("");
      setDescription("");
      setKind("shell");
      setExec({
        command: "",
        code: "",
        method: "GET",
        url: "",
        headers: "",
        body: "",
        timeout_ms: "",
        proxy: "",
        use_recording_proxy: false,
      });
      setSchemaRaw("");
      setBound([]);
      setDeferred(false);
      setEnabled(true);
      return;
    }

    const raw = (edit.exec ?? {}) as Record<string, unknown>;
    setKey(edit.key);
    setDescription(edit.description);
    setKind((edit.kind as Kind) ?? "shell");
    setExec({
      command: String(raw.command ?? ""),
      code: String(raw.code ?? ""),
      method: String(raw.method ?? "GET"),
      url: String(raw.url ?? ""),
      headers: raw.headers ? JSON.stringify(raw.headers, null, 2) : "",
      body: String(raw.body ?? ""),
      timeout_ms: raw.timeout_ms ? String(raw.timeout_ms) : "",
      proxy: String(raw.proxy ?? ""),
      use_recording_proxy: !!raw.use_recording_proxy,
    });
    setSchemaRaw(edit.schema && Object.keys(edit.schema).length ? JSON.stringify(edit.schema, null, 2) : "");
    setBound(edit.agents ?? []);
    setDeferred(!!edit.deferred);
    setEnabled(edit.enabled);
  }, [edit]);

  const toggle = (item: string) =>
    setBound((list) => (list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item]));

  function build(): Record<string, unknown> {
    if (kind === "shell") return {};

    const timeout = exec.timeout_ms ? Number(exec.timeout_ms) : undefined;
    if (kind === "command") return { command: exec.command, timeout_ms: timeout };
    if (kind === "script") return { code: exec.code, timeout_ms: timeout };

    let headers: Record<string, string> = {};
    if (exec.headers.trim()) {
      try {
        headers = JSON.parse(exec.headers);
      } catch {}
    }

    return {
      method: exec.method,
      url: exec.url,
      headers,
      body: exec.body,
      timeout_ms: timeout,
      proxy: exec.proxy,
      use_recording_proxy: exec.use_recording_proxy,
    };
  }

  async function save() {
    if (fresh && !/^[a-z][a-z0-9_]*$/.test(key.trim())) {
      toast.error(t("key must start with a lowercase letter and contain only lowercase letters/digits/underscores"));
      return;
    }

    let schema: Record<string, unknown> = {};
    if (schemaRaw.trim()) {
      try {
        schema = JSON.parse(schemaRaw);
      } catch {
        toast.error(t("Invalid parameter JSON Schema"));
        return;
      }
    }

    if (kind === "http" && exec.headers.trim()) {
      try {
        JSON.parse(exec.headers);
      } catch {
        toast.error(t("Invalid headers JSON"));
        return;
      }
    }

    if (kind === "http") {
      const props = (schema as { properties?: Record<string, unknown> }).properties;
      if (!props || Object.keys(props).length === 0) {
        toast.error(t("http tools must provide a parameter JSON Schema (with properties; cannot be empty)"));
        return;
      }
    }

    setSaving(true);
    const payload = {
      description,
      schema: kind === "shell" ? {} : schema,
      agents: bound,
      enabled,
      kind,
      exec: build(),
      deferred: kind === "shell" ? false : deferred,
    };

    try {
      if (fresh) await api.createCustomTool({ key: key.trim(), ...payload });
      else await api.updateCustomTool(tool!.key, payload);

      toast.success(fresh ? t("Custom tool created") : t("Saved"));
      onSaved();
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!tool) return;

    try {
      await api.deleteCustomTool(tool.key);
      toast.success(t("Deleted"));
      onSaved();
    } catch (err) {
      toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
    }
  }

  async function test() {
    let params: Record<string, unknown> = {};
    if (paramsRaw.trim()) {
      try {
        params = JSON.parse(paramsRaw);
      } catch {
        toast.error(t("Invalid test parameter JSON"));
        return;
      }
    }

    if (kind === "http" && exec.headers.trim()) {
      try {
        JSON.parse(exec.headers);
      } catch {
        toast.error(t("Invalid headers JSON"));
        return;
      }
    }

    setTesting(true);
    setResult(null);

    try {
      const res = await api.testCustomTool({ key: tool?.key, kind, exec: build(), params });
      setResult(res);
    } catch (err) {
      setResult({ output: (err as Error).message, is_error: true });
    } finally {
      setTesting(false);
    }
  }

  return (
    <Sheet open={!!edit} onOpenChange={(flag) => !flag && onClose()}>
      <SheetContent
        side="right"
        className="flex flex-col gap-0 p-0 data-[side=right]:w-[45vw] data-[side=right]:sm:max-w-[45vw] data-[side=right]:min-w-[480px]"
      >
        <SheetHeader className="px-4">
          <SheetTitle>{fresh ? t("Create custom tool") : t("Edit {key}", { key: tool?.key ?? "" })}</SheetTitle>
          <SheetDescription>
            {t(
              "shell = a bash environment declaration (name + description only, telling the model bash is available); command/script/http need an execution spec.",
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
          <div className="grid gap-1.5">
            <Label className="text-xs">{t("Key")}</Label>
            <Input
              className="font-mono"
              placeholder={t("e.g. nmap_scan")}
              value={key}
              disabled={!fresh}
              onChange={(e) => setKey(e.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label className="text-xs">{t("Description (sent to the model)")}</Label>
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          <div className="grid gap-1.5">
            <Label className="text-xs">{t("Type")}</Label>
            <Select value={kind} onValueChange={(val) => setKind(val as Kind)}>
              <SelectTrigger className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="shell">{t("shell (bash environment declaration)")}</SelectItem>
                <SelectItem value="command">{t("command (shell command template)")}</SelectItem>
                <SelectItem value="script">{t("script (Python script)")}</SelectItem>
                <SelectItem value="http">{t("http (API request)")}</SelectItem>
              </SelectContent>
            </Select>

            {kind === "shell" && (
              <p className="text-muted-foreground text-xs">
                {t(
                  'Suited to well-known tools like nmap, sqlmap, ffuf — the model already knows their usage; you only need to declare "can be invoked in bash". The name + description are appended to the Bash tool\'s description.',
                )}
              </p>
            )}
          </div>

          {kind === "command" && (
            <div className="grid gap-1.5">
              <Label className="text-xs">{t("Command template (placeholder {param}, e.g. nmap -p {ports} {target})")}</Label>
              <Textarea
                className="font-mono text-xs"
                rows={2}
                value={exec.command}
                onChange={(e) => setExec({ ...exec, command: e.target.value })}
              />
            </div>
          )}

          {kind === "script" && (
            <div className="grid gap-1.5">
              <Label className="text-xs">{t('Python body (params arrive via stdin JSON / os.environ["TOOL_X"])')}</Label>
              <Textarea
                className="font-mono text-xs"
                rows={10}
                value={exec.code}
                placeholder={"import json,sys\nargs=json.load(sys.stdin)\nprint(...)"}
                onChange={(e) => setExec({ ...exec, code: e.target.value })}
              />
            </div>
          )}

          {kind === "http" && (
            <div className="grid gap-2">
              <div className="flex gap-2">
                <div className="grid gap-1.5">
                  <Label className="text-xs">{t("Method")}</Label>
                  <Input
                    className="w-24"
                    value={exec.method}
                    onChange={(e) => setExec({ ...exec, method: e.target.value })}
                  />
                </div>
                <div className="grid flex-1 gap-1.5">
                  <Label className="text-xs">{t("URL (may contain {param})")}</Label>
                  <Input
                    className="font-mono text-xs"
                    value={exec.url}
                    onChange={(e) => setExec({ ...exec, url: e.target.value })}
                  />
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label className="text-xs">{t("Headers (JSON, may contain {param})")}</Label>
                <Textarea
                  className="font-mono text-xs"
                  rows={2}
                  value={exec.headers}
                  placeholder={'{"Authorization": "Bearer {token}"}'}
                  onChange={(e) => setExec({ ...exec, headers: e.target.value })}
                />
              </div>

              <div className="grid gap-1.5">
                <Label className="text-xs">{t("Body (may contain {param})")}</Label>
                <Textarea
                  className="font-mono text-xs"
                  rows={2}
                  value={exec.body}
                  onChange={(e) => setExec({ ...exec, body: e.target.value })}
                />
              </div>

              <div className="flex items-center gap-4">
                <div className="grid gap-1.5">
                  <Label className="text-xs">{t("Proxy URL (empty = direct)")}</Label>
                  <Input
                    className="font-mono text-xs w-56"
                    value={exec.proxy}
                    onChange={(e) => setExec({ ...exec, proxy: e.target.value })}
                  />
                </div>
                <label className="mt-4 flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={exec.use_recording_proxy}
                    onCheckedChange={(val) => setExec({ ...exec, use_recording_proxy: !!val })}
                  />
                  {t("Use recording proxy")}
                </label>
              </div>
            </div>
          )}

          {kind !== "shell" && (
            <div className="flex items-center gap-3">
              <div className="grid gap-1.5">
                <Label className="text-xs">{t("Timeout (ms, empty = default)")}</Label>
                <Input
                  type="number"
                  className="w-32"
                  value={exec.timeout_ms}
                  onChange={(e) => setExec({ ...exec, timeout_ms: e.target.value })}
                />
              </div>
            </div>
          )}

          {kind !== "shell" && (
            <div className="grid gap-1.5">
              <Label className="text-xs">
                {kind === "http"
                  ? t("Parameter JSON Schema (required for http tools, must include properties)")
                  : t("Parameter JSON Schema (empty = a thin {args} shell is generated automatically)")}
              </Label>
              <Textarea
                className="font-mono text-xs"
                rows={4}
                value={schemaRaw}
                placeholder={'{"type":"object","properties":{"target":{"type":"string"}},"required":["target"]}'}
                onChange={(e) => setSchemaRaw(e.target.value)}
              />
            </div>
          )}

          <div className="grid gap-1.5">
            <Label className="text-muted-foreground text-xs">{t("Bind agents")}</Label>
            <div className="flex flex-wrap gap-3">
              {agents.map((agent) => (
                <label key={agent.key} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={bound.includes(agent.key)} onCheckedChange={() => toggle(agent.key)} />
                  {agent.name}
                  <span className="text-muted-foreground font-mono text-xs">{agent.key}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-6">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={enabled} onCheckedChange={setEnabled} /> {t("Enable")}
            </label>
            {kind !== "shell" && (
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={deferred} onCheckedChange={setDeferred} />{" "}
                {t("deferred (enable only for many rarely-used tools)")}
              </label>
            )}
          </div>

          {kind !== "shell" && (
            <div className="grid gap-1.5 rounded-md border p-3">
              <Label className="text-xs font-medium">{t("Test run (uses the current form, nothing is saved)")}</Label>
              <Textarea
                className="font-mono text-xs"
                rows={2}
                value={paramsRaw}
                placeholder={t('Sample params JSON, e.g. {"target":"example.com"}')}
                onChange={(e) => setParamsRaw(e.target.value)}
              />
              <div>
                <Button size="sm" variant="outline" onClick={test} disabled={testing}>
                  <PlayIcon /> {testing ? t("Running…") : t("Test run")}
                </Button>
              </div>
              {result && (
                <pre
                  className={
                    "max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 font-mono text-xs " +
                    (result.is_error ? "text-destructive" : "")
                  }
                >
                  {result.output || t("(no output)")}
                </pre>
              )}
            </div>
          )}
        </div>

        <Separator />
        <div className="flex items-center gap-2 p-4">
          <Button size="sm" onClick={save} disabled={saving}>
            <SaveIcon /> {fresh ? t("Create") : t("Save")}
          </Button>
          {!fresh && (
            <Button size="sm" variant="outline" className="text-destructive" onClick={remove}>
              <Trash2Icon /> {t("Delete")}
            </Button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
