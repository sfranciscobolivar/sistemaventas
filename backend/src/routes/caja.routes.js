// src/routes/caja.routes.js
const express = require("express");
const { z } = require("zod");
const bcrypt = require("bcrypt");
const { pool } = require("../db");
const { authRequired, requireRole } = require("../middleware/auth");

const router = express.Router();
const ID_SUCURSAL = 1;

// ======================================================
// Helper: consumir autorización (bcrypt)
// ======================================================
async function consumirAutorizacionBcrypt(conn, { accion, codigo, id_sesion_caja, id_usuario_uso }) {
  const [rows] = await conn.query(
    `SELECT id, codigo_hash
     FROM autorizaciones_temporales
     WHERE id_sucursal = ?
       AND id_sesion_caja = ?
       AND accion = ?
       AND fecha_uso IS NULL
       AND fecha_expiracion > NOW()
     ORDER BY id DESC
     LIMIT 10
     FOR UPDATE`,
    [ID_SUCURSAL, id_sesion_caja, accion]
  );

  if (rows.length === 0) throw new Error("No hay autorización vigente para esa acción (o expiró)");

  let autorizacionId = null;
  for (const r of rows) {
    const ok = await bcrypt.compare(String(codigo), r.codigo_hash);
    if (ok) {
      autorizacionId = r.id;
      break;
    }
  }

  if (!autorizacionId) throw new Error("Código de autorización incorrecto");

  await conn.query(
    `UPDATE autorizaciones_temporales
     SET fecha_uso = NOW(), id_usuario_uso = ?
     WHERE id = ?`,
    [id_usuario_uso, autorizacionId]
  );

  return autorizacionId;
}

// ======================================================
// GET /caja/actual
// ======================================================
router.get("/actual", authRequired, async (_req, res) => {
  const [rows] = await pool.query(
    `SELECT *
     FROM sesiones_caja
     WHERE id_sucursal = ? AND estado = 'ABIERTA'
     ORDER BY id DESC
     LIMIT 1`,
    [ID_SUCURSAL]
  );

  return res.json({ abierta: rows.length > 0, sesion: rows[0] || null });
});

// ======================================================
// POST /caja/abrir
// ======================================================
router.post(
  "/abrir",
  authRequired,
  requireRole("ADMIN", "CAJERO", "SUPERVISOR"),
  async (req, res) => {
    const schema = z.object({
      monto_apertura_usd: z.number().min(0),
      monto_apertura_bs: z.number().min(0),
      tasa_bs_por_usd: z.number().positive(),
      observaciones: z.string().max(255).optional().nullable(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
    }

    const [openRows] = await pool.query(
      `SELECT id
       FROM sesiones_caja
       WHERE id_sucursal = ? AND estado = 'ABIERTA'
       LIMIT 1`,
      [ID_SUCURSAL]
    );

    if (openRows.length > 0) {
      return res.status(409).json({ message: "Ya existe una caja ABIERTA", id_sesion: openRows[0].id });
    }

    const { monto_apertura_usd, monto_apertura_bs, tasa_bs_por_usd, observaciones } = parsed.data;

    const [result] = await pool.query(
      `INSERT INTO sesiones_caja
        (id_sucursal, id_usuario_apertura, monto_apertura_usd, monto_apertura_bs, tasa_bs_por_usd, estado, observaciones)
       VALUES (?, ?, ?, ?, ?, 'ABIERTA', ?)`,
      [ID_SUCURSAL, req.user.id, monto_apertura_usd, monto_apertura_bs, tasa_bs_por_usd, observaciones || null]
    );

    const [sesionRows] = await pool.query(`SELECT * FROM sesiones_caja WHERE id = ?`, [result.insertId]);

    return res.status(201).json({ message: "Caja abierta correctamente", sesion: sesionRows[0] });
  }
);

// ======================================================
// POST /caja/cambiar-tasa ✅ BLINDADO con autorización temporal
// Body: { nueva_tasa_bs_por_usd, observaciones, codigo_autorizacion? }
// - ADMIN puede cambiar sin código
// - SUPERVISOR requiere código CAMBIAR_TASA
// ======================================================
router.post(
  "/cambiar-tasa",
  authRequired,
  requireRole("ADMIN", "SUPERVISOR"),
  async (req, res) => {
    const schema = z.object({
      nueva_tasa_bs_por_usd: z.number().positive(),
      observaciones: z.string().max(255).optional().nullable(),
      codigo_autorizacion: z.string().regex(/^\d{6}$/).optional().nullable(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
    }

    const { nueva_tasa_bs_por_usd, observaciones, codigo_autorizacion } = parsed.data;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      // Caja ABIERTA bloqueada
      const [cajaRows] = await conn.query(
        `SELECT id, tasa_bs_por_usd, observaciones
         FROM sesiones_caja
         WHERE id_sucursal = ? AND estado = 'ABIERTA'
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [ID_SUCURSAL]
      );

      if (cajaRows.length === 0) throw new Error("No hay caja ABIERTA");
      const sesion = cajaRows[0];

      // Requiere código si NO es ADMIN
      let autorizacionId = null;
      if (req.user.rol !== "ADMIN") {
        if (!codigo_autorizacion) throw new Error("Se requiere código de autorización para CAMBIAR_TASA");

        autorizacionId = await consumirAutorizacionBcrypt(conn, {
          accion: "CAMBIAR_TASA",
          codigo: codigo_autorizacion,
          id_sesion_caja: sesion.id,
          id_usuario_uso: req.user.id,
        });
      }

      const tasa_anterior = Number(sesion.tasa_bs_por_usd);
      const tasa_nueva = Number(nueva_tasa_bs_por_usd);

      // (Opcional pro) anexar a observaciones de sesión sin pisar
      // Si mandas "observaciones" en el body, se agrega como texto principal.
      // Además se anexa un tag corto del cambio de tasa.
      const obsActual = sesion.observaciones ? String(sesion.observaciones) : "";
      const obsUser = observaciones ? String(observaciones) : "";
      const tag = `Tasa ${tasa_anterior}→${tasa_nueva}`;

      // Construcción: (observaciones del user) + (tag) + (lo que ya existía)
      // Evita duplicar tag si ya existe
      let obsNueva = obsActual;
      const partes = [];

      if (obsUser) partes.push(obsUser);
      if (!obsActual.includes(tag)) partes.push(tag);

      if (partes.length > 0) {
        const pref = partes.join(" | ");
        obsNueva = obsActual ? `${pref} | ${obsActual}` : pref;
        // recorte seguridad a 255
        if (obsNueva.length > 255) obsNueva = obsNueva.slice(0, 255);
      }

      await conn.query(
        `UPDATE sesiones_caja
         SET tasa_bs_por_usd = ?, observaciones = ?
         WHERE id = ?`,
        [tasa_nueva, obsNueva || null, sesion.id]
      );

      // Historial (OPCIÓN 1)
      await conn.query(
        `INSERT INTO historial_tasa_caja
          (id_sucursal, id_sesion_caja, tasa_anterior, tasa_nueva, id_usuario, autorizacion_id, observaciones)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [ID_SUCURSAL, sesion.id, tasa_anterior, tasa_nueva, req.user.id, autorizacionId, observaciones || null]
      );

      await conn.commit();

      return res.json({
        message: "Tasa actualizada correctamente",
        sesion_id: sesion.id,
        tasa_anterior,
        tasa_nueva,
        autorizacion_id: autorizacionId,
      });
    } catch (err) {
      await conn.rollback();
      return res.status(400).json({ message: err.message });
    } finally {
      conn.release();
    }
  }
);

// ======================================================
// GET /caja/historial-tasa
// /caja/historial-tasa?page=1&limit=20&id_sesion_caja=2
// ======================================================
router.get(
  "/historial-tasa",
  authRequired,
  requireRole("ADMIN", "SUPERVISOR"),
  async (req, res) => {
    const schema = z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      id_sesion_caja: z.coerce.number().int().min(1).optional(),
    });

    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ message: "Parámetros inválidos", errors: parsed.error.issues });
    }

    const { page, limit, id_sesion_caja } = parsed.data;
    const offset = (page - 1) * limit;

    let sesionId = id_sesion_caja;

    if (!sesionId) {
      // toma la caja ABIERTA, si no hay, la última
      const [sRows] = await pool.query(
        `SELECT id
         FROM sesiones_caja
         WHERE id_sucursal = ?
         ORDER BY (estado='ABIERTA') DESC, id DESC
         LIMIT 1`,
        [ID_SUCURSAL]
      );
      if (sRows.length === 0) return res.status(404).json({ message: "No hay sesiones de caja" });
      sesionId = sRows[0].id;
    }

    const [[countRow]] = await pool.query(
      `SELECT COUNT(*) AS total
       FROM historial_tasa_caja
       WHERE id_sucursal = ? AND id_sesion_caja = ?`,
      [ID_SUCURSAL, sesionId]
    );

    const [rows] = await pool.query(
      `SELECT
          id,
          id_sesion_caja,
          tasa_anterior,
          tasa_nueva,
          id_usuario,
          autorizacion_id,
          observaciones,
          fecha_creacion
       FROM historial_tasa_caja
       WHERE id_sucursal = ? AND id_sesion_caja = ?
       ORDER BY id DESC
       LIMIT ? OFFSET ?`,
      [ID_SUCURSAL, sesionId, limit, offset]
    );

    return res.json({ page, limit, total: countRow.total, id_sesion_caja: sesionId, data: rows });
  }
);

// ======================================================
// POST /caja/cerrar  ✅ DEFINITIVO (guarda totales + montos + diferencias)
// Body: { monto_cierre_usd, monto_cierre_bs, observaciones? }
// ======================================================
router.post(
  "/cerrar",
  authRequired,
  requireRole("ADMIN", "CAJERO", "SUPERVISOR"),
  async (req, res) => {
    const schema = z.object({
      monto_cierre_usd: z.number().min(0),
      monto_cierre_bs: z.number().min(0),
      observaciones: z.string().max(255).optional().nullable(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
    }

    const { monto_cierre_usd, monto_cierre_bs, observaciones } = parsed.data;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const [rows] = await conn.query(
        `SELECT *
         FROM sesiones_caja
         WHERE id_sucursal = ? AND estado = 'ABIERTA'
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [ID_SUCURSAL]
      );

      if (rows.length === 0) throw new Error("No hay caja ABIERTA");
      const sesion = rows[0];

      const [resumen] = await conn.query(
        `SELECT
            COUNT(*) AS cantidad_ventas,
            COALESCE(SUM(total_usd),0) AS total_usd,
            COALESCE(SUM(total_bs),0) AS total_bs
         FROM ventas
         WHERE id_sesion_caja = ? AND estado = 'PAGADA'`,
        [sesion.id]
      );

      const cantidad_ventas = Number(resumen[0].cantidad_ventas || 0);
      const total_ventas_usd = Number(resumen[0].total_usd || 0);
      const total_ventas_bs = Number(resumen[0].total_bs || 0);

      // esperado = apertura + ventas
      const esperado_usd = Number(sesion.monto_apertura_usd || 0) + total_ventas_usd;
      const esperado_bs = Number(sesion.monto_apertura_bs || 0) + total_ventas_bs;

      const diferencia_usd = Number(monto_cierre_usd) - esperado_usd;
      const diferencia_bs = Number(monto_cierre_bs) - esperado_bs;

      await conn.query(
        `UPDATE sesiones_caja
         SET estado = 'CERRADA',
             fecha_cierre = NOW(),
             id_usuario_cierre = ?,
             total_ventas_usd = ?,
             total_ventas_bs = ?,
             monto_cierre_usd = ?,
             monto_cierre_bs = ?,
             diferencia_usd = ?,
             diferencia_bs = ?,
             observaciones = ?
         WHERE id = ?`,
        [
          req.user.id,
          total_ventas_usd,
          total_ventas_bs,
          monto_cierre_usd,
          monto_cierre_bs,
          diferencia_usd,
          diferencia_bs,
          observaciones || sesion.observaciones || null,
          sesion.id,
        ]
      );

      await conn.commit();

      return res.json({
        message: "Caja cerrada correctamente",
        sesion_id: sesion.id,
        resumen: { cantidad_ventas, total_ventas_usd, total_ventas_bs },
        calculo: { esperado_usd, esperado_bs, diferencia_usd, diferencia_bs },
      });
    } catch (err) {
      await conn.rollback();
      return res.status(400).json({ message: err.message });
    } finally {
      conn.release();
    }
  }
);

module.exports = router;