//Servidor Express base socrateb
require("dotenv").config();
const express = require("express");
const cors = require("cors");

const authRoutes = require("./routes/auth.routes");
const cajaRoutes = require("./routes/caja.routes.js");
const productosRoutes = require("./routes/productos.routes.js");
const stockRoutes = require("./routes/stock.routes.js");
const unidadesRoutes = require("./routes/unidades.routes.js");
const ventasRoutes = require("./routes/ventas.routes.js");
const configuracionRoutes = require("./routes/configuracion.routes.js");
const autorizacionesRoutes = require("./routes/autorizaciones.routes.js");


const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => res.json({ ok: true }));

app.use("/auth", authRoutes);
app.use("/caja", cajaRoutes);
app.use("/productos", productosRoutes);
app.use("/stock", stockRoutes);
app.use("/unidades", unidadesRoutes);
app.use("/ventas", ventasRoutes);
app.use("/configuracion", configuracionRoutes);
app.use("/autorizaciones", autorizacionesRoutes);



const port = process.env.PORT || 3001;
app.listen(port, () => console.log(`API corriendo en http://localhost:${port}`));