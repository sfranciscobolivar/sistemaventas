import { NavLink } from "react-router-dom";
import { useSession } from "../security/session";
import { can } from "../security/roles";

type Item = { to: string; label: string; roles?: Array<"ADMIN" | "SUPERVISOR" | "CAJERO"> };

const items: Item[] = [
  { to: "/", label: "Dashboard", roles: ["ADMIN", "SUPERVISOR", "CAJERO"] },
  { to: "/caja", label: "Caja", roles: ["ADMIN", "SUPERVISOR"] },
  { to: "/ventas", label: "Ventas", roles: ["ADMIN", "SUPERVISOR", "CAJERO"] },
  { to: "/config", label: "Configuración", roles: ["ADMIN"] },
];

export default function Sidebar() {
  const { user } = useSession();

  return (
    <aside className="w-64 bg-white border-r h-screen sticky top-0">
      <div className="p-4 border-b">
        <div className="text-lg font-semibold">Sistema de Ventas</div>
        <div className="text-xs text-slate-500">
          {user?.usuario} · {user?.rol}
        </div>
      </div>

      <nav className="p-3 space-y-1">
        {items
          .filter((it) => !it.roles || (user && can(user.rol, it.roles)))
          .map((it) => (
            <NavLink
              key={it.to}
              to={it.to}
              className={({ isActive }) =>
                `block px-3 py-2 rounded-lg text-sm ${
                  isActive ? "bg-slate-900 text-white" : "hover:bg-slate-100 text-slate-700"
                }`
              }
              end
            >
              {it.label}
            </NavLink>
          ))}
      </nav>
    </aside>
  );
}