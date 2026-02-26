import { useSession } from "../security/session";

export default function Topbar() {
  const { logout } = useSession();

  return (
    <header className="h-14 bg-white border-b flex items-center justify-between px-4">
      <div className="text-sm text-slate-600">Panel</div>
      <button
        onClick={logout}
        className="text-sm px-3 py-2 rounded-lg bg-slate-900 text-white hover:opacity-90"
      >
        Salir
      </button>
    </header>
  );
}