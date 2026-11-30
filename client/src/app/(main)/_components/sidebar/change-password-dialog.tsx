"use client";

import * as React from "react";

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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { api } from "@/lib/api";

export function ChangePasswordDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [passOld, setPassOld] = React.useState("");
  const [passNew, setPassNew] = React.useState("");
  const [passConfirm, setPassConfirm] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) {
      setPassOld("");
      setPassNew("");
      setPassConfirm("");
    }
  }, [open]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!passOld || !passNew) {
      toast.error(t("Fill in the current password and the new password"));
      return;
    }
    if (passNew !== passConfirm) {
      toast.error(t("The two new passwords do not match"));
      return;
    }
    setSaving(true);
    api
      .changePassword(passOld, passNew)
      .then(() => {
        toast.success(t("Password changed"));
        onOpenChange(false);
      })
      .catch((err) => toast.error(t("Change failed: {error}", { error: (err as Error).message })))
      .finally(() => setSaving(false));
  }

  const [before, after = ""] = t(
    "The username is fixed as {username}. Enter the current password to verify; login tokens issued before the change stay valid until they expire.",
  ).split("{username}");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{t("Change password")}</DialogTitle>
            <DialogDescription>
              {before}
              <b>ZETATECH</b>
              {after}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 py-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cp-old">{t("Current password")}</Label>
              <Input
                id="cp-old"
                type="password"
                autoComplete="current-password"
                value={passOld}
                disabled={saving}
                onChange={(e) => setPassOld(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cp-new">{t("New password")}</Label>
              <Input
                id="cp-new"
                type="password"
                autoComplete="new-password"
                value={passNew}
                disabled={saving}
                onChange={(e) => setPassNew(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cp-confirm">{t("Confirm new password")}</Label>
              <Input
                id="cp-confirm"
                type="password"
                autoComplete="new-password"
                value={passConfirm}
                disabled={saving}
                onChange={(e) => setPassConfirm(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? t("Changing…") : t("Confirm change")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
