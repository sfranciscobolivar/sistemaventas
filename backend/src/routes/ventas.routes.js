// src/routes/ventas.routes.js
const express = require("express");
const { z } = require("zod");
const bcrypt = require("bcrypt");
const { pool } = require("../db");
const { authRequired, requireRole } = require("../middleware/auth");

const router = express.Router();
const ID_SUCURSAL = 1; // una sola sucursal operativa

// ======================================================
// BLINDAJE ANULAR_VENTA (elige 1 opción)
// ======================================================
// OPCION 1 (recomendada para empezar):
//  - ADMIN puede anular sin código
//  - SUPERVISOR/CAJERO requieren código ANULAR_VENTA
const ANULAR_POLICY = "OPCION_1_ADMIN_SIN_CODIGO";

// OPCION 2 (más rígida):
//  - TODOS requieren código (incluido ADMIN)
// const ANULAR_POLICY = "OPCION_2_TODOS_CON_CODIGO";

// OPCION 3 (más blindada todavía):
//  - ADMIN puede anular sin código
//  - SUPERVISOR/CAJERO requieren código
//  - y además el código NO puede haber sido creado por el mismo usuario que lo usa (2 personas)
// const ANULAR_POLICY = "OPCION_3_DOS_PERSONAS";

function policyRequiresCodeForUser(userRol) {
  if (ANULAR_POLICY === "OPCION_2_TODOS_CON_CODIGO") return true;
  // OPCION 1 y 3: ADMIN no requiere
  return userRol !== "ADMIN";
}

function policyRequiresTwoPeople() {
  return ANULAR_POLICY === "OPCION_3_DOS_PERSONAS";
}

// ======================================================
// Helper: consumir autorización (bcrypt)
// - amarrada a: sucursal + sesión_caja + acción + no usada + no expirada
// - OPCION 3: exige 2 personas (creador != usuario_uso)
// ======================================================
async function consumirAutorizacionBcrypt(conn, { accion, codigo, id_sesion_caja, id_usuario_uso }) {
  const [rows] = await conn.query(
    `SELECT id, codigo_hash, id_usuario_creador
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
  let creadorId = null;

  for (const r of rows) {
    const ok = await bcrypt.compare(String(codigo), r.codigo_hash);
    if (ok) {
      autorizacionId = r.id;
      creadorId = r.id_usuario_creador;
      break;
    }
  }

  if (!autorizacionId) throw new Error("Código de autorización incorrecto");

  // OPCION 3: 2 personas
  if (policyRequiresTwoPeople() && Number(creadorId) === Number(id_usuario_uso)) {
    throw new Error("Esta autorización debe ser generada por otro usuario (regla 2 personas)");
  }

  await conn.query(
    `UPDATE autorizaciones_temporales
     SET fecha_uso = NOW(), id_usuario_uso = ?
     WHERE id = ?`,
    [id_usuario_uso, autorizacionId]
  );

  return autorizacionId;
}

// ======================================================
// GET /ventas  (listado con filtros + paginación)
// ======================================================
// /ventas?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&estado=PAGADA|ANULADA&tipo_cliente=VITRINA|FIJO&q=texto&page=1&limit=20
router.get(
  "/",
  authRequired,
  requireRole("ADMIN", "CAJERO", "SUPERVISOR"),
  async (req, res) => {
    const schema = z.object({
      desde: z.string().optional(),
      hasta: z.string().optional(),
      estado: z.enum(["PAGADA", "ANULADA"]).optional(),
      tipo_cliente: z.enum(["VITRINA", "FIJO"]).optional(),
      q: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    });

    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ message: "Parámetros inválidos", errors: parsed.error.issues });
    }

    const { desde, hasta, estado, tipo_cliente, q, page, limit } = parsed.data;
    const offset = (page - 1) * limit;

    const where = ["v.id_sucursal = ?"];
    const params = [ID_SUCURSAL];

    if (estado) {
      where.push("v.estado = ?");
      params.push(estado);
    }

    if (tipo_cliente) {
      where.push("v.tipo_cliente = ?");
      params.push(tipo_cliente);
    }

    if (desde) {
      where.push("v.fecha_creacion >= ?");
      params.push(`${desde} 00:00:00`);
    }

    if (hasta) {
      where.push("v.fecha_creacion <= ?");
      params.push(`${hasta} 23:59:59`);
    }

    if (q && q.trim()) {
      const qq = q.trim();
      if (/^\d+$/.test(qq)) {
        where.push("(v.id = ? OR v.nombre_cliente LIKE ?)");
        params.push(Number(qq), `%${qq}%`);
      } else {
        where.push("v.nombre_cliente LIKE ?");
        params.push(`%${qq}%`);
      }
    }

    const whereSql = `WHERE ${where.join(" AND ")}`;

    const [[countRow]] = await pool.query(
      `SELECT COUNT(*) AS total
       FROM ventas v
       ${whereSql}`,
      params
    );

    const [rows] = await pool.query(
      `SELECT
          v.id,
          v.id_sesion_caja,
          v.tipo_cliente,
          v.nombre_cliente,
          v.total_usd,
          v.total_bs,
          v.tasa_usada,
          v.estado,
          v.id_usuario_creador,
          v.fecha_creacion,
          v.fecha_anulacion,
          v.id_usuario_anulacion,
          v.motivo_anulacion
       FROM ventas v
       ${whereSql}
       ORDER BY v.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return res.json({ page, limit, total: countRow.total, data: rows });
  }
);

// ======================================================
// GET /ventas/:id  (detalle completo)
// ======================================================
router.get(
  "/:id",
  authRequired,
  requireRole("ADMIN", "CAJERO", "SUPERVISOR"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ message: "ID inválido" });

    const [vRows] = await pool.query(
      `SELECT *
       FROM ventas
       WHERE id = ? AND id_sucursal = ?
       LIMIT 1`,
      [id, ID_SUCURSAL]
    );

    if (vRows.length === 0) return res.status(404).json({ message: "Venta no encontrada" });
    const venta = vRows[0];

    const [items] = await pool.query(
      `SELECT
          dv.id,
          dv.id_producto,
          p.nombre,
          p.codigo_barra,
          dv.cantidad,
          dv.precio_unitario_usd,
          dv.subtotal_usd,
          dv.id_unidad
       FROM detalle_venta dv
       INNER JOIN productos p ON p.id = dv.id_producto
       WHERE dv.id_venta = ?
       ORDER BY dv.id ASC`,
      [id]
    );

    const [pagos] = await pool.query(
      `SELECT id, moneda, metodo_pago, monto
       FROM pagos_venta
       WHERE id_venta = ?
       ORDER BY id ASC`,
      [id]
    );

    return res.json({ venta, items, pagos });
  }
);

// ======================================================
// POST /ventas  (crear venta)
// ======================================================
router.post(
  "/",
  authRequired,
  requireRole("ADMIN", "CAJERO", "SUPERVISOR"),
  async (req, res) => {
    const schema = z.object({
      tipo_cliente: z.enum(["VITRINA", "FIJO"]).default("VITRINA"),
      nombre_cliente: z.string().max(160).optional().nullable(),
      items: z
        .array(
          z.object({
            id_producto: z.number().int().positive(),
            cantidad: z.number().int().min(1),
            imei: z.string().optional().nullable(),
          })
        )
        .min(1),
      pagos: z
        .array(
          z.object({
            moneda: z.enum(["USD", "BS"]),
            metodo_pago: z.enum(["EFECTIVO", "TRANSFERENCIA", "TARJETA"]).default("EFECTIVO"),
            monto: z.number().positive(),
          })
        )
        .min(1),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
    }

    const data = parsed.data;
    const conn = await pool.getConnection();

    try {
      await conn.beginTransaction();

      const [cajaRows] = await conn.query(
        `SELECT id, tasa_bs_por_usd
         FROM sesiones_caja
         WHERE id_sucursal = ? AND estado = 'ABIERTA'
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [ID_SUCURSAL]
      );

      if (cajaRows.length === 0) throw new Error("No hay caja ABIERTA");
      const caja = cajaRows[0];

      const [ventaResult] = await conn.query(
        `INSERT INTO ventas
          (id_sucursal, id_sesion_caja, tipo_cliente, nombre_cliente,
           total_usd, total_bs, tasa_usada, estado, id_usuario_creador)
         VALUES (?, ?, ?, ?, 0, 0, ?, 'PAGADA', ?)`,
        [ID_SUCURSAL, caja.id, data.tipo_cliente, data.nombre_cliente || null, caja.tasa_bs_por_usd, req.user.id]
      );

      const ventaId = ventaResult.insertId;

      let total_usd = 0;

      for (const item of data.items) {
        const [pRows] = await conn.query(
          `SELECT id, precio_usd, maneja_unidad
           FROM productos
           WHERE id = ? AND activo = 1
           LIMIT 1`,
          [item.id_producto]
        );

        if (pRows.length === 0) throw new Error(`Producto ${item.id_producto} no existe o está inactivo`);
        const producto = pRows[0];

        let unidadId = null;

        if (Number(producto.maneja_unidad) === 1) {
          if (!item.imei) throw new Error("Debe enviar IMEI para este producto");
          if (item.cantidad !== 1) throw new Error("Productos con IMEI/Serial deben venderse con cantidad = 1");

          const [uRows] = await conn.query(
            `SELECT id
             FROM unidades_producto
             WHERE id_producto = ?
               AND id_sucursal = ?
               AND imei = ?
               AND estado = 'EN_STOCK'
             LIMIT 1
             FOR UPDATE`,
            [item.id_producto, ID_SUCURSAL, item.imei]
          );

          if (uRows.length === 0) throw new Error(`IMEI no disponible: ${item.imei}`);
          unidadId = uRows[0].id;

          await conn.query(`UPDATE unidades_producto SET estado = 'VENDIDO' WHERE id = ?`, [unidadId]);
        } else {
          const [sRows] = await conn.query(
            `SELECT cantidad
             FROM stock_sucursal
             WHERE id_sucursal = ? AND id_producto = ?
             LIMIT 1
             FOR UPDATE`,
            [ID_SUCURSAL, item.id_producto]
          );

          const disponible = sRows.length ? Number(sRows[0].cantidad) : 0;
          if (disponible < item.cantidad) throw new Error(`Stock insuficiente para producto ${item.id_producto}`);

          await conn.query(
            `UPDATE stock_sucursal
             SET cantidad = cantidad - ?
             WHERE id_sucursal = ? AND id_producto = ?`,
            [item.cantidad, ID_SUCURSAL, item.id_producto]
          );
        }

        const subtotal = Number(producto.precio_usd) * item.cantidad;
        total_usd += subtotal;

        await conn.query(
          `INSERT INTO detalle_venta
            (id_venta, id_producto, cantidad, precio_unitario_usd, subtotal_usd, id_unidad)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [ventaId, item.id_producto, item.cantidad, producto.precio_usd, subtotal, unidadId]
        );

        await conn.query(
          `INSERT INTO movimientos_inventario
            (id_sucursal, tipo_movimiento, tabla_referencia, id_referencia,
             id_producto, cantidad_entrada, cantidad_salida, id_usuario)
           VALUES (?, 'VENTA', 'ventas', ?, ?, 0, ?, ?)`,
          [ID_SUCURSAL, ventaId, item.id_producto, item.cantidad, req.user.id]
        );
      }

      const total_bs = Number(total_usd) * Number(caja.tasa_bs_por_usd);

      await conn.query(`UPDATE ventas SET total_usd = ?, total_bs = ? WHERE id = ?`, [total_usd, total_bs, ventaId]);

      for (const pago of data.pagos) {
        await conn.query(
          `INSERT INTO pagos_venta (id_venta, moneda, metodo_pago, monto)
           VALUES (?, ?, ?, ?)`,
          [ventaId, pago.moneda, pago.metodo_pago, pago.monto]
        );
      }

      await conn.commit();

      return res.status(201).json({
        message: "Venta registrada correctamente",
        venta_id: ventaId,
        total_usd,
        total_bs,
        tasa_usada: caja.tasa_bs_por_usd,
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
// POST /ventas/:id/anular  (BLINDADO)
// - Caja ABIERTA requerida (para amarrar autorización a sesión actual)
// - SUPERVISOR/CAJERO: requiere código ANULAR_VENTA (según policy)
// - ADMIN: puede sin código (según policy)
// - Opcional: restringe anular SOLO ventas de la sesión actual (muy recomendado)
// ======================================================
router.post(
  "/:id/anular",
  authRequired,
  requireRole("ADMIN", "SUPERVISOR", "CAJERO"),
  async (req, res) => {
    const ventaId = Number(req.params.id);
    if (!Number.isFinite(ventaId) || ventaId <= 0) {
      return res.status(400).json({ message: "ID de venta inválido" });
    }

    const schema = z.object({
      motivo: z.string().min(3).max(255),
      codigo_autorizacion: z.string().regex(/^\d{6}$/).optional().nullable(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });
    }

    const { motivo, codigo_autorizacion } = parsed.data;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      // Caja ABIERTA (sesión actual)
      const [cajaRows] = await conn.query(
        `SELECT id
         FROM sesiones_caja
         WHERE id_sucursal = ? AND estado = 'ABIERTA'
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [ID_SUCURSAL]
      );

      if (cajaRows.length === 0) throw new Error("No hay caja ABIERTA");
      const idSesionCajaActual = cajaRows[0].id;

      // Bloquear la venta
      const [vRows] = await conn.query(
        `SELECT *
         FROM ventas
         WHERE id = ? AND id_sucursal = ?
         LIMIT 1
         FOR UPDATE`,
        [ventaId, ID_SUCURSAL]
      );

      if (vRows.length === 0) throw new Error("Venta no encontrada");
      const venta = vRows[0];

      if (venta.estado !== "PAGADA") {
        throw new Error(`Solo se puede anular una venta PAGADA. Estado actual: ${venta.estado}`);
      }

      // ✅ RECOMENDADO: solo anular ventas de la sesión de caja actual
      // (evita anular ventas de días anteriores por error)
      // ADMIN puede saltar esto si quisieras, pero yo lo dejo para TODOS (más control)
      if (Number(venta.id_sesion_caja) !== Number(idSesionCajaActual)) {
        throw new Error("Solo se pueden anular ventas de la sesión de caja ABIERTA actual");
      }

      // Policy: ¿requiere código?
      const requiereCodigo = policyRequiresCodeForUser(req.user.rol);

      let autorizacionId = null;
      if (requiereCodigo) {
        if (!codigo_autorizacion) {
          throw new Error("Se requiere código de autorización ANULAR_VENTA");
        }

        autorizacionId = await consumirAutorizacionBcrypt(conn, {
          accion: "ANULAR_VENTA",
          codigo: codigo_autorizacion,
          id_sesion_caja: idSesionCajaActual,
          id_usuario_uso: req.user.id,
        });
      }

      // Bloquear items
      const [items] = await conn.query(
        `SELECT dv.id, dv.id_producto, dv.cantidad, dv.id_unidad, p.maneja_unidad
         FROM detalle_venta dv
         INNER JOIN productos p ON p.id = dv.id_producto
         WHERE dv.id_venta = ?
         FOR UPDATE`,
        [ventaId]
      );

      if (items.length === 0) throw new Error("La venta no tiene items para anular");

      // Revertir inventario
      for (const it of items) {
        const manejaUnidad = Number(it.maneja_unidad) === 1;

        if (manejaUnidad) {
          if (!it.id_unidad) {
            throw new Error(`Venta tiene producto con unidad pero sin id_unidad (id_producto=${it.id_producto})`);
          }

          const [uRows] = await conn.query(
            `SELECT id
             FROM unidades_producto
             WHERE id = ? AND id_sucursal = ?
             LIMIT 1
             FOR UPDATE`,
            [it.id_unidad, ID_SUCURSAL]
          );

          if (uRows.length === 0) throw new Error(`Unidad no encontrada (id_unidad=${it.id_unidad})`);

          await conn.query(`UPDATE unidades_producto SET estado = 'EN_STOCK' WHERE id = ?`, [it.id_unidad]);

          await conn.query(
            `INSERT INTO movimientos_inventario
              (id_sucursal, tipo_movimiento, tabla_referencia, id_referencia,
               id_producto, cantidad_entrada, cantidad_salida, id_usuario)
             VALUES (?, 'ANULACION', 'ventas', ?, ?, ?, 0, ?)`,
            [ID_SUCURSAL, ventaId, it.id_producto, it.cantidad, req.user.id]
          );
        } else {
          const [sRows] = await conn.query(
            `SELECT cantidad
             FROM stock_sucursal
             WHERE id_sucursal = ? AND id_producto = ?
             LIMIT 1
             FOR UPDATE`,
            [ID_SUCURSAL, it.id_producto]
          );

          if (sRows.length === 0) {
            await conn.query(
              `INSERT INTO stock_sucursal (id_sucursal, id_producto, cantidad)
               VALUES (?, ?, ?)`,
              [ID_SUCURSAL, it.id_producto, it.cantidad]
            );
          } else {
            await conn.query(
              `UPDATE stock_sucursal
               SET cantidad = cantidad + ?
               WHERE id_sucursal = ? AND id_producto = ?`,
              [it.cantidad, ID_SUCURSAL, it.id_producto]
            );
          }

          await conn.query(
            `INSERT INTO movimientos_inventario
              (id_sucursal, tipo_movimiento, tabla_referencia, id_referencia,
               id_producto, cantidad_entrada, cantidad_salida, id_usuario)
             VALUES (?, 'ANULACION', 'ventas', ?, ?, ?, 0, ?)`,
            [ID_SUCURSAL, ventaId, it.id_producto, it.cantidad, req.user.id]
          );
        }
      }

      // Marcar venta ANULADA (auditoría)
      await conn.query(
        `UPDATE ventas
         SET estado = 'ANULADA',
             fecha_anulacion = NOW(),
             id_usuario_anulacion = ?,
             motivo_anulacion = ?
         WHERE id = ?`,
        [req.user.id, motivo, ventaId]
      );

      await conn.commit();

      return res.json({
        message: "Venta anulada correctamente",
        venta_id: ventaId,
        estado: "ANULADA",
        motivo,
        autorizacion_id: autorizacionId,
        policy: ANULAR_POLICY,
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