"use client";

import { useQueryState } from "@/hooks/use-query-state";
import { updateQuery } from "@/lib/navigation";

import * as React from "react";

import Link from "next/link";

import {
  ArrowUpRightIcon,
  BugIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  ClockIcon,
  DownloadIcon,
  FileUpIcon,
  InfoIcon,
  SearchIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { toast } from "sonner";

import { FindingRetestDialog } from "@/components/finding-retest-dialog";
import { StatusBadge } from "@/components/status-badge";
import { TablePagination } from "@/components/table-pagination";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api } from "@/lib/api";
import { formatShortDateTime } from "@/lib/format";
import { getLocalStorageValue, setLocalStorageValue } from "@/lib/local-storage.client";
import { statusMeta } from "@/lib/status";
import type {
  ActiveFindingRetest,
  Finding,
  FindingAssetNode,
  FindingGroup,
  FindingReportState,
  FindingStats,
  FindingStatus,
  Severity,
  VerificationStatus,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { useActiveCompany } from "@/stores/company/company-store";

import { AssetTree, assetPathOf } from "./_components/asset-tree";
import {
  FINDING_REPORT_STATES,
  FINDING_STATUSES,
  type FindingEdit,
  type FindingReport,
  FindingsTable,
  findingRowKey,
  isSameFinding,
  REPORT_STATE_META,
  SEVERITIES,
  UNASSIGNED_TASK,
  VERIFICATION_META,
  VERIFICATION_STATUSES,
} from "./_components/findings-table";
import { setVisibleInterval } from "@/lib/polling";
import { t } from "@/i18n";

const prefKey = "zetatech_finding_list_preferences";

type View = "flat" | "grouped" | "asset";

const views: View[] = ["flat", "grouped", "asset"];

interface TreeState {
  nodes: FindingAssetNode[];
  findingTotal: number;
  truncated: boolean;
  droppedKinds: string[];
  loaded: boolean;
  loading: boolean;
}

const emptyTree: TreeState = {
  nodes: [],
  findingTotal: 0,
  truncated: false,
  droppedKinds: [],
  loaded: false,
  loading: false,
};

interface GroupState {
  items: Finding[];
  total: number;
  page: number;
  pageSize: number;
  loaded: boolean;
  loading: boolean;
}

interface FlatState {
  items: Finding[];
  total: number;
  loaded: boolean;
  loading: boolean;
}

const emptyFlat: FlatState = { items: [], total: 0, loaded: false, loading: false };

function groupKey(group: FindingGroup) {
  return group.task_id === null ? UNASSIGNED_TASK : String(group.task_id);
}

const emptyStats: FindingStats = {
  total: 0,
  pending: 0,
  submitted: 0,
  accepted: 0,
  critical: 0,
  high: 0,
  medium: 0,
  low: 0,
  vulnclasses: [],
  tasks: [],
};

export default function FindingsPage() {
  const company = useActiveCompany();
  const [view, setView] = useQueryState("view", "flat", views);
  const [severity, setSeverity] = React.useState<"all" | Severity>("all");
  const [status, setStatus] = React.useState<"all" | FindingStatus>("all");
  const [reportState, setReportState] = React.useState<"all" | FindingReportState>("all");
  const [verification, setVerification] = React.useState<"all" | VerificationStatus>("all");
  const [vulnclass, setVulnclass] = React.useState<string>("all");
  const [task, setTask] = React.useState<string>("all");
  const [sort, setSort] = React.useState<"severity" | "time">("severity");
  const [search, setSearch] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [flat, setFlat] = React.useState<FlatState>(emptyFlat);
  const [flatPage, setFlatPage] = React.useState(1);
  const [flatSize, setFlatSize] = React.useState(20);
  const [tree, setTree] = React.useState<TreeState>(emptyTree);
  const [scope, setScope] = React.useState<string | null>(null);
  const [groups, setGroups] = React.useState<FindingGroup[]>([]);
  const [groupTotal, setGroupTotal] = React.useState(0);
  const [openGroups, setOpenGroups] = React.useState<Set<string>>(() => new Set());
  const [groupMap, setGroupMap] = React.useState<Record<string, GroupState>>({});
  const [total, setTotal] = React.useState(0);
  const [stats, setStats] = React.useState<FindingStats>(emptyStats);
  const [statsReady, setStatsReady] = React.useState(false);
  const [hydrated, setHydrated] = React.useState(false);
  const [page, setPage] = React.useState(1);
  const [size, setSize] = React.useState(10);
  const [deepenItem, setDeepenItem] = React.useState<Finding | null>(null);
  const [retestItem, setRetestItem] = React.useState<Finding | null>(null);
  const [retests, setRetests] = React.useState<Record<string, ActiveFindingRetest>>({});
  const retestSig = Object.values(retests)
    .map((item) => item.id)
    .join(",");
  const retestVer = React.useRef(0);
  const [deepenText, setDeepenText] = React.useState("");
  const [deepenBusy, setDeepenBusy] = React.useState(false);

  const filterSig = JSON.stringify([
    severity,
    status,
    reportState,
    verification,
    vulnclass,
    task,
    sort,
    query,
    company,
  ]);
  const activeSig = React.useRef(filterSig);
  activeSig.current = filterSig;

  React.useEffect(() => {
    let disposed = false;
    let failed = false;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      const ver = retestVer.current;
      try {
        const rows = await api.activeFindingRetests();
        if (disposed || ver !== retestVer.current) return;
        setRetests(Object.fromEntries(rows.map((item) => [item.finding_id, item])));
        failed = false;
      } catch (error) {
        if (!disposed && !failed) {
          toast.error(t("Failed to load retest status: {error}", { error: (error as Error).message }));
        }
        failed = true;
      } finally {
        if (!disposed) timer = setTimeout(() => void poll(), 3000);
      }
    }

    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);

  React.useEffect(() => {
    const raw = getLocalStorageValue(prefKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as {
          view?: unknown;
          severity?: unknown;
          status?: unknown;
          reportState?: unknown;
          verificationStatus?: unknown;
          vulnclass?: unknown;
          task?: unknown;
          sort?: unknown;
        };
        if (!new URLSearchParams(window.location.search).has("view")) {
          updateQuery({ view: views.includes(parsed.view as View) ? String(parsed.view) : "flat" }, "replace");
        }
        if (parsed.severity === "all" || SEVERITIES.includes(parsed.severity as Severity)) {
          setSeverity(parsed.severity as "all" | Severity);
        }
        if (parsed.status === "all" || FINDING_STATUSES.includes(parsed.status as FindingStatus)) {
          setStatus(parsed.status as "all" | FindingStatus);
        }
        if (parsed.reportState === "all" || FINDING_REPORT_STATES.includes(parsed.reportState as FindingReportState)) {
          setReportState(parsed.reportState as "all" | FindingReportState);
        }
        if (
          parsed.verificationStatus === "all" ||
          VERIFICATION_STATUSES.includes(parsed.verificationStatus as VerificationStatus)
        ) {
          setVerification(parsed.verificationStatus as "all" | VerificationStatus);
        }
        if (typeof parsed.vulnclass === "string" && parsed.vulnclass) setVulnclass(parsed.vulnclass);
        if (typeof parsed.task === "string" && parsed.task) setTask(parsed.task);
        if (parsed.sort === "severity" || parsed.sort === "time") setSort(parsed.sort);
      } catch {
      }
    }
    if (!new URLSearchParams(window.location.search).has("view")) updateQuery({ view: "flat" }, "replace");
    setHydrated(true);
  }, []);

  React.useEffect(() => {
    if (!hydrated) return;
    setLocalStorageValue(
      prefKey,
      JSON.stringify({ view, severity, status, reportState, verificationStatus: verification, vulnclass, task, sort }),
    );
  }, [hydrated, reportState, severity, sort, status, task, verification, view, vulnclass]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const setFindings = React.useCallback((update: (current: Finding[]) => Finding[]) => {
    setFlat((current) => ({ ...current, items: update(current.items) }));
    setGroupMap((current) => {
      const next: Record<string, GroupState> = {};
      for (const [key, state] of Object.entries(current)) {
        next[key] = { ...state, items: update(state.items) };
      }
      return next;
    });
  }, []);

  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [exportOpen, setExportOpen] = React.useState(false);
  const [exportScope, setExportScope] = React.useState<"filtered" | "all" | "selected">("filtered");
  const [exportFormat, setExportFormat] = React.useState<"md-single" | "md-zip" | "csv" | "json">("md-single");
  const [exportBusy, setExportBusy] = React.useState(false);

  const togglePick = React.useCallback((id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const togglePage = React.useCallback((ids: string[], checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const activeScope = view === "asset" ? scope : null;

  function openExport() {
    setExportScope(selected.size > 0 ? "selected" : "filtered");
    setExportOpen(true);
  }

  async function runExport() {
    setExportBusy(true);
    try {
      await api.exportFindings({
        format: exportFormat,
        scope: exportScope,
        filters: {
          severity,
          status,
          reportState,
          verificationStatus: verification,
          vulnclass,
          task,
          query,
          sort,
          assetScope: activeScope ?? undefined,
          company,
        },
        ids: [...selected],
      });
      setExportOpen(false);
      toast.success(t("Export download started"));
    } catch (e) {
      toast.error(t("Export failed: {error}", { error: (e as Error).message }));
    } finally {
      setExportBusy(false);
    }
  }

  const reqFlat = React.useRef(0);
  const reqTree = React.useRef(0);
  const reqGroup = React.useRef<Record<string, number>>({});
  const reqGroups = React.useRef(0);
  const refFlat = React.useRef(flat);
  const refOpen = React.useRef(openGroups);
  const refMap = React.useRef(groupMap);
  const refKeys = React.useRef<Set<string>>(new Set());
  refFlat.current = flat;
  refOpen.current = openGroups;
  refMap.current = groupMap;
  refKeys.current = new Set(groups.map(groupKey));

  React.useEffect(() => {
    void company;
    setScope(null);
  }, [company]);

  const loadFlat = React.useCallback(async () => {
    const sig = filterSig;
    if (activeSig.current !== sig) return;
    const req = ++reqFlat.current;
    setFlat((current) => ({ ...current, loading: true }));
    try {
      const res = await api.findingsPage({
        page: flatPage,
        pageSize: flatSize,
        severity,
        status,
        reportState,
        verificationStatus: verification,
        vulnclass,
        task,
        query,
        sort,
        assetScope: activeScope ?? undefined,
        company,
      });
      if (req !== reqFlat.current || activeSig.current !== sig) return;
      setFlat({ items: res.items, total: res.total, loaded: true, loading: false });
    } catch {
      if (req !== reqFlat.current || activeSig.current !== sig) return;
      setFlat((current) => ({ ...current, loading: false }));
    }
  }, [
    activeScope,
    company,
    filterSig,
    flatPage,
    flatSize,
    severity,
    status,
    reportState,
    verification,
    vulnclass,
    task,
    query,
    sort,
  ]);

  const loadTree = React.useCallback(async () => {
    const sig = filterSig;
    if (activeSig.current !== sig) return;
    const req = ++reqTree.current;
    setTree((current) => ({ ...current, loading: true }));
    try {
      const res = await api.findingAssetTree({
        severity,
        status,
        reportState,
        verificationStatus: verification,
        vulnclass,
        task,
        query,
        sort,
        company,
      });
      if (req !== reqTree.current || activeSig.current !== sig) return;
      setTree({
        nodes: res.nodes ?? [],
        findingTotal: res.finding_total ?? 0,
        truncated: Boolean(res.truncated),
        droppedKinds: res.dropped_kinds ?? [],
        loaded: true,
        loading: false,
      });
    } catch (e) {
      if (req !== reqTree.current || activeSig.current !== sig) return;
      setTree((current) => ({ ...current, loading: false }));
      toast.error(t("Failed to load the asset tree: {error}", { error: (e as Error).message }));
    }
  }, [
    company,
    filterSig,
    reportState,
    severity,
    status,
    verification,
    vulnclass,
    task,
    query,
    sort,
  ]);

  const loadGroups = React.useCallback(async () => {
    const sig = filterSig;
    if (activeSig.current !== sig) return;
    const req = ++reqGroups.current;
    try {
      const res = await api.findingGroups({
        page,
        pageSize: size,
        severity,
        status,
        reportState,
        verificationStatus: verification,
        vulnclass,
        task,
        query,
        sort,
        company,
      });
      if (req !== reqGroups.current || activeSig.current !== sig) return;
      setGroups(res.items);
      setGroupTotal(res.total);
      setTotal(res.finding_total);
    } catch {
    }
  }, [
    company,
    filterSig,
    page,
    size,
    reportState,
    severity,
    status,
    verification,
    vulnclass,
    task,
    query,
    sort,
  ]);

  const loadGroup = React.useCallback(
    async (key: string, groupPage: number, groupSize: number) => {
      const req = (reqGroup.current[key] ?? 0) + 1;
      const sig = filterSig;
      if (activeSig.current !== sig) return;
      reqGroup.current[key] = req;
      setGroupMap((current) => ({
        ...current,
        [key]: {
          items: current[key]?.items ?? [],
          total: current[key]?.total ?? 0,
          page: groupPage,
          pageSize: groupSize,
          loaded: current[key]?.loaded ?? false,
          loading: true,
        },
      }));
      try {
        const res = await api.findingsPage({
          page: groupPage,
          pageSize: groupSize,
          severity,
          status,
          reportState,
          verificationStatus: verification,
          vulnclass,
          task: key,
          query,
          sort,
          company,
        });
        if (reqGroup.current[key] !== req || activeSig.current !== sig) return;
        setGroupMap((current) => ({
          ...current,
          [key]: {
            items: res.items,
            total: res.total,
            page: res.page,
            pageSize: res.page_size,
            loaded: true,
            loading: false,
          },
        }));
      } catch {
        if (reqGroup.current[key] !== req || activeSig.current !== sig) return;
        setGroupMap((current) => ({
          ...current,
          [key]: {
            ...(current[key] ?? {
              items: [],
              total: 0,
              page: groupPage,
              pageSize: groupSize,
              loaded: false,
            }),
            loading: false,
          },
        }));
      }
    },
    [company, filterSig, reportState, severity, status, verification, vulnclass, query, sort],
  );

  React.useEffect(() => {
    for (const [key, state] of Object.entries(groupMap)) {
      if (!state.loaded || state.loading) continue;
      const last = Math.max(1, Math.ceil(state.total / state.pageSize));
      if (state.page > last) void loadGroup(key, last, state.pageSize);
    }
  }, [groupMap, loadGroup]);

  const toggleGroup = React.useCallback(
    (key: string) => {
      const opening = !openGroups.has(key);
      const next = new Set(openGroups);
      if (opening) next.add(key);
      else next.delete(key);
      setOpenGroups(next);
      const state = groupMap[key];
      if (opening && !state?.loaded && !state?.loading) {
        void loadGroup(key, state?.page ?? 1, state?.pageSize ?? 10);
      }
    },
    [openGroups, groupMap, loadGroup],
  );

  const syncAfter = React.useCallback(
    (finding: Finding, removed = false) => {
      if (view === "asset") {
        void loadFlat();
        void loadTree();
        return;
      }
      if (view === "flat") {
        void loadFlat();
        return;
      }
      void loadGroups();
      const key = finding.task_id ?? UNASSIGNED_TASK;
      const state = refMap.current[key];
      if (state?.loaded) {
        const nextTotal = Math.max(0, state.total - (removed ? 1 : 0));
        const last = Math.max(1, Math.ceil(nextTotal / state.pageSize));
        void loadGroup(key, Math.min(state.page, last), state.pageSize);
      }
    },
    [loadTree, loadFlat, loadGroup, loadGroups, view],
  );

  React.useEffect(() => {
    void filterSig;
    setPage(1);
    setExpanded(null);
    setOpenGroups(new Set());
    setGroupMap({});
    setFlatPage(1);
    setFlat(emptyFlat);
    setScope(null);
    setTree(emptyTree);
  }, [filterSig]);

  React.useEffect(() => {
    void scope;
    setFlatPage(1);
  }, [scope]);

  React.useEffect(() => {
    if (!hydrated || view !== "asset") return;
    void retestSig;
    void loadTree();
  }, [retestSig, loadTree, hydrated, view]);

  React.useEffect(() => {
    if (!hydrated) return;
    void retestSig;
    const refresh = () => {
      if (view === "flat" || view === "asset") {
        if (!refFlat.current.loading) void loadFlat();
        return;
      }
      void loadGroups();
      for (const key of refOpen.current) {
        if (!refKeys.current.has(key)) continue;
        const state = refMap.current[key];
        if (state?.loaded && !state.loading) void loadGroup(key, state.page, state.pageSize);
      }
    };
    refresh();
    if (view === "asset") return;
    return setVisibleInterval(refresh, 5000);
  }, [retestSig, loadFlat, loadGroup, hydrated, loadGroups, view]);

  React.useEffect(() => {
    const last = Math.max(1, Math.ceil(groupTotal / size));
    if (page > last) setPage(last);
  }, [groupTotal, page, size]);

  React.useEffect(() => {
    if (!flat.loaded) return;
    const last = Math.max(1, Math.ceil(flat.total / flatSize));
    if (flatPage > last) setFlatPage(last);
  }, [flat.loaded, flat.total, flatPage, flatSize]);

  React.useEffect(() => {
    let alive = true;
    const load = () => {
      api
        .findingStats(company)
        .then((s) => {
          if (alive) {
            setStats(s);
            setStatsReady(true);
          }
        })
        .catch(() => {});
    };
    load();
    const stop = setVisibleInterval(load, 5000);
    return () => {
      alive = false;
      stop();
    };
  }, [company]);

  React.useEffect(() => {
    if (!statsReady) return;
    if (vulnclass !== "all" && !stats.vulnclasses.includes(vulnclass)) setVulnclass("all");
    if (
      task !== "all" &&
      task !== UNASSIGNED_TASK &&
      !(stats.tasks ?? []).some((option) => String(option.id) === task)
    ) {
      setTask("all");
    }
  }, [stats, statsReady, task, vulnclass]);

  const setFindingStatus = React.useCallback(
    async (f: Finding, next: FindingStatus) => {
      if (!f.finding_id || next === f.status) return;
      const prev = f.status;
      setFindings((cur) => cur.map((x) => (isSameFinding(x, f) ? { ...x, status: next } : x)));
      try {
        await api.setFindingStatus(f.finding_id, next);
        toast.success(t('Marked as "{label}"', { label: statusMeta("finding", next).label }));
        api.findingStats(company).then(setStats).catch(() => {});
        if (status !== "all" && next !== status) {
          setFindings((cur) => cur.filter((x) => !isSameFinding(x, f)));
          setTotal((n) => Math.max(0, n - 1));
          setFlat((cur) => ({ ...cur, total: Math.max(0, cur.total - 1) }));
        }
        syncAfter(f);
      } catch (e) {
        setFindings((cur) => cur.map((x) => (isSameFinding(x, f) ? { ...x, status: prev } : x)));
        toast.error(t("Update failed: {error}", { error: (e as Error).message }));
      }
    },
    [syncAfter, setFindings, status, company],
  );

  const setFindingReport = React.useCallback(
    async (f: Finding, next: FindingReportState) => {
      if (!f.finding_id || next === (f.report_state ?? "none")) return;
      const prev = f.report_state ?? "none";
      setFindings((cur) => cur.map((x) => (isSameFinding(x, f) ? { ...x, report_state: next } : x)));
      try {
        await api.setFindingReportState(f.finding_id, next);
        toast.success(t('Report stage set to "{label}"', { label: REPORT_STATE_META[next].label }));
        api.findingStats(company).then(setStats).catch(() => {});
        if (reportState !== "all" && next !== reportState) {
          setFindings((cur) => cur.filter((x) => !isSameFinding(x, f)));
          setTotal((n) => Math.max(0, n - 1));
          setFlat((cur) => ({ ...cur, total: Math.max(0, cur.total - 1) }));
        }
        syncAfter(f);
      } catch (e) {
        setFindings((cur) => cur.map((x) => (isSameFinding(x, f) ? { ...x, report_state: prev } : x)));
        toast.error(t("Update failed: {error}", { error: (e as Error).message }));
      }
    },
    [syncAfter, reportState, setFindings, company],
  );

  const bulkStatus = React.useCallback(
    async (next: FindingStatus) => {
      if (selected.size === 0 || bulkBusy) return;
      setBulkBusy(true);
      try {
        const r = await api.bulkSetFindingStatus([...selected], next);
        setSelected(new Set());
        const label = statusMeta("finding", next).label;
        toast.success(t('Marked {count} findings as "{label}"', { count: r.updated, label }));
        void loadFlat();
        if (view === "asset") void loadTree();
        api.findingStats(company).then(setStats).catch(() => {});
      } catch (e) {
        toast.error(t("Bulk update failed: {error}", { error: (e as Error).message }));
      } finally {
        setBulkBusy(false);
      }
    },
    [bulkBusy, loadTree, loadFlat, selected, view, company],
  );

  const bulkReport = React.useCallback(
    async (next: FindingReportState) => {
      if (selected.size === 0 || bulkBusy) return;
      setBulkBusy(true);
      try {
        const r = await api.bulkSetFindingReportState([...selected], next);
        setSelected(new Set());
        const label = REPORT_STATE_META[next].label;
        toast.success(t('Set report stage of {count} findings to "{label}"', { count: r.updated, label }));
        void loadFlat();
        if (view === "asset") void loadTree();
        api.findingStats(company).then(setStats).catch(() => {});
      } catch (e) {
        toast.error(t("Bulk update failed: {error}", { error: (e as Error).message }));
      } finally {
        setBulkBusy(false);
      }
    },
    [bulkBusy, loadTree, loadFlat, selected, view, company],
  );

  const [reports, setReports] = React.useState<Record<string, FindingReport>>({});
  const [edit, setEdit] = React.useState<FindingEdit | null>(null);
  const [saving, setSaving] = React.useState(false);

  const toggleRow = React.useCallback(
    (f: Finding) => {
      const key = findingRowKey(f);
      const open = expanded !== key;
      setExpanded(open ? key : null);
      if (!open) {
        setEdit(null);
        return;
      }
      setEdit({ name: f.name ?? "", vulnclass: f.vulnclass, severity: f.severity });
      if (!f.finding_id || reports[key]) return;
      const fid = f.finding_id;
      setReports((r) => ({ ...r, [key]: { status: "loading", text: "" } }));
      api
        .getFinding(fid)
        .then((full) => setReports((r) => ({ ...r, [key]: { status: "done", text: full.report ?? "" } })))
        .catch(() => setReports((r) => ({ ...r, [key]: { status: "error", text: "" } })));
    },
    [expanded, reports],
  );

  const saveEdit = React.useCallback(
    async (f: Finding) => {
      if (!f.finding_id || !edit) return;
      setSaving(true);
      try {
        const updated = await api.updateFinding(f.finding_id, {
          name: edit.name.trim(),
          vulnclass: edit.vulnclass.trim(),
          severity: edit.severity,
        });
        setFindings((cur) =>
          cur.map((x) =>
            isSameFinding(x, f)
              ? { ...x, name: updated.name, vulnclass: updated.vulnclass, severity: updated.severity }
              : x,
          ),
        );
        toast.success(t("Saved"));
        api.findingStats(company).then(setStats).catch(() => {});
        syncAfter(f);
      } catch (e) {
        toast.error(t("Save failed: {error}", { error: (e as Error).message }));
      } finally {
        setSaving(false);
      }
    },
    [edit, syncAfter, setFindings, company],
  );

  const del = React.useCallback(
    async (f: Finding) => {
      if (!f.finding_id) return;
      try {
        await api.deleteFinding(f.finding_id);
        setFindings((cur) => cur.filter((x) => !isSameFinding(x, f)));
        setSelected((current) => {
          const next = new Set(current);
          next.delete(f.finding_id as string);
          return next;
        });
        setTotal((n) => Math.max(0, n - 1));
        setFlat((cur) => ({ ...cur, total: Math.max(0, cur.total - 1) }));
        const key = findingRowKey(f);
        setExpanded((cur) => (cur === key ? null : cur));
        toast.success(t("Vulnerability deleted"));
        api.findingStats(company).then(setStats).catch(() => {});
        syncAfter(f, true);
      } catch (e) {
        toast.error(t("Delete failed: {error}", { error: (e as Error).message }));
      }
    },
    [syncAfter, setFindings, company],
  );

  const openDeepen = React.useCallback((f: Finding) => {
    setDeepenItem(f);
    setDeepenText("");
  }, []);

  async function submitDeepen() {
    if (!deepenItem?.finding_id || !deepenText.trim() || deepenBusy) return;
    setDeepenBusy(true);
    try {
      const res = await api.deepenFinding(deepenItem.finding_id, deepenText.trim());
      toast.success(
        res.queued
          ? t("Deepen intent #{id} has entered the task queue", { id: res.intent_id })
          : t("Created high-priority worker intent #{id}", { id: res.intent_id }),
      );
      syncAfter(deepenItem);
      setDeepenItem(null);
      setDeepenText("");
    } catch (error) {
      toast.error(t("Submit failed: {error}", { error: (error as Error).message }));
    } finally {
      setDeepenBusy(false);
    }
  }

  const cards = [
    { label: t("Total findings"), value: stats.total, icon: BugIcon },
    { label: t("Pending"), value: stats.pending, tone: "text-amber-500", icon: ClockIcon },
    { label: t("Submitted"), value: stats.submitted, tone: "text-amber-500", icon: FileUpIcon },
    { label: t("Accepted"), value: stats.accepted, tone: "text-emerald-500", icon: CircleCheckIcon },
    { label: t("Critical"), value: stats.critical, tone: "text-rose-600", icon: ShieldAlertIcon },
    { label: t("High"), value: stats.high, tone: "text-red-500", icon: TriangleAlertIcon },
    { label: t("Medium"), value: stats.medium, tone: "text-amber-500", icon: TriangleAlertIcon },
    { label: t("Low"), value: stats.low, tone: "text-slate-500", icon: InfoIcon },
  ];

  const filteredTotal = view === "grouped" ? total : flat.total;
  const path = React.useMemo(
    () => (view === "asset" ? assetPathOf(tree.nodes, scope) : []),
    [scope, tree.nodes, view],
  );

  const tableProps = {
    selectedIds: selected,
    onToggleSelected: togglePick,
    onToggleSelectedPage: togglePage,
    expandedKey: expanded,
    onToggleRow: toggleRow,
    reports,
    edit,
    onEditChange: setEdit,
    saving,
    onSave: saveEdit,
    onStatusChange: setFindingStatus,
    onReportStateChange: setFindingReport,
    onRetest: setRetestItem,
    activeRetests: retests,
    onDeepen: openDeepen,
    onDelete: del,
  };

  const listCard = (
    <Card className="gap-0 py-0">
      <CardContent className="px-0">
        {flat.loading && !flat.loaded ? (
          <div className="flex min-h-36 items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <>
            <FindingsTable items={flat.items} selectAllLabel={t("Select all on this page")} {...tableProps} />
            <TablePagination
              page={flatPage}
              pageSize={flatSize}
              total={flat.total}
              onPageChange={setFlatPage}
              onPageSizeChange={(next) => {
                setFlatSize(next);
                setFlatPage(1);
              }}
              pageSizeOptions={[10, 20, 50, 100]}
            />
          </>
        )}
      </CardContent>
    </Card>
  );

  return (
    <div className="flex flex-1 flex-col gap-4 md:gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t("Findings")}</h1>
          <p className="text-muted-foreground text-sm">{t("Cross-task vulnerability overview")}</p>
        </div>
        <Tabs value={view} onValueChange={(v) => setView(v as View)}>
          <TabsList>
            <TabsTrigger value="flat">{t("All findings")}</TabsTrigger>
            <TabsTrigger value="grouped">{t("By task")}</TabsTrigger>
            <TabsTrigger value="asset">{t("By asset")}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <div className="flex flex-1 flex-col gap-4 md:gap-6">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8">
          {cards.map((stat) => {
            const Icon = stat.icon;
            return (
              <Card key={stat.label} className="gap-1 py-4">
                <CardHeader className="px-4">
                  <CardDescription>{stat.label}</CardDescription>
                  <CardTitle className={cn("flex items-center gap-2 text-2xl tabular-nums", stat.tone)}>
                    <Icon className="size-5" aria-hidden="true" />
                    {stat.value}
                  </CardTitle>
                </CardHeader>
              </Card>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="w-full sm:w-72">
            <InputGroupInput
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("Search findings")}
              aria-label={t("Search findings")}
            />
            <InputGroupAddon>
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
          </InputGroup>

          <ToggleGroup
            type="single"
            value={severity}
            onValueChange={(value) => value && setSeverity(value as "all" | Severity)}
            variant="outline"
            size="sm"
            spacing={0}
          >
            {(
              [
                ["all", t("All")],
                ["critical", t("Critical")],
                ["high", t("High")],
                ["medium", t("Medium")],
                ["low", t("Low")],
              ] as const
            ).map(([val, label]) => (
              <ToggleGroupItem key={val} value={val} aria-label={t("Filter by {label} severity", { label })}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          <Select value={status} onValueChange={(v) => setStatus(v as "all" | FindingStatus)}>
            <SelectTrigger size="sm" className="w-32">
              <SelectValue placeholder={t("Status")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("All statuses")}</SelectItem>
              {FINDING_STATUSES.map((st) => (
                <SelectItem key={st} value={st}>
                  {statusMeta("finding", st).label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={reportState} onValueChange={(v) => setReportState(v as "all" | FindingReportState)}>
            <SelectTrigger size="sm" className="w-40">
              <SelectValue placeholder={t("Report stage")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("All report stages")}</SelectItem>
              {FINDING_REPORT_STATES.map((st) => (
                <SelectItem key={st} value={st}>
                  {REPORT_STATE_META[st].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={verification}
            onValueChange={(v) => setVerification(v as "all" | VerificationStatus)}
          >
            <SelectTrigger size="sm" className="w-48">
              <SelectValue placeholder={t("Verification")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("All verification states")}</SelectItem>
              {VERIFICATION_STATUSES.map((st) => (
                <SelectItem key={st} value={st}>
                  {VERIFICATION_META[st].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={vulnclass} onValueChange={setVulnclass}>
            <SelectTrigger size="sm" className="w-40">
              <SelectValue placeholder={t("Vulnerability type")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("All types")}</SelectItem>
              {stats.vulnclasses.map((vc) => (
                <SelectItem key={vc} value={vc}>
                  {vc}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={task} onValueChange={setTask}>
            <SelectTrigger size="sm" className="w-48">
              <SelectValue placeholder={t("Task")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("All tasks")}</SelectItem>
              <SelectItem value={UNASSIGNED_TASK}>{t("Unlinked / task deleted")}</SelectItem>
              {(stats.tasks ?? []).map((option) => {
                const id = String(option.id);
                const label = option.name || option.description || t("Task #{id} (deleted)", { id });
                return (
                  <SelectItem key={id} value={id}>
                    <span className="flex w-full items-center gap-2">
                      <span className="max-w-[14rem] truncate" title={label}>
                        {label}
                      </span>
                      <span className="inline-flex items-center gap-1 text-muted-foreground tabular-nums">
                        <BugIcon className="size-3.5" aria-hidden="true" />
                        {option.count}
                      </span>
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>

          <Select value={sort} onValueChange={(v) => setSort(v as "severity" | "time")}>
            <SelectTrigger size="sm" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="severity">{t("By severity")}</SelectItem>
              <SelectItem value="time">{t("By time")}</SelectItem>
            </SelectContent>
          </Select>

          <div className="ml-auto flex items-center gap-3">
            {selected.size > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t("{count} selected", { count: selected.size })}
                </span>
                <Select
                  value=""
                  onValueChange={(v) => {
                    if (v) void bulkStatus(v as FindingStatus);
                  }}
                  disabled={bulkBusy}
                >
                  <SelectTrigger size="sm" className="w-40" aria-label={t("Set the status of the selected findings")}>
                    <SelectValue placeholder={bulkBusy ? t("Updating…") : t("Set status")} />
                  </SelectTrigger>
                  <SelectContent>
                    {FINDING_STATUSES.map((st) => (
                      <SelectItem key={st} value={st}>
                        {statusMeta("finding", st).label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value=""
                  onValueChange={(v) => {
                    if (v) void bulkReport(v as FindingReportState);
                  }}
                  disabled={bulkBusy}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-44"
                    aria-label={t("Set the report stage of the selected findings")}
                  >
                    <SelectValue placeholder={bulkBusy ? t("Updating…") : t("Set report stage")} />
                  </SelectTrigger>
                  <SelectContent>
                    {FINDING_REPORT_STATES.map((st) => (
                      <SelectItem key={st} value={st}>
                        {REPORT_STATE_META[st].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Button size="sm" variant="outline" onClick={openExport}>
              <DownloadIcon /> {t("Export")}
            </Button>
          </div>
        </div>

        {view === "flat" && listCard}

        {view === "asset" && (
          <div className="grid min-h-0 items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] xl:grid-cols-[24rem_minmax(0,1fr)]">
            <Card className="gap-0 py-3 lg:sticky lg:top-4">
              <CardContent className="flex flex-col px-3">
                {tree.loading && !tree.loaded ? (
                  <div className="flex min-h-36 items-center justify-center">
                    <Spinner />
                  </div>
                ) : (
                  <AssetTree
                    nodes={tree.nodes}
                    selected={scope}
                    onSelect={setScope}
                    loading={tree.loading}
                    truncated={tree.truncated}
                    droppedKinds={tree.droppedKinds}
                    findingTotal={tree.findingTotal}
                    onRefresh={() => void loadTree()}
                  />
                )}
              </CardContent>
            </Card>
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-sm text-muted-foreground">
                <button
                  type="button"
                  className={cn("hover:text-foreground", scope === null && "font-medium text-foreground")}
                  onClick={() => setScope(null)}
                >
                  {t("All assets")}
                </button>
                {path.map((node) => (
                  <React.Fragment key={node.key}>
                    <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    <button
                      type="button"
                      className={cn(
                        "max-w-[16rem] truncate hover:text-foreground",
                        node.key === scope && "font-medium text-foreground",
                      )}
                      title={node.label}
                      onClick={() => setScope(node.key)}
                    >
                      {node.display}
                    </button>
                  </React.Fragment>
                ))}
                <span className="ml-auto shrink-0 text-xs tabular-nums">
                  {t("{count} in total", { count: flat.total })}
                </span>
              </div>
              {listCard}
            </div>
          </div>
        )}

        {view === "grouped" && (
          <div className="flex flex-col gap-3">
            {groups.map((group) => {
              const key = groupKey(group);
              const open = openGroups.has(key);
              const state = groupMap[key] ?? {
                items: [],
                total: group.count,
                page: 1,
                pageSize: 10,
                loaded: false,
                loading: false,
              };
              return (
                <Card key={key} className="gap-0 py-0">
                  <CardHeader className="px-4 py-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        aria-expanded={open}
                        onClick={() => toggleGroup(key)}
                      >
                        <ChevronRightIcon
                          className={cn(
                            "size-4 shrink-0 text-muted-foreground transition-transform",
                            open && "rotate-90",
                          )}
                        />
                        <div className="flex min-w-0 flex-col gap-1">
                          <CardTitle className="truncate text-sm">
                            {group.task_id === null
                              ? t("Unlinked / task deleted")
                              : group.task_name
                                ? t("{name} (task #{id})", { name: group.task_name, id: group.task_id })
                                : t("Task #{id}", { id: group.task_id })}
                          </CardTitle>
                          <CardDescription className="truncate" title={group.task_description}>
                            {group.task_description || t("Source task unavailable")}
                          </CardDescription>
                        </div>
                      </button>
                      <div className="flex flex-wrap items-center gap-2">
                        {group.task_status && <StatusBadge domain="task" value={group.task_status} dot />}
                        {SEVERITIES.map((level) => {
                          const count = group[level];
                          if (count === 0) return null;
                          return (
                            <span key={level} className="inline-flex items-center gap-1">
                              <StatusBadge domain="severity" value={level} dot />
                              <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
                            </span>
                          );
                        })}
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {formatShortDateTime(group.last_found_at, { seconds: false })}
                        </span>
                        {group.task_id !== null && (
                          <Button size="icon-sm" variant="ghost" asChild>
                            <Link
                              href={`/function/tasks/detail?id=${group.task_id}`}
                              aria-label={t("View task #{id}", { id: group.task_id })}
                            >
                              <ArrowUpRightIcon />
                            </Link>
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  {open && (
                    <CardContent className="px-0">
                      {state.loading && !state.loaded ? (
                        <div className="flex min-h-36 items-center justify-center">
                          <Spinner />
                        </div>
                      ) : (
                        <>
                          <FindingsTable
                            items={state.items}
                            selectAllLabel={t("Select all on this page in this group")}
                            {...tableProps}
                          />
                          <TablePagination
                            page={state.page}
                            pageSize={state.pageSize}
                            total={state.total}
                            onPageChange={(next) => void loadGroup(key, next, state.pageSize)}
                            onPageSizeChange={(next) => void loadGroup(key, 1, next)}
                          />
                        </>
                      )}
                    </CardContent>
                  )}
                </Card>
              );
            })}
            {groups.length === 0 && (
              <Card>
                <CardContent className="py-12 text-center text-sm text-muted-foreground">
                  {t("No matching findings.")}
                </CardContent>
              </Card>
            )}
            <TablePagination
              page={page}
              pageSize={size}
              total={groupTotal}
              onPageChange={setPage}
              onPageSizeChange={(next) => {
                setSize(next);
                setPage(1);
              }}
              pageSizeOptions={[5, 10, 20]}
            />
          </div>
        )}
      </div>

      {retestItem?.finding_id ? (
        <FindingRetestDialog
          key={retestItem.finding_id}
          findingId={retestItem.finding_id}
          findingName={retestItem.name || retestItem.vulnclass || retestItem.summary}
          onStarted={(retest) => {
            const fid = retestItem.finding_id;
            if (!fid || retest.conversation_id == null || !["pending", "running"].includes(retest.status)) return;
            retestVer.current++;
            const active: ActiveFindingRetest = {
              id: retest.id,
              finding_id: fid,
              conversation_id: retest.conversation_id,
              status: retest.status === "pending" ? "pending" : "running",
            };
            setRetests((current) => ({ ...current, [fid]: active }));
          }}
          onClose={() => setRetestItem(null)}
        />
      ) : null}

      <Dialog
        open={deepenItem !== null}
        onOpenChange={(open) => {
          if (open || deepenBusy) return;
          setDeepenItem(null);
          setDeepenText("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Deepen exploitation")}</DialogTitle>
            <DialogDescription className="break-words">
              {t(
                "A priority-10 worker intent will be created in the original task #{id} to run secondary verification based on this vulnerability:",
                { id: deepenItem?.task_id ?? "" },
              )}{" "}
              {deepenItem?.name || deepenItem?.vulnclass || deepenItem?.summary}
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="finding-deepen-description">{t("Exploitation description")}</FieldLabel>
              <Textarea
                id="finding-deepen-description"
                value={deepenText}
                onChange={(event) => setDeepenText(event.target.value)}
                maxLength={4000}
                placeholder={t(
                  "Describe the exploitation path to verify, boundary conditions, targets, or expected evidence",
                )}
                disabled={deepenBusy}
              />
              <FieldDescription className="flex justify-between gap-3">
                <span>{t("The new intent inherits this vulnerability's asset anchors.")}</span>
                <span className="shrink-0 tabular-nums">{deepenText.length} / 4000</span>
              </FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setDeepenItem(null);
                setDeepenText("");
              }}
              disabled={deepenBusy}
            >
              {t("Cancel")}
            </Button>
            <Button onClick={submitDeepen} disabled={deepenBusy || !deepenText.trim()}>
              {deepenBusy && <Spinner data-icon="inline-start" />}
              {t("Create deepen intent")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={exportOpen} onOpenChange={setExportOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Export findings")}</DialogTitle>
            <DialogDescription>
              {t("Choose the export scope and format; the browser downloads the file automatically once generated.")}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-5 py-1">
            <div className="flex flex-col gap-2">
              <span className="text-xs text-muted-foreground">{t("Export scope")}</span>
              <RadioGroup value={exportScope} onValueChange={(v) => setExportScope(v as typeof exportScope)}>
                <label htmlFor="export-scope-filtered" className="flex items-center gap-2 text-sm">
                  <RadioGroupItem id="export-scope-filtered" value="filtered" />{" "}
                  {t("Export the current filter results ({count} items)", { count: filteredTotal })}
                </label>
                <label htmlFor="export-scope-all" className="flex items-center gap-2 text-sm">
                  <RadioGroupItem id="export-scope-all" value="all" /> {t("Export all")}
                </label>
                <label
                  htmlFor="export-scope-selected"
                  className={cn("flex items-center gap-2 text-sm", selected.size === 0 && "text-muted-foreground")}
                >
                  <RadioGroupItem id="export-scope-selected" value="selected" disabled={selected.size === 0} />
                  {t("Export the {count} selected items", { count: selected.size })}
                </label>
              </RadioGroup>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs text-muted-foreground">{t("Export format")}</span>
              <RadioGroup value={exportFormat} onValueChange={(v) => setExportFormat(v as typeof exportFormat)}>
                <label htmlFor="export-format-md-single" className="flex items-center gap-2 text-sm">
                  <RadioGroupItem id="export-format-md-single" value="md-single" />{" "}
                  {t("Markdown summary report (a single .md file)")}
                </label>
                <label htmlFor="export-format-md-zip" className="flex items-center gap-2 text-sm">
                  <RadioGroupItem id="export-format-md-zip" value="md-zip" />{" "}
                  {t("Markdown per finding (one .md per vulnerability, packaged as .zip)")}
                </label>
                <label htmlFor="export-format-csv" className="flex items-center gap-2 text-sm">
                  <RadioGroupItem id="export-format-csv" value="csv" /> {t("CSV table (.csv)")}
                </label>
                <label htmlFor="export-format-json" className="flex items-center gap-2 text-sm">
                  <RadioGroupItem id="export-format-json" value="json" /> JSON (.json)
                </label>
              </RadioGroup>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setExportOpen(false)} disabled={exportBusy}>
              {t("Cancel")}
            </Button>
            <Button onClick={runExport} disabled={exportBusy || (exportScope === "selected" && selected.size === 0)}>
              <DownloadIcon /> {exportBusy ? t("Exporting…") : t("Export")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
