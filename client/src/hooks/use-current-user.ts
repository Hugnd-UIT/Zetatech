"use client";

import { useEffect, useState } from "react";

import { auth, type CurrentUser } from "@/lib/auth";

const guest: CurrentUser = { id: "1", name: "ZETATECH", username: "zetatech", email: "", avatar: "", role: "operator" };

export function useCurrentUser(): CurrentUser {
  const [user, setUser] = useState<CurrentUser>(guest);

  useEffect(() => {
    const current = auth.getCurrentUser();
    if (current) setUser(current);
  }, []);

  return user;
}
