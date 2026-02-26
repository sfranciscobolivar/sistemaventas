// src/screens/LoginScreen.tsx
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSession } from "../security/session";

export default function LoginScreen() {
  const [usuario, setUsuario] = useState("admin");
  const [clave, setClave] = useState("Admin123*");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const { signIn } = useSession(); // ✅ IMPORTANTE: hook llamado
  const nav = useNavigate();

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await signIn(usuario, clave); // ✅ ahora sí es function
      nav("/", { replace: true });
    } catch (err: any) {
      setError(err?.message || "Error al iniciar sesión");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-xl p-6">
        <h1 className="text-xl font-semibold mb-4">Sistema de Ventas</h1>

        {error && (
          <div className="mb-4 rounded-lg bg-red-50 text-red-700 p-3 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-3">
          <input
            className="w-full border rounded-lg p-3"
            placeholder="Usuario"
            value={usuario}
            onChange={(e) => setUsuario(e.target.value)}
          />
          <input
            className="w-full border rounded-lg p-3"
            placeholder="Clave"
            type="password"
            value={clave}
            onChange={(e) => setClave(e.target.value)}
          />
          <button
            className="w-full rounded-lg bg-blue-600 text-white p-3 disabled:opacity-60"
            disabled={loading}
          >
            {loading ? "Ingresando..." : "Ingresar"}
          </button>
        </form>
      </div>
    </div>
  );
}