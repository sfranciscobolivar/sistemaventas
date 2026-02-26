// src/security/session.ts
import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { apiFetch } from "../core/http";
import { loadToken, saveToken, clearToken } from "../core/storage";
import type { Role } from "./roles";

export type AuthUser = {
  id: number;
  usuario: string;
  rol: Role;
};

type LoginResponse = {
  token: string;
  user?: AuthUser;
};

type SessionContextValue = {
  token: string | null;
  user: AuthUser | null;
  isAuth: boolean;
  isLoading: boolean;
  signIn: (usuario: string, clave: string) => Promise<void>;
  signOut: () => void;
};

const SessionContext = createContext<SessionContextValue | null>(null);

function parseJwt(token: string): any {
  try {
    const base64Url = token.split(".")[1];
    const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(jsonPayload);
  } catch {
    return null;
  }
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const t = loadToken();
    setToken(t);
    setIsLoading(false);
  }, []);

  const signIn = async (usuario: string, clave: string) => {
    const resp = await apiFetch<LoginResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ usuario, clave }),
    });

    const t = resp.token;
    let u = resp.user || null;

    if (!u) {
      const payload = parseJwt(t);
      u = {
        id: Number(payload?.id || payload?.userId || 0),
        usuario: String(payload?.usuario || payload?.username || usuario),
        rol: (payload?.rol || payload?.role || "CAJERO") as Role,
      };
    }

    saveToken(t);
    setToken(t);
    setUser(u);
  };

  const signOut = () => {
    clearToken();
    setToken(null);
    setUser(null);
  };

  const value = useMemo(
    () => ({ token, user, isAuth: !!token, isLoading, signIn, signOut }),
    [token, user, isLoading]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession debe usarse dentro de <SessionProvider>");
  return ctx;
}