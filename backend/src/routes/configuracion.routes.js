const express = require("express");
const { z } = require("zod");
const { pool } = require("../db");
const { authRequired, requireRole } = require("../middleware/auth");

const router = express.Router();
const ID_SUCURSAL = 1;

// GET /configuracion
router.get("/", authRequired, requireRole("ADMIN"), async (_req, res) => {
  const [rows] = await pool.query(
    `SELECT *
     FROM configuracion_sistema
     WHERE id_sucursal = ?
     LIMIT 1`,
    [ID_SUCURSAL]
  );

  if (rows.length === 0) return res.status(404).json({ message: "Configuración no encontrada" });
  res.json(rows[0]);
});

// PUT /configuracion
router.put("/", authRequired, requireRole("ADMIN"), async (req, res) => {
  const schema = z.object({
    ancho_ticket_mm: z.enum(["58", "80"]).optional(),
    nombre_impresora: z.string().max(200).optional().nullable(),
    mostrar_total_bs: z.number().int().min(0).max(1).optional(),

    encabezado_linea1: z.string().max(200).optional().nullable(),
    encabezado_linea2: z.string().max(200).optional().nullable(),
    encabezado_linea3: z.string().max(200).optional().nullable(),

    pie_linea1: z.string().max(200).optional().nullable(),
    pie_linea2: z.string().max(200).optional().nullable(),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });

  const c = parsed.data;

  // Construye update dinámico
  const fields = [];
  const values = [];

  for (const [k, v] of Object.entries(c)) {
    fields.push(`${k} = ?`);
    values.push(v ?? null);
  }

  if (fields.length === 0) {
    return res.status(400).json({ message: "No enviaste campos para actualizar" });
  }

  fields.push(`actualizado_por = ?`);
  values.push(req.user.id);

  values.push(ID_SUCURSAL);

  await pool.query(
    `UPDATE configuracion_sistema
     SET ${fields.join(", ")}
     WHERE id_sucursal = ?`,
    values
  );

  const [rows] = await pool.query(
    `SELECT * FROM configuracion_sistema WHERE id_sucursal = ? LIMIT 1`,
    [ID_SUCURSAL]
  );

  res.json({ message: "Configuración actualizada", configuracion: rows[0] });
});

module.exports = router;