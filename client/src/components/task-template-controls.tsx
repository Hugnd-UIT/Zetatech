"use client";

import * as React from "react";

import { LibraryIcon, PlusIcon, SaveIcon, Settings2Icon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";

import { AssetInterceptRulesEditor } from "@/components/asset-intercept-rules-editor";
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
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import type { AssetInterceptRuleInput, TaskCategory, TaskTemplate } from "@/lib/types";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

interface Draft {
  name: string;
  description: string;
  goal: string;
  categoryID: number | null;
  rules: AssetInterceptRuleInput[];
}

type Seed = Pick<Draft, "description" | "goal" | "categoryID" | "rules">;

interface ManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: TaskTemplate[];
  seed: Seed | null;
  onCreated: (template: TaskTemplate) => void;
  onUpdated: (template: TaskTemplate) => void;
  onDeleted: (id: number) => void;
}

const empty = (): Draft => ({
  name: "",
  description: "",
  goal: "",
  categoryID: null,
  rules: [],
});

function toDraft(template: TaskTemplate): Draft {
  return {
    name: template.name,
    description: template.description,
    goal: template.goal,
    categoryID: template.category_id ?? null,
    rules: template.intercept_rules ?? [],
  };
}

function TaskTemplateManager({
  open,
  onOpenChange,
  templates,
  seed,
  onCreated,
  onUpdated,
  onDeleted,
}: ManagerProps) {
  const [selectedID, setSelectedID] = React.useState<number | null>(null);
  const [draft, setDraft] = React.useState<Draft>(empty);
  const [saving, setSaving] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [categories, setCategories] = React.useState<TaskCategory[]>([]);
  const wasOpen = React.useRef(false);

  React.useEffect(() => {
    if (!open) return;
    api
      .taskCategories()
      .then(setCategories)
      .catch(() => setCategories([]));
  }, [open]);

  React.useEffect(() => {
    if (open && !wasOpen.current) {
      if (seed) {
        setSelectedID(null);
        setDraft({
          name: "",
          description: seed.description,
          goal: seed.goal,
          categoryID: seed.categoryID,
          rules: seed.rules,
        });
      } else if (templates[0]) {
        setSelectedID(templates[0].id);
        setDraft(toDraft(templates[0]));
      } else {
        setSelectedID(null);
        setDraft(empty());
      }
    }
    wasOpen.current = open;
  }, [open, seed, templates]);

  const select = (template: TaskTemplate) => {
    setSelectedID(template.id);
    setDraft(toDraft(template));
  };

  const reset = () => {
    setSelectedID(null);
    setDraft(empty());
  };

  const update = (field: "name" | "description" | "goal", value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const patch = (next: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...next }));
  };

  async function save() {
    const input = {
      name: draft.name.trim(),
      description: draft.description.trim(),
      goal: draft.goal.trim(),
      category_id: draft.categoryID,
      intercept_rules: draft.rules
        .map((rule) => ({ ...rule, pattern: rule.pattern.trim() }))
        .filter((rule) => rule.pattern !== ""),
    };

    if (!input.name || !input.description || !input.goal) {
      toast.error(t("Fill in the template name, description, and goal"));
      return;
    }

    setSaving(true);
    try {
      if (selectedID == null) {
        const created = await api.createTaskTemplate(input);
        onCreated(created);
        setSelectedID(created.id);
        setDraft(toDraft(created));
        toast.success(t("Template created"));
      } else {
        const updated = await api.updateTaskTemplate(selectedID, input);
        onUpdated(updated);
        setDraft(toDraft(updated));
        toast.success(t("Template updated"));
      }
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (selectedID == null) return;

    const deletedID = selectedID;
    setDeleting(true);

    try {
      await api.deleteTaskTemplate(deletedID);
      onDeleted(deletedID);

      const next = templates.find((item) => item.id !== deletedID);
      if (next) {
        setSelectedID(next.id);
        setDraft(toDraft(next));
      } else {
        reset();
      }

      setConfirm(false);
      toast.success(t("Template deleted"));
    } catch (err) {
      toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
    } finally {
      setDeleting(false);
    }
  }

  let label = saving ? t("Saving") : t("Save changes");
  if (!saving && selectedID == null) label = t("Create template");

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="grid h-full w-full! max-w-none! grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:w-[48rem]! sm:max-w-[48rem]!">
          <SheetHeader className="border-b px-6 py-5">
            <SheetTitle>{t("Task template management")}</SheetTitle>
            <SheetDescription>
              {t(
                "Templates store the description, goal, category, and task-level intercept/allow rules; edits do not affect already-created tasks.",
              )}
            </SheetDescription>
          </SheetHeader>

          <div className="grid min-h-0 overflow-y-auto lg:grid-cols-[15rem_minmax(0,1fr)] lg:overflow-hidden">
            <div className="flex min-h-0 flex-col border-b p-3 lg:border-r lg:border-b-0">
              <Button type="button" variant="outline" className="w-full" onClick={reset}>
                <PlusIcon data-icon="inline-start" />
                {t("Create template")}
              </Button>

              <ScrollArea className="mt-2 max-h-44 lg:max-h-none lg:flex-1">
                <div className="flex flex-col gap-1 pr-2">
                  {templates.length === 0 && (
                    <p className="px-2 py-6 text-center text-muted-foreground text-sm">{t("No templates yet")}</p>
                  )}

                  {templates.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={cn(
                        "min-w-0 rounded-md px-2.5 py-2 text-left transition-colors",
                        selectedID === item.id ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
                      )}
                      onClick={() => select(item)}
                    >
                      <span className="block truncate font-medium text-sm">{item.name}</span>
                      <span className="block truncate text-muted-foreground text-xs">{item.description}</span>
                    </button>
                  ))}
                </div>
              </ScrollArea>
            </div>

            <ScrollArea className="min-h-0">
              <FieldGroup className="p-6">
                <Field>
                  <FieldLabel htmlFor="task-template-name">{t("Template name")}</FieldLabel>
                  <Input
                    id="task-template-name"
                    value={draft.name}
                    maxLength={120}
                    placeholder={t("e.g. External web penetration testing")}
                    onChange={(event) => update("name", event.target.value)}
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="task-template-description">{t("Description")}</FieldLabel>
                  <Textarea
                    id="task-template-description"
                    className="min-h-28"
                    value={draft.description}
                    placeholder={t("Test target and background")}
                    onChange={(event) => update("description", event.target.value)}
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="task-template-goal">{t("Goal")}</FieldLabel>
                  <Textarea
                    id="task-template-goal"
                    className="min-h-28"
                    value={draft.goal}
                    placeholder={t("Goals the task needs to achieve")}
                    onChange={(event) => update("goal", event.target.value)}
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="task-template-category">{t("Task category")}</FieldLabel>
                  <NativeSelect
                    id="task-template-category"
                    className="w-full"
                    value={draft.categoryID == null ? "" : String(draft.categoryID)}
                    onChange={(event) =>
                      patch({ categoryID: event.target.value === "" ? null : Number(event.target.value) })
                    }
                  >
                    <NativeSelectOption value="">{t("Uncategorized")}</NativeSelectOption>
                    {categories.map((category) => (
                      <NativeSelectOption key={category.id} value={String(category.id)}>
                        {category.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <FieldDescription>{t("This category is prefilled when the template is applied (still editable).")}</FieldDescription>
                </Field>

                <Field>
                  <FieldLabel>{t("Task-level intercept / allow rules")}</FieldLabel>
                  <AssetInterceptRulesEditor
                    value={draft.rules}
                    onChange={(rules) => patch({ rules })}
                  />
                  <FieldDescription>
                    {t("These task-level rules are prefilled when the template is applied (intercept/allow, effective only for new tasks, never global).")}
                  </FieldDescription>
                </Field>
              </FieldGroup>
            </ScrollArea>
          </div>

          <SheetFooter className="border-t px-6 py-4 sm:flex-row sm:items-center">
            {selectedID != null && (
              <Button type="button" variant="destructive" className="sm:mr-auto" onClick={() => setConfirm(true)}>
                <Trash2Icon data-icon="inline-start" />
                {t("Delete template")}
              </Button>
            )}

            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("Close")}
            </Button>

            <Button type="button" disabled={saving} onClick={() => void save()}>
              {saving ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
              {label}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Delete template "{name}"?', { name: draft.name || t("Untitled template") })}</AlertDialogTitle>
            <AlertDialogDescription>{t("Tasks already created from this template are not affected.")}</AlertDialogDescription>
          </AlertDialogHeader>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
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

interface ControlsProps {
  description: string;
  goal: string;
  categoryID?: number;
  interceptRules?: AssetInterceptRuleInput[];
  selectedTemplateID: number | null;
  onSelectedTemplateIDChange: (id: number | null) => void;
  onApply: (template: TaskTemplate) => void;
  portalContainer?: React.RefObject<HTMLElement | null>;
}

export function TaskTemplateControls({
  description,
  goal,
  categoryID,
  interceptRules,
  selectedTemplateID,
  onSelectedTemplateIDChange,
  onApply,
  portalContainer,
}: ControlsProps) {
  const [templates, setTemplates] = React.useState<TaskTemplate[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [input, setInput] = React.useState("");
  const [pending, setPending] = React.useState<TaskTemplate | null>(null);
  const [managerOpen, setManagerOpen] = React.useState(false);
  const [seed, setSeed] = React.useState<Seed | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      setTemplates(await api.taskTemplates());
    } catch (err) {
      setTemplates([]);
      toast.error(t("Failed to load templates: {error}", { error: (err as Error).message }));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const selected = React.useMemo(
    () => templates.find((item) => item.id === selectedTemplateID) ?? null,
    [selectedTemplateID, templates],
  );

  React.useEffect(() => {
    setInput(selected?.name ?? "");
  }, [selected]);

  const apply = (template: TaskTemplate) => {
    onApply(template);
    onSelectedTemplateIDChange(template.id);
    setPending(null);
  };

  const choose = (template: TaskTemplate | null) => {
    if (!template) {
      setInput("");
      onSelectedTemplateIDChange(null);
      return;
    }

    setInput(template.name);
    const hasContent = description.trim() !== "" || goal.trim() !== "";
    const changed = description !== template.description || goal !== template.goal;

    if (hasContent && changed) {
      setPending(template);
      return;
    }

    apply(template);
  };

  const openManager = (nextSeed: Seed | null) => {
    setSeed(nextSeed);
    setManagerOpen(true);
  };

  const upsert = (template: TaskTemplate) => {
    setTemplates((current) => [template, ...current.filter((item) => item.id !== template.id)]);
  };

  const remove = (id: number) => {
    setTemplates((current) => current.filter((item) => item.id !== id));
    if (selectedTemplateID === id) onSelectedTemplateIDChange(null);
  };

  let placeholder = loading ? t("Loading templates") : t("No task templates yet");
  if (!loading && templates.length > 0) placeholder = t("Search and select a task template");

  return (
    <>
      <Field>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel htmlFor="task-template-picker">{t("Task template")}</FieldLabel>

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => openManager(null)}>
              <Settings2Icon data-icon="inline-start" />
              {t("Manage templates")}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!description.trim() || !goal.trim()}
              onClick={() =>
                openManager({
                  description,
                  goal,
                  categoryID: categoryID ?? null,
                  rules: interceptRules ?? [],
                })
              }
            >
              <SaveIcon data-icon="inline-start" />
              {t("Save as template")}
            </Button>
          </div>
        </div>

        <Combobox
          items={templates}
          itemToStringLabel={(template) => template.name}
          itemToStringValue={(template) => String(template.id)}
          inputValue={input}
          onInputValueChange={(value) => setInput(value)}
          value={selected}
          onValueChange={choose}
        >
          <ComboboxInput
            id="task-template-picker"
            className="w-full"
            placeholder={placeholder}
            disabled={loading || templates.length === 0}
            showClear
          />

          <ComboboxContent portalContainer={portalContainer}>
            <ComboboxEmpty>{t("No matching templates")}</ComboboxEmpty>
            <ComboboxList>
              {(template) => (
                <ComboboxItem key={template.id} value={template}>
                  <LibraryIcon />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-sm">{template.name}</p>
                    {template.description && (
                      <p className="truncate text-muted-foreground text-xs">{template.description}</p>
                    )}
                  </div>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>

        <FieldDescription>
          {t(
            "Selecting copies the template's description, goal, category, and task-level rules; no link to the template is kept.",
          )}
        </FieldDescription>
      </Field>

      <AlertDialog
        open={pending != null}
        onOpenChange={(open) => {
          if (open) return;
          setPending(null);
          setInput(selected?.name ?? "");
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Use template "{name}"?', { name: pending?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("The description and goal already filled in will be overwritten by the template.")}
            </AlertDialogDescription>
          </AlertDialogHeader>

          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => pending && apply(pending)}>
              {t("Overwrite and use")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <TaskTemplateManager
        open={managerOpen}
        onOpenChange={setManagerOpen}
        templates={templates}
        seed={seed}
        onCreated={upsert}
        onUpdated={upsert}
        onDeleted={remove}
      />
    </>
  );
}
