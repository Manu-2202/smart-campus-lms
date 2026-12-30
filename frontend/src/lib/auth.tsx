import { createContext, useContext, useEffect, useRef, ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { io } from "socket.io-client";
import { get, send } from "./api";

export type Role = "super_admin" | "college_admin" | "hod" | "faculty" | "student";
export type Me = {
  _id: string;
  name: string;
  email: string;
  role: Role;
  collegeId?: string;
  departmentId?: string;
  college?: { _id: string; name: string; code: string };
  department?: { _id: string; name: string; code: string };
  rollNo?: string;
  employeeId?: string;
  year?: number;
  semester?: number;
  batch?: string;
  phone?: string;
  permissions?: string[];
  uiTheme?: { accent?: string; surface?: string; mode?: string; customHex?: string };
};

const Ctx = createContext<{ me: Me | null; loading: boolean; logout: () => Promise<void> }>({ me: null, loading: true, logout: async () => {} });

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/auth/me").catch(() => null), retry: false });
  const kickingRef = useRef(false);

  useEffect(() => {
    const kick = () => {
      if (kickingRef.current) return;
      kickingRef.current = true;
      qc.clear();
      if (!location.pathname.startsWith("/login")) {
        location.href = "/login?reason=replaced";
      }
    };
    window.addEventListener("sc-session-replaced", kick);
    if (!data?._id) {
      return () => { window.removeEventListener("sc-session-replaced", kick); };
    }
    kickingRef.current = false;
    const sock = io({ withCredentials: true, transports: ["websocket", "polling"] });
    sock.on("session:replaced", kick);
    sock.on("connect_error", (err: any) => {
      if (err?.message === "session_replaced") kick();
    });
    return () => {
      window.removeEventListener("sc-session-replaced", kick);
      sock.disconnect();
    };
  }, [data?._id, qc]);

  return <Ctx.Provider value={{ me: data ?? null, loading: isLoading, logout: async () => { await send("/auth/logout"); qc.clear(); location.href = "/login"; } }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
export const isSuperAdmin = (r?: string) => r === "super_admin";
export const isCollegeAdmin = (r?: string) => r === "super_admin" || r === "college_admin";
export const isAdmin = isCollegeAdmin;
export const isDeptLeader = (r?: string) => r === "super_admin" || r === "college_admin" || r === "hod";
export const isStaff = (r?: string) => r === "super_admin" || r === "college_admin" || r === "hod" || r === "faculty";
export const hasPermission = (me: Me | null | undefined, perm: string) => {
  if (!me) return false;
  const p = me.permissions ?? [];
  return p.includes("*") || p.includes(perm) || p.includes(perm.split(":")[0] + ":*");
};
