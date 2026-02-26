// src/security/guards.tsx
import { Navigate } from "react-router-dom";
import { useSession } from "./session";

export default function RequireAuth({ children }: { children: JSX.Element }) {
  const { isLoading, isAuth } = useSession();

  if (isLoading) return null;
  if (!isAuth) return <Navigate to="/login" replace />;

  return children;
}