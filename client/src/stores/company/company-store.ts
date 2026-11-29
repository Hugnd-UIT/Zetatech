"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

type CompanyState = {
  companyId: number | null;
  companyName: string;
  setCompany: (id: number | null, name?: string) => void;
};

export const useCompanyStore = create<CompanyState>()(
  persist(
    (set) => ({
      companyId: null,
      companyName: "",
      setCompany: (id, name = "") => set({ companyId: id, companyName: id === null ? "" : name }),
    }),
    { name: "zetatech-active-company" },
  ),
);

export function useActiveCompany(): string | undefined {
  const id = useCompanyStore((s) => s.companyId);
  return id === null ? undefined : String(id);
}

export function useActiveCompanyID(): number | null {
  return useCompanyStore((s) => s.companyId);
}
