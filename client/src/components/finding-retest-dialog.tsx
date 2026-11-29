"use client";

import * as React from "react";

import { RotateCcwIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import type { FindingRetest } from "@/lib/types";
import { t } from "@/i18n";

interface Props {
  findingId: string;
  findingName?: string;
  onClose: () => void;
  onStarted?: (retest: FindingRetest) => void;
}

export function FindingRetestDialog({ findingId, findingName, onClose, onStarted }: Props) {
  const id = React.useId();
  const [notes, setNotes] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const lock = React.useRef(false);

  async function start() {
    if (lock.current) return;

    lock.current = true;
    setSubmitting(true);

    try {
      const result = await api.startFindingRetest(findingId, notes.trim());
      onStarted?.(result.retest);
      onClose();
      toast.success(
        result.created
          ? t("Retest started; click 'Retesting' to view the session")
          : t("This vulnerability is already being retested; view the existing session"),
      );
    } catch (err) {
      toast.error(t("Failed to start retest: {error}", { error: (err as Error).message }));
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !lock.current && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Retest vulnerability #{id}", { id: findingId })}</DialogTitle>
          <DialogDescription className="break-words">
            {findingName ? <span className="mb-2 block">{findingName}</span> : null}
            {t('Retest Agent reads the original evidence and test constraints, then runs targeted verification in a separate session. When the retest completes successfully and confirms the fix, the vulnerability status automatically becomes "Fixed"; other verdicts keep the current status.')}
          </DialogDescription>
        </DialogHeader>

        <FieldGroup>
          <Field data-disabled={submitting}>
            <FieldLabel htmlFor={id}>{t("Notes (optional)")}</FieldLabel>
            <Textarea
              id={id}
              value={notes}
              maxLength={4000}
              rows={4}
              disabled={submitting}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={t("e.g. verify the original endpoint with the original test account; fix version is v2.")}
            />
            <FieldDescription>{t("Add the fix version, test conditions, or limitations of this run.")}</FieldDescription>
          </Field>
        </FieldGroup>

        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button disabled={submitting} onClick={() => void start()}>
            {submitting ? <Spinner data-icon="inline-start" /> : <RotateCcwIcon data-icon="inline-start" />}
            {submitting ? t("Creating…") : t("Start retest")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
