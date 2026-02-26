export type Rol = "ADMIN" | "SUPERVISOR" | "CAJERO";

export function can(userRole: Rol, allowed: Rol[]) {
  return allowed.includes(userRole);
}