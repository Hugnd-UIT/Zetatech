"use client";

import { useEffect, useState } from "react";

export function setLocalStorageValue(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch (err) {
    if (process.env.NODE_ENV !== "production") {
      console.error("[localStorage] Failed to write value:", err);
    }
  }
}

export function getLocalStorageValue(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function removeLocalStorageValue(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {}
}
