"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { t } from "@/i18n";
import type { AssetInterceptKind, AssetInterceptRuleInput } from "@/lib/types";

export const ASSET_INTERCEPT_KIND_OPTIONS: {
  value: AssetInterceptKind;
  label: string;
  placeholder: string;
}[] = [
  { value: "exact_domain", label: t("Domain (exact)"), placeholder: "example.gov.cn" },
  { value: "exact_ip", label: t("IP (exact)"), placeholder: "203.0.113.10" },
  { value: "exact_url", label: t("URL (exact)"), placeholder: "https://example.com/login" },
  { value: "fuzzy_domain", label: t("Domain (fuzzy)"), placeholder: ".gov.cn" },
  { value: "fuzzy_ip", label: t("IP (fuzzy)"), placeholder: "203.0.113." },
  { value: "fuzzy_url", label: t("URL (fuzzy)"), placeholder: "/admin" },
  { value: "cidr", label: t("CIDR range"), placeholder: "192.168.0.0/16" },
];

export function AssetInterceptRulesEditor({
  value,
  onChange,
}: {
  value: AssetInterceptRuleInput[];
  onChange: (rules: AssetInterceptRuleInput[]) => void;
}) {
  function update(index: number, patch: Partial<AssetInterceptRuleInput>) {
    onChange(value.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  }

  function remove(index: number) {
    onChange(value.filter((_, idx) => idx !== index));
  }

  function add() {
    onChange([...value, { action: "block", kind: "fuzzy_domain", pattern: "", note: "", enabled: true }]);
  }

  return (
    <div className="grid gap-2">
      {value.map((item, index) => {
        const placeholder = ASSET_INTERCEPT_KIND_OPTIONS.find((opt) => opt.value === item.kind)?.placeholder ?? "";

        return (
          <div key={index} className="flex items-center gap-2">
            <NativeSelect
              size="sm"
              className="w-[84px] shrink-0"
              value={item.action}
              onChange={(event) => update(index, { action: event.target.value as "block" | "allow" })}
            >
              <NativeSelectOption value="block">{t("Block")}</NativeSelectOption>
              <NativeSelectOption value="allow">{t("Allow")}</NativeSelectOption>
            </NativeSelect>

            <NativeSelect
              size="sm"
              className="w-[120px] shrink-0"
              value={item.kind}
              onChange={(event) => update(index, { kind: event.target.value as AssetInterceptKind })}
            >
              {ASSET_INTERCEPT_KIND_OPTIONS.map((opt) => (
                <NativeSelectOption key={opt.value} value={opt.value}>
                  {opt.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>

            <Input
              className="flex-1"
              placeholder={placeholder}
              value={item.pattern}
              onChange={(event) => update(index, { pattern: event.target.value })}
            />

            <Input
              className="w-[120px] shrink-0"
              placeholder={t("Note (optional)")}
              value={item.note}
              onChange={(event) => update(index, { note: event.target.value })}
            />

            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="text-destructive hover:text-destructive size-8 shrink-0"
              onClick={() => remove(index)}
            >
              <Trash2Icon className="size-4" />
            </Button>
          </div>
        );
      })}

      <Button type="button" size="sm" variant="outline" className="w-fit" onClick={add}>
        <PlusIcon className="size-4" /> {t("Add row")}
      </Button>
    </div>
  );
}
