const express = require("express");
const { pool } = require("../db");
const { authRequired } = require("../middleware/auth");

const router = express.Router();
const ID_SUCURSAL = 1;

// GET /stock -> lista stock qty + stock por unidades
router.get("/", authRequired, async (_req, res) => {
  const [qtyRows] = await pool.query(
    `SELECT p.id, p.nombre, p.codigo_barra, p.maneja_unidad, s.cantidad
     FROM productos p
     LEFT JOIN stock_sucursal s
       ON s.id_producto = p.id AND s.id_sucursal = ?
     WHERE p.activo = 1
     ORDER BY p.id DESC
     LIMIT 300`,
    [ID_SUCURSAL]
  );

  // stock real de celulares por unidades EN_STOCK
  const [unitRows] = await pool.query(
    `SELECT p.id AS id_producto, COUNT(*) AS unidades_en_stock
     FROM unidades_producto u
     JOIN productos p ON p.id = u.id_producto
     WHERE u.id_sucursal = ? AND u.estado = 'EN_STOCK'
     GROUP BY p.id`,
    [ID_SUCURSAL]
  );

  const unitMap = new Map(unitRows.map(r => [r.id_producto, r.unidades_en_stock]));

  const data = qtyRows.map(r => ({
    ...r,
    unidades_en_stock: r.maneja_unidad ? (unitMap.get(r.id) || 0) : null
  }));

  res.json(data);
});

module.exports = router;