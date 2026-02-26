const express = require("express");
const { z } = require("zod");
const { pool } = require("../db");
const { authRequired, requireRole } = require("../middleware/auth");

const router = express.Router();
const ID_SUCURSAL = 1;

// POST /unidades -> ingresar un celular (unidad)
router.post("/", authRequired, requireRole("ADMIN"), async (req, res) => {
  const schema = z.object({
    id_producto: z.number().int().positive(),
    imei: z.string().min(5).max(40),
    serial: z.string().max(80).optional().nullable()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.issues });

  const { id_producto, imei, serial } = parsed.data;

  // Validar que producto maneja unidad
  const [pRows] = await pool.query(`SELECT id, maneja_unidad FROM productos WHERE id = ? LIMIT 1`, [id_producto]);
  if (pRows.length === 0) return res.status(404).json({ message: "Producto no existe" });
  if (pRows[0].maneja_unidad !== 1) return res.status(400).json({ message: "Este producto no maneja unidades (IMEI/Serial)" });

  try {
    const [r] = await pool.query(
      `INSERT INTO unidades_producto (id_producto, id_sucursal, imei, serial, estado)
       VALUES (?, ?, ?, ?, 'EN_STOCK')`,
      [id_producto, ID_SUCURSAL, imei, serial || null]
    );
    const [rows] = await pool.query(`SELECT * FROM unidades_producto WHERE id = ?`, [r.insertId]);
    res.status(201).json({ message: "Unidad registrada", unidad: rows[0] });
  } catch (err) {
    res.status(500).json({ message: "Error registrando unidad", error: err.message });
  }
});

// GET /unidades/buscar?imei=xxx&serial=yyy
router.get("/buscar", authRequired, async (req, res) => {
  const imei = (req.query.imei || "").toString().trim();
  const serial = (req.query.serial || "").toString().trim();

  if (!imei && !serial) return res.status(400).json({ message: "Debes enviar imei o serial" });

  const [rows] = await pool.query(
    `SELECT u.*, p.nombre AS producto
     FROM unidades_producto u
     JOIN productos p ON p.id = u.id_producto
     WHERE u.id_sucursal = ?
       AND (u.imei = ? OR u.serial = ?)
     LIMIT 10`,
    [ID_SUCURSAL, imei || "__NO__", serial || "__NO__"]
  );

  res.json(rows);
});

module.exports = router;