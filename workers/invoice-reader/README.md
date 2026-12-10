# Lector de facturas con IA (Cloudflare Worker)

Servidor mínimo y gratuito entre la app y la IA. Guarda la clave como secreto, verifica la sesión
de Firebase de quien llama (firma de Google) y que sea miembro del espacio de trabajo (leyendo el
espacio en Firestore con la sesión del propio usuario), y reenvía el pedido sin interpretarlo.

- **Gemini (Google, plan gratis)**: secreto `GEMINI_API_KEY` (aistudio.google.com → Get API key).
  La app manda a `POST /gemini`. Prueba los modelos de `GEMINI_MODELS` en orden (si uno no existe o
  no está en el plan gratis, sigue con el próximo); `GEMINI_MODEL` fija uno.
- **Claude (Anthropic, pago)**: secreto `ANTHROPIC_API_KEY`. La app manda a `POST /`.
- `GET /` informa qué IA tiene clave cargada (la app lo usa para armar el pedido correcto).
- **Gateway de Maxirest** (`/v1/maxirest/health`, `/capabilities`, y las operaciones del contrato de `docs/maxirest.md`):
  hoy todo *pendiente de habilitación* (501). Las operaciones con datos piden la sesión de Firebase y ser miembro del espacio.
  Cuando Maxirest entregue acceso, se implementan en `maxirest()` con secretos `MAXIREST_*`.
- **Maxirest Connect (sólo lectura)** — `/v1/maxirest/connect/...`: `articulos`, `insumos`, `proveedores`,
  `dates/invoice`, `dates/compras`, `ventas?from&to` y `POST compras`. Secretos: `MAXIREST_EMAIL`, `MAXIREST_PASS`
  (usuario del portal de partners) y `MAXIREST_COD_CLI` (números de cliente separados por coma; cada local es un cliente).
  Opcional `MAXIREST_API_URL` (por defecto `https://api-mconn.maxisistemas.com.ar`). Nunca escribe en Maxirest.

Instalar: Cloudflare → Workers & Pages → Create → Worker → *Edit code* → pegar `worker.js` → Deploy.
En la app: Configuración → Lectura con IA → pegar la dirección `https://….workers.dev`.

Pruebas: `tests/unit/invoice-worker.test.ts`. Si cambia la dirección de la app, agregarla en
`ALLOWED_ORIGINS`.
