// src/routes/autorizaciones.routes.js
const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { z } = require("zod");
const { pool } = require("../db");
const { authRequired, requireRole } = require("../middleware/auth");

const router = express.Router();
const ID_SUCURSAL = 1;

function generarCodigo6() {
  const n = crypto.randomInt(0, 1000000);
  return String(n).padStart(6, "0");
}

// ======================================================
// POST /autorizaciones
// ✅ SOLO ADMIN genera autorizaciones (control total)
// Body: { accion: "CAMBIAR_TASA" | "ANULAR_VENTA", minutos: 5 }
// ======================================================
router.post(
  "/",
  authRequired,
  requireRole("ADMIN"),
  async (req, res) => {
    const schema = z.object({
      accion: z.enum(["CAMBIAR_TASA", "ANULAR_VENTA"]),
      minutos: z.coerce.number().int().min(1).max(60).default(5),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
    }

    const { accion, minutos } = parsed.data;

    try {
      // Caja ABIERTA (necesitamos id_sesion_caja)
      const [cajaRows] = await pool.query(
        `SELECT id
         FROM sesiones_caja
         WHERE id_sucursal = ? AND estado = 'ABIERTA'
         ORDER BY id DESC
         LIMIT 1`,
        [ID_SUCURSAL]
      );

      if (cajaRows.length === 0) {
        return res.status(409).json({ message: "No hay caja ABIERTA. Abra caja para generar autorizaciones." });
      }

      const id_sesion_caja = cajaRows[0].id;

      const codigo = generarCodigo6();
      const codigo_hash = await bcrypt.hash(codigo, 10);

      await pool.query(
        `INSERT INTO autorizaciones_temporales
          (id_sucursal, id_sesion_caja, accion, codigo_hash, id_usuario_creador, fecha_creacion, fecha_expiracion)
         VALUES (?, ?, ?, ?, ?, NOW(), DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
        [ID_SUCURSAL, id_sesion_caja, accion, codigo_hash, req.user.id, minutos]
      );

      return res.status(201).json({
        message: "Autorización creada",
        accion,
        minutos,
        codigo,
        expira_en_minutos: minutos,
      });
    } catch (err) {
      return res.status(500).json({ message: "Error interno", detail: err.message });
    }
  }
);

// ======================================================
// POST /autorizaciones/usar
// (Opcional, por si quieres validar/consumir desde frontend)
// Body: { accion: "...", codigo: "123456" }
// ======================================================
router.post(
  "/usar",
  authRequired,
  requireRole("ADMIN", "SUPERVISOR", "CAJERO"),
  async (req, res) => {
    const schema = z.object({
      accion: z.enum(["CAMBIAR_TASA", "ANULAR_VENTA"]),
      codigo: z.string().regex(/^\d{6}$/, "El código debe ser de 6 dígitos"),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
    }

    const { accion, codigo } = parsed.data;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const [cajaRows] = await conn.query(
        `SELECT id
         FROM sesiones_caja
         WHERE id_sucursal = ? AND estado = 'ABIERTA'
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [ID_SUCURSAL]
      );

      if (cajaRows.length === 0) {
        await conn.rollback();
        return res.status(409).json({ message: "No hay caja ABIERTA" });
      }
      const id_sesion_caja = cajaRows[0].id;

      const [rows] = await conn.query(
        `SELECT id, codigo_hash
         FROM autorizaciones_temporales
         WHERE id_sucursal = ?
           AND id_sesion_caja = ?
           AND accion = ?
           AND fecha_uso IS NULL
           AND NOW() <= fecha_expiracion
         ORDER BY id DESC
         LIMIT 10
         FOR UPDATE`,
        [ID_SUCURSAL, id_sesion_caja, accion]
      );

      if (rows.length === 0) {
        await conn.rollback();
        return res.status(404).json({ message: "No hay autorización vigente para esa acción (o expiró)" });
      }

      let autorizacionId = null;
      for (const r of rows) {
        const ok = await bcrypt.compare(String(codigo), r.codigo_hash);
        if (ok) {
          autorizacionId = r.id;
          break;
        }
      }

      if (!autorizacionId) {
        await conn.rollback();
        return res.status(401).json({ message: "Código inválido" });
      }

      await conn.query(
        `UPDATE autorizaciones_temporales
         SET fecha_uso = NOW(),
             id_usuario_uso = ?
         WHERE id = ?`,
        [req.user.id, autorizacionId]
      );

      await conn.commit();
      return res.json({
        ok: true,
        message: "Autorización validada y consumida",
        accion,
        autorizacion_id: autorizacionId,
      });
    } catch (err) {
      await conn.rollback();
      return res.status(500).json({ message: "Error interno", detail: err.message });
    } finally {
      conn.release();
    }
  }
);

module.exports = router;