const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { z } = require("zod");
const { pool } = require("../db");
const { authRequired, requireRole } = require("../middleware/auth");

const router = express.Router();
// GET /auth/ping
router.get("/ping", (_req, res) => {
  res.json({ ok: true, ruta: "/auth/ping" });
});
// POST /auth/login
router.post("/login", async (req, res) => {
  const schema = z.object({
    usuario: z.string().min(2),
    clave: z.string().min(4),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
  }

  const { usuario, clave } = parsed.data;

  const [rows] = await pool.query(
    "SELECT id, nombre, usuario, clave_hash, rol, activo FROM usuarios WHERE usuario = ? LIMIT 1",
    [usuario]
  );

  if (rows.length === 0) return res.status(401).json({ message: "Credenciales incorrectas" });

  const u = rows[0];
  if (!u.activo) return res.status(403).json({ message: "Usuario inactivo" });

  const ok = await bcrypt.compare(clave, u.clave_hash);
  if (!ok) return res.status(401).json({ message: "Credenciales incorrectas" });

  const token = jwt.sign(
    { id: u.id, rol: u.rol, nombre: u.nombre, usuario: u.usuario },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "8h" }
  );

  res.json({
    token,
    user: { id: u.id, nombre: u.nombre, usuario: u.usuario, rol: u.rol },
  });
});

// GET /auth/me
router.get("/me", authRequired, async (req, res) => {
  res.json({ user: req.user });
});

// POST /auth/seed-admin  (solo para instalación local inicial)
// Crea un admin si no existe ninguno.
// Úsalo UNA VEZ y luego puedes borrar esta ruta si quieres.
router.post("/seed-admin", async (_req, res) => {
  const [rows] = await pool.query("SELECT COUNT(*) AS c FROM usuarios WHERE rol='ADMIN'");
  if (rows[0].c > 0) return res.status(409).json({ message: "Ya existe un ADMIN" });

  const usuario = "admin";
  const clave = "Admin123*"; // cámbiala luego
  const hash = await bcrypt.hash(clave, 10);

  await pool.query(
    "INSERT INTO usuarios (nombre, usuario, clave_hash, rol, activo) VALUES (?, ?, ?, 'ADMIN', 1)",
    ["Administrador", usuario, hash]
  );

  return res.json({
    message: "ADMIN creado",
    credenciales: { usuario, clave },
    recomendacion: "Inicia sesión y cambia la clave en un módulo de usuarios.",
  });
});

module.exports = router;