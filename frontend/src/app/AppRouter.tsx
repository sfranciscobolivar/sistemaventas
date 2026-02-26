import { BrowserRouter, Routes, Route } from "react-router-dom";
import Shell from "../ui/Shell";
import LoginScreen from "../screens/LoginScreen";
import HomeScreen from "../screens/HomeScreen";
import { RequireAuth, RequireRole } from "../security/guards";

function CajaHome() {
  return <div className="bg-white rounded-2xl p-6 shadow">Módulo Caja</div>;
}
function VentasHome() {
  return <div className="bg-white rounded-2xl p-6 shadow">Módulo Ventas</div>;
}

export default function AppRouter() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginScreen />} />

        <Route element={<RequireAuth />}>
          <Route element={<Shell />}>
            <Route path="/" element={<HomeScreen />} />

            <Route element={<RequireRole roles={["ADMIN", "SUPERVISOR"]} />}>
              <Route path="/caja" element={<CajaHome />} />
            </Route>

            <Route element={<RequireRole roles={["ADMIN", "SUPERVISOR", "CAJERO"]} />}>
              <Route path="/ventas" element={<VentasHome />} />
            </Route>

            <Route path="*" element={<div className="p-6">404</div>} />
          </Route>
        </Route>
      </Routes>
    </BrowserRouter>
  );
}