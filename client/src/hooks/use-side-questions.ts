"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "sonner";

import { t } from "@/i18n";
import { openSSE } from "@/lib/api";
import { isBtwCommand, type SideExchange, type SideHistory, sideAPI } from "@/lib/side-questions";
import { setVisibleInterval } from "@/lib/polling";

function uid(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? `btw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  );
}

function merge(old: SideExchange[], incoming: SideExchange[]) {
  const map = new Map(old.map((item) => [item.id, item]));

  for (const item of incoming) {
    if ((map.get(item.id)?.sequence ?? -1) <= item.sequence) {
      map.set(item.id, item);
    }
  }

  return [...map.values()].sort((a, b) => a.ordinal - b.ordinal);
}

export function useSideQuestions(parent: string | null) {
  const [parentState, setParentState] = useState(parent);
  const current = parentState === parent;

  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SideExchange[]>([]);
  const [snapshot, setSnapshot] = useState<SideHistory["snapshot"]>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [cursorNext, setCursorNext] = useState(0);
  const [error, setError] = useState("");
  const [errorLoad, setErrorLoad] = useState("");
  const [epochStream, setEpochStream] = useState(0);

  const epochRef = useRef(0);
  const cursorRef = useRef(0);
  const submitting = useRef(false);
  const retry = useRef<{ question: string; id: string } | null>(null);
  const accepted = useRef<{ id: string; question: string } | null>(null);

  const running = current ? items.find((item) => item.status === "running") : undefined;
  const active = running?.id;

  const restore = useCallback((incoming: SideExchange[]) => {
    const pending = accepted.current;
    if (!pending) return;

    const item = incoming.find((entry) => entry.id === pending.id);
    if (!item || item.status === "running") return;

    accepted.current = null;
    if (item.status === "failed" || item.status === "interrupted") {
      setDraft((old) => old || pending.question);
    }
  }, []);

  const load = useCallback(
    async (before = 0) => {
      if (!parent) return;
      const version = epochRef.current;

      try {
        const data = await sideAPI.history(parent, before);
        if (version !== epochRef.current) return;

        setItems((old) => merge(old, data.items));
        restore(data.items);
        setSnapshot(data.snapshot);
        setErrorLoad("");

        if (before || !cursorRef.current) {
          cursorRef.current = data.next_cursor;
          setCursorNext(data.next_cursor);
        }
      } catch (err) {
        if (version === epochRef.current) setErrorLoad((err as Error).message);
      }
    },
    [parent, restore],
  );

  useEffect(() => {
    epochRef.current++;
    setParentState(parent);
    setItems([]);
    setSnapshot(null);
    setCursorNext(0);
    setDraft("");
    setError("");
    setErrorLoad("");
    setBusy(false);

    submitting.current = false;
    retry.current = null;
    accepted.current = null;
    cursorRef.current = 0;

    if (!parent) {
      setOpen(false);
      setLoading(false);
      return;
    }

    const version = epochRef.current;
    setLoading(true);

    void sideAPI
      .history(parent)
      .then((data) => {
        if (version !== epochRef.current) return;
        setItems((old) => merge(old, data.items));
        setSnapshot(data.snapshot);
        setCursorNext(data.next_cursor);
        cursorRef.current = data.next_cursor;
      })
      .catch((err: Error) => {
        if (version === epochRef.current) setError(err.message);
      })
      .finally(() => {
        if (version === epochRef.current) setLoading(false);
      });

    return () => {
      epochRef.current++;
    };
  }, [parent]);

  useEffect(() => {
    if (!open || !parent) return;
    void load();
    return setVisibleInterval(() => void load(), 2000);
  }, [open, parent, load]);

  useEffect(() => {
    if (!active) return;
    const version = epochRef.current;
    const stream = openSSE(`/api/side-questions/${active}/events`);

    stream.addEventListener("snapshot", (event) => {
      if (version !== epochRef.current) return;
      try {
        const item = JSON.parse((event as MessageEvent).data) as SideExchange;
        if (item.id !== active) return;

        setItems((old) => merge(old, [item]));
        restore([item]);

        if (item.status !== "running") stream.close();
      } catch {
        setError(t("Failed to parse side-question data; please reopen the panel"));
      }
    });

    stream.addEventListener("cleared", () => {
      stream.close();
      if (version === epochRef.current) setItems([]);
    });

    return () => stream.close();
  }, [active, epochStream, restore]);

  const ask = async (input: string) => {
    const question = input.trim();
    if (!parent || !question || submitting.current || running) return;

    const version = epochRef.current;
    submitting.current = true;
    setBusy(true);
    setError("");
    setDraft(question);
    setOpen(true);

    if (retry.current?.question !== question) {
      retry.current = { question, id: uid() };
    }

    try {
      const item = await sideAPI.ask(parent, question, retry.current.id);
      if (version !== epochRef.current) return;

      setItems((old) => merge(old, [item]));
      accepted.current = { id: item.id, question };
      setDraft("");
      setError("");
      retry.current = null;
      void load();
    } catch (err) {
      if (version === epochRef.current) setError((err as Error).message);
    } finally {
      if (version === epochRef.current) {
        submitting.current = false;
        setBusy(false);
      }
    }
  };

  const handleCommand = (text: string, onClear: () => void) => {
    if (!parent || !isBtwCommand(text)) return false;

    const question = text.trim().slice(4).trim();
    setOpen(true);
    onClear();

    if (question) {
      setDraft(question);
      void ask(question);
    }

    return true;
  };

  const clear = async () => {
    if (!parent || submitting.current) return;

    submitting.current = true;
    setBusy(true);
    const version = ++epochRef.current;

    try {
      await sideAPI.clear(parent);
      if (version !== epochRef.current) return;

      setItems([]);
      setCursorNext(0);
      cursorRef.current = 0;
      setError("");
      retry.current = null;
      accepted.current = null;
    } catch (err) {
      if (version === epochRef.current) toast.error((err as Error).message);
    } finally {
      if (version === epochRef.current) {
        submitting.current = false;
        setBusy(false);
        setEpochStream((value) => value + 1);
        void load();
      }
    }
  };

  const stop = async () => {
    if (!running) return;
    try {
      await sideAPI.cancel(running.id);
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  return {
    open,
    setOpen,
    items: current ? items : [],
    snapshot: current ? snapshot : null,
    draft: current ? draft : "",
    setDraft,
    busy: current && busy,
    loading: !current || loading,
    error: current ? error || errorLoad : "",
    running,
    nextCursor: current ? cursorNext : 0,
    load,
    ask,
    handleCommand,
    clear,
    stop,
    enabled: !!parent,
  };
}

export type SideQuestions = ReturnType<typeof useSideQuestions>;
