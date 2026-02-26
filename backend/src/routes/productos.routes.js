const express = require("express");
const { z } = require("zod");
const { pool } = require("../db");
const { authRequired, requireRole } = require("../middleware/auth");

const router = express.Router();
const ID_SUCURSAL = 1;

// GET /productos?buscar=xxx  (busca por nombre o codigo_barra)
router.get("/", authRequired, async (req, res) => {
  const buscar = (req.query.buscar || "").toString().trim();

  if (!buscar) {
    const [rows] = await pool.query(
      `SELECT id, codigo_barra, codigo_interno, nombre, categoria, precio_usd, costo_usd, maneja_unidad, stock_minimo, activo
       FROM productos
       WHERE activo = 1
       ORDER BY id DESC
       LIMIT 200`
    );
    return res.json(rows);
  }

  const like = `%${buscar}%`;
  const [rows] = await pool.query(
    `SELECT id, codigo_barra, codigo_interno, nombre, categoria, precio_usd, costo_usd, maneja_unidad, stock_minimo, activo
     FROM productos
     WHERE activo = 1
       AND (codigo_barra = ? OR codigo_interno = ? OR nombre LIKE ?)
     ORDER BY id DESC
     LIMIT 50`,
    [buscar, buscar, like]
  );

  res.json(rows);
});

// GET /productos/:id
router.get("/:id", authRequired, async (req, res) => {
  const id = Number(req.params.id);
  const [rows] = await pool.query(`SELECT * FROM productos WHERE id = ? LIMIT 1`, [id]);
  if (rows.length === 0) return res.status(404).json({ message: "Producto no encontrado" });
  res.json(rows[0]);
});

// POST /productos  (ADMIN)
router.post("/", authRequired, requireRole("ADMIN"), async (req, res) => {
  const schema = z.object({
    codigo_barra: z.string().min(1).max(64),
    codigo_interno: z.string().max(64).optional().nullable(),
    nombre: z.string().min(2).max(200),
    categoria: z.enum(["CELULAR", "REPUESTO", "ACCESORIO"]),
    precio_usd: z.number().min(0),
    costo_usd: z.number().min(0).optional().nullable(),
    maneja_unidad: z.number().int().min(0).max(1),
    stock_minimo: z.number().int().min(0).default(0),
    activo: z.number().int().min(0).max(1).default(1),
    stock_inicial: z.number().int().min(0).default(0) // para qty normal
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });

  const p = parsed.data;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [r] = await conn.query(
      `INSERT INTO productos
        (codigo_barra, codigo_interno, nombre, categoria, precio_usd, costo_usd, maneja_unidad, stock_minimo, activo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.codigo_barra,
        p.codigo_interno || null,
        p.nombre,
        p.categoria,
        p.precio_usd,
        p.costo_usd ?? null,
        p.maneja_unidad,
        p.stock_minimo,
        p.activo
      ]
    );

    const productoId = r.insertId;

    // Si NO maneja unidad, guardamos stock inicial
    if (p.maneja_unidad === 0) {
      await conn.query(
        `INSERT INTO stock_sucursal (id_sucursal, id_producto, cantidad)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE cantidad = VALUES(cantidad)`,
        [ID_SUCURSAL, productoId, p.stock_inicial]
      );
    }

    await conn.commit();

    const [rows] = await pool.query(`SELECT * FROM productos WHERE id = ?`, [productoId]);
    res.status(201).json({ message: "Producto creado", producto: rows[0] });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ message: "Error creando producto", error: err.message });
  } finally {
    conn.release();
  }
});

module.exports = router;