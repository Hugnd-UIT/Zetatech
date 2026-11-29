"use client";

import { useEffect, useRef } from "react";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem } from "@/components/ui/pagination";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/i18n";

interface Props {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  pageSizeOptions?: number[];
}

function windows(page: number, total: number): (number | "...")[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);

  const out: (number | "...")[] = [1];
  if (page > 3) out.push("...");

  const min = Math.max(2, page - 1);
  const max = Math.min(total - 1, page + 1);
  for (let i = min; i <= max; i++) out.push(i);

  if (page < total - 2) out.push("...");
  out.push(total);

  return out;
}

export function TablePagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50],
}: Props) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safe = Math.min(Math.max(1, page), pages);
  const from = total === 0 ? 0 : (safe - 1) * pageSize + 1;
  const to = Math.min(safe * pageSize, total);

  const changeRef = useRef(onPageChange);
  changeRef.current = onPageChange;

  useEffect(() => {
    if (page !== safe) changeRef.current(safe);
  }, [page, safe]);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 lg:px-6">
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <Select value={String(pageSize)} onValueChange={(value) => onPageSizeChange(Number(value))}>
          <SelectTrigger size="sm" className="h-7 w-16">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {pageSizeOptions.map((size) => (
              <SelectItem key={size} value={String(size)}>
                {size}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <span>{t("per page")}</span>

        {total > 0 ? (
          <span className="tabular-nums">{t("{from}–{to} / {total} total", { from, to, total })}</span>
        ) : (
          <span>{t("{total} total", { total: 0 })}</span>
        )}
      </div>

      {pages > 1 && (
        <Pagination className="mx-0 w-auto justify-end">
          <PaginationContent>
            <PaginationItem>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={safe === 1}
                onClick={() => onPageChange(safe - 1)}
                aria-label={t("Previous page")}
              >
                <ChevronLeftIcon className="size-4" />
              </Button>
            </PaginationItem>

            {windows(safe, pages).map((item, index) =>
              item === "..." ? (
                <PaginationItem key={`el-${index}`}>
                  <PaginationEllipsis />
                </PaginationItem>
              ) : (
                <PaginationItem key={item}>
                  <Button
                    variant={item === safe ? "outline" : "ghost"}
                    size="icon-sm"
                    onClick={() => onPageChange(item)}
                    aria-current={item === safe ? "page" : undefined}
                  >
                    {item}
                  </Button>
                </PaginationItem>
              ),
            )}

            <PaginationItem>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={safe === pages}
                onClick={() => onPageChange(safe + 1)}
                aria-label={t("Next page")}
              >
                <ChevronRightIcon className="size-4" />
              </Button>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      )}
    </div>
  );
}
