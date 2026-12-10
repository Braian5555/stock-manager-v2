/**
 * Stock Manager · Lectura de facturas con IA (Cloudflare Worker, plan gratis).
 *
 * Recibe de la app el pedido ya armado (fotos + catálogo + instrucciones), verifica que quien lo
 * manda tenga sesión iniciada en Stock Manager y sea miembro del espacio de trabajo, le agrega la
 * clave (guardada como secreto en Cloudflare, nunca en la app) y lo reenvía a la IA:
 *   - Gemini de Google (gratis, con límites): secreto GEMINI_API_KEY    → POST /gemini
 *   - Claude de Anthropic (pago):              secreto ANTHROPIC_API_KEY → POST /
 * Además es el gateway de Maxirest (/v1/maxirest/...): hoy informa que todo está "pendiente de
 * habilitación" porque Maxirest no publica una API. Cuando Maxirest entregue acceso, las llamadas
 * reales se agregan en maxirest() con sus credenciales como secretos (MAXIREST_*), nunca en la app.
 *
 * Instalación (una vez): Cloudflare → Workers & Pages → Create → Worker → pegar este archivo → Deploy.
 * Después: Settings → Variables and Secrets → Add → Secret, nombre GEMINI_API_KEY, valor = la clave
 * de Google AI Studio (aistudio.google.com → Get API key). Opcional: GEMINI_MODEL para fijar un modelo.
 *
 * Archivo único y sin dependencias a propósito, para poder pegarlo en el editor de Cloudflare.
 */

const PROJECT_ID = 'stock-manager-a7cf7';
const ALLOWED_ORIGINS = [
  'https://stock-manager-a7cf7.web.app',
  'https://stock-manager-a7cf7.firebaseapp.com',
  'http://localhost:4173',
  'http://localhost:5173',
];
/** Único modelo de Claude permitido (así nadie puede usar la clave para otra cosa más cara). */
const MODEL = 'claude-sonnet-5-5';
/**
 * Modelos de Gemini en orden de preferencia: si uno no existe, no está en el plan gratis, llegó a su
 * límite del día o está saturado, se prueba el siguiente (cada modelo tiene su propio cupo gratis).
 * Los 2.5 se sacaron: Google los dejó sólo para cuentas que ya los usaban (a las demás les da 404).
 */
const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
/** Con ?lite=1 se arranca por los livianos (contestan más rápido). */
const GEMINI_LITE = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash'];
/** Tamaño máximo del pedido: 6 fotos comprimidas + catálogo. */
const MAX_BODY = 9_000_000;
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let jwksCache = { keys: null, until: 0 };

function cors(origin) {
  const ok = ALLOWED_ORIGINS.includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Workspace, Idempotency-Key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function reply(status, body, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
}

const b64urlToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function googleKeys(fetchImpl) {
  if (jwksCache.keys && Date.now() < jwksCache.until) return jwksCache.keys;
  const r = await fetchImpl(JWKS_URL);
  if (!r.ok) throw new Error('No se pudieron obtener las claves de Google.');
  const maxAge = Number(/max-age=(\d+)/.exec(r.headers.get('Cache-Control') ?? '')?.[1] ?? 3600);
  const { keys } = await r.json();
  jwksCache = { keys, until: Date.now() + Math.min(maxAge, 6 * 3600) * 1000 };
  return keys;
}

/** Verifica el token de sesión de Firebase (firma RS256 de Google, proyecto, vencimiento). Devuelve el uid. */
async function verifyIdToken(token, fetchImpl = fetch, now = Date.now()) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) throw new Error('Sesión inválida.');
  const [h, p, s] = parts;
  const header = b64urlJson(h);
  const payload = b64urlJson(p);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Sesión inválida.');
  const jwk = (await googleKeys(fetchImpl)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Sesión inválida.');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!valid) throw new Error('Sesión inválida.');
  const t = Math.floor(now / 1000);
  if (payload.aud !== PROJECT_ID || payload.iss !== `https://securetoken.google.com/${PROJECT_ID}`) throw new Error('Sesión de otro proyecto.');
  if (!payload.sub || payload.exp <= t || payload.iat > t + 300) throw new Error('La sesión venció. Volvé a abrir la app.');
  return payload.sub;
}

/** Lee el espacio de trabajo con la sesión del usuario (las reglas de Firestore deciden) y verifica que sea miembro. */
async function isMember(wsId, token, uid, fetchImpl = fetch) {
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(wsId ?? '')) return false;
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/workspaces/${wsId}`;
  const r = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return false;
  const doc = await r.json();
  const members = doc?.fields?.memberUids?.arrayValue?.values ?? [];
  return members.some((v) => v.stringValue === uid);
}

/** Operaciones del contrato PWA ⇄ gateway (docs/maxirest.md). */
const MAXIREST_OPERATIONS = ['getProducts', 'getCategories', 'getUnits', 'getLocations', 'getStock', 'getMovements', 'getInventory', 'createStockAdjustment', 'updateInventory', 'createOrder'];

/**
 * Maxirest Connect (sólo LECTURA). Secretos en Cloudflare:
 *   MAXIREST_EMAIL, MAXIREST_PASS  → usuario del portal de partners (nunca en la app)
 *   MAXIREST_COD_CLI               → número(s) de cliente, separados por coma (ej. "49286")
 *   MAXIREST_API_URL (opcional)    → por defecto https://api-mconn.maxisistemas.com.ar
 * Rutas (GET, salvo compras): /v1/maxirest/connect/articulos | insumos | proveedores | dates/invoice | dates/compras
 *   | ventas?from=AAAA-MM-DD&to=AAAA-MM-DD   y   POST /v1/maxirest/connect/compras {from,to,provdr,num}
 *   ?cli=NÚMERO elige el cliente (si hay varios). Nunca se escribe en Maxirest.
 */
const MAXIREST_DEFAULT_URL = 'https://api-mconn.maxisistemas.com.ar';
const CONNECT_GET = {
  '/articulos': 'estadisticasmaster/articulos',
  '/insumos': 'estadisticasmaster/insumos',
  '/proveedores': 'estadisticasmaster/proveedores',
  '/dates/invoice': 'estadisticas/dates/invoice',
  '/dates/compras': 'estadisticas/dates/compras',
};
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
let mconnTokens = {};

const maxirestConfigured = (env) => !!(env.MAXIREST_EMAIL && env.MAXIREST_PASS && env.MAXIREST_COD_CLI);
const maxirestClients = (env) => String(env.MAXIREST_COD_CLI ?? '').split(',').map((c) => c.trim()).filter(Boolean);

/** Llave de Maxirest Connect para un cliente (dura 1 hora; se renueva 5 minutos antes). */
async function mconnToken(env, cli, fetchImpl, now = Date.now()) {
  const cached = mconnTokens[cli];
  if (cached && now < cached.until) return cached.token;
  const base = env.MAXIREST_API_URL || MAXIREST_DEFAULT_URL;
  const r = await fetchImpl(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.MAXIREST_EMAIL, pass: env.MAXIREST_PASS, cod_cli: cli }),
  });
  let j = {};
  try { j = await r.json(); } catch { /* respuesta no JSON */ }
  const token = j?.content?.tokenAccess;
  if (!r.ok || j?.resultCode !== 'SUCCESS' || !token) {
    throw new Error(`Maxirest no aceptó el login (${j?.resultDescription || r.status}). Revisá MAXIREST_EMAIL, MAXIREST_PASS y MAXIREST_COD_CLI.`);
  }
  const alive = Number(j.content.aliveTime) || 3600;
  mconnTokens[cli] = { token, until: now + Math.max(60, alive - 300) * 1000 };
  return token;
}

async function maxirestConnect(request, env, sub, url, h, fetchImpl) {
  if (!maxirestConfigured(env)) return reply(503, { message: 'Faltan los secretos MAXIREST_EMAIL, MAXIREST_PASS y MAXIREST_COD_CLI en Cloudflare.' }, h);
  const clients = maxirestClients(env);
  const cli = url.searchParams.get('cli') || clients[0];
  if (!clients.includes(cli)) return reply(400, { message: `Cliente ${cli} no configurado.` }, h);
  const base = env.MAXIREST_API_URL || MAXIREST_DEFAULT_URL;
  let target;
  let init = { method: 'GET' };
  if (request.method === 'GET' && CONNECT_GET[sub]) {
    target = `${base}/${CONNECT_GET[sub]}`;
  } else if (request.method === 'GET' && sub === '/ventas') {
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? from;
    if (!ISO_DAY.test(from) || !ISO_DAY.test(to)) return reply(400, { message: 'Fechas inválidas (AAAA-MM-DD).' }, h);
    target = `${base}/estadisticas/fullinvoicebydate?from=${from}&to=${to}`;
  } else if (request.method === 'POST' && sub === '/compras') {
    let b = {};
    try { b = await request.json(); } catch { /* cuerpo vacío */ }
    if (!ISO_DAY.test(b.from ?? '') || !ISO_DAY.test(b.to ?? b.from ?? '')) return reply(400, { message: 'Fechas inválidas (AAAA-MM-DD).' }, h);
    target = `${base}/estadisticas/compras`;
    init = { method: 'POST', body: JSON.stringify({ from: b.from, to: b.to ?? b.from, provdr: String(b.provdr ?? ''), num: String(b.num ?? '') }) };
  } else {
    return reply(404, { message: 'Consulta de Maxirest no permitida.' }, h);
  }
  let token;
  try {
    token = await mconnToken(env, cli, fetchImpl);
  } catch (e) {
    return reply(502, { message: e.message }, h);
  }
  const call = (t) => fetchImpl(target, { ...init, headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' } });
  let r = await call(token);
  if (r.status === 401 || r.status === 403) {
    delete mconnTokens[cli];
    try { r = await call(await mconnToken(env, cli, fetchImpl)); } catch (e) { return reply(502, { message: e.message }, h); }
  }
  // Se devuelve tal cual (sin interpretarlo: el plan gratis tiene poco tiempo de CPU).
  return new Response(r.body, { status: r.status, headers: { ...h, 'Content-Type': 'application/json; charset=utf-8' } });
}

/** Gateway de Maxirest. Las operaciones del contrato siguen pendientes; /connect/... es lectura real. */
async function maxirest(request, env, route, h, fetchImpl) {
  const configured = maxirestConfigured(env);
  if (route === '/health') return reply(200, { ok: true, maxirest: configured ? 'configurado' : 'not_enabled', ...(configured ? { clientes: maxirestClients(env) } : {}) }, h);
  if (route === '/capabilities') return reply(200, { capabilities: Object.fromEntries(MAXIREST_OPERATIONS.map((op) => [op, 'pending_enablement'])), connect: configured ? 'read_only' : 'not_configured' }, h);
  // El resto toca datos del negocio: sesión de Stock Manager y miembro del espacio.
  const token = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  let uid;
  try {
    uid = await verifyIdToken(token, fetchImpl);
  } catch (e) {
    return reply(401, { message: e.message }, h);
  }
  if (!(await isMember(request.headers.get('X-Workspace'), token, uid, fetchImpl))) return reply(403, { message: 'No sos miembro de este espacio de trabajo.' }, h);
  if (route.startsWith('/connect/')) return maxirestConnect(request, env, route.slice('/connect'.length), new URL(request.url), h, fetchImpl);
  if (request.method === 'POST' && !request.headers.get('Idempotency-Key')) return reply(400, { message: 'Falta Idempotency-Key' }, h);
  return reply(501, { message: 'Maxirest todavía no habilitó esta operación.' }, h);
}

async function handle(request, env, fetchImpl = fetch) {
  const origin = request.headers.get('Origin') ?? '';
  const h = cors(origin);
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const gemini = path === '/gemini';
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  if (path.startsWith('/v1/maxirest')) {
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return reply(403, { message: 'Origen no permitido.' }, h);
    return maxirest(request, env, path.slice('/v1/maxirest'.length), h, fetchImpl);
  }
  // Prueba de conexión desde la app (Configuración → Lectura con IA): qué IA tiene clave cargada.
  if (request.method === 'GET') {
    const provider = env.GEMINI_API_KEY ? 'gemini' : env.ANTHROPIC_API_KEY ? 'anthropic' : null;
    const model = provider === 'anthropic' ? MODEL : provider ? (env.GEMINI_MODEL || GEMINI_MODELS[0]) : undefined;
    return reply(200, { ok: true, service: 'stock-manager-invoice-reader', configured: !!provider, provider, model }, h);
  }
  if (request.method !== 'POST') return reply(405, { error: 'Método no permitido.' }, h);
  if (!ALLOWED_ORIGINS.includes(origin)) return reply(403, { error: 'Origen no permitido.' }, h);
  if (gemini ? !env.GEMINI_API_KEY : !env.ANTHROPIC_API_KEY) {
    return reply(503, { error: gemini ? 'Falta cargar la clave de Google (secreto GEMINI_API_KEY) en Cloudflare.' : 'Falta cargar la clave de Anthropic (secreto ANTHROPIC_API_KEY) en Cloudflare.' }, h);
  }
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY) return reply(413, { error: 'Las fotos son demasiado grandes.' }, h);

  const token = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  let uid;
  try {
    uid = await verifyIdToken(token, fetchImpl);
  } catch (e) {
    return reply(401, { error: e.message }, h);
  }
  if (!(await isMember(request.headers.get('X-Workspace'), token, uid, fetchImpl))) {
    return reply(403, { error: 'No sos miembro de este espacio de trabajo.' }, h);
  }

  // El pedido se reenvía tal cual (sin interpretarlo: el plan gratis tiene poco tiempo de CPU).
  const body = await request.text();
  if (body.length > MAX_BODY) return reply(413, { error: 'Las fotos son demasiado grandes.' }, h);
  const json = { ...h, 'Content-Type': 'application/json; charset=utf-8' };

  if (gemini) {
    if (!body.startsWith('{"systemInstruction":')) return reply(400, { error: 'Pedido no permitido.' }, h);
    // ?lite=1: la app reintenta porque el modelo principal no contestó a tiempo → se arranca por el liviano.
    const lite = new URL(request.url).searchParams.get('lite') === '1';
    // GEMINI_MODEL (opcional) va primero, pero si falla se sigue con los de siempre.
    const base = lite ? GEMINI_LITE : GEMINI_MODELS;
    const models = env.GEMINI_MODEL ? [env.GEMINI_MODEL, ...base.filter((m) => m !== env.GEMINI_MODEL)] : base;
    let last;
    let telling; // el error que mejor explica qué pasó (un límite o saturación dice más que "no existe")
    for (const model of models) {
      last = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body,
      });
      // Modelo inexistente, sin permiso, fuera del plan gratis, sin cupo o saturado: se prueba el siguiente.
      if (![403, 404, 429, 500, 503].includes(last.status)) break;
      if (!telling && last.status !== 404) telling = last;
    }
    const out = [403, 404, 429, 500, 503].includes(last.status) && telling ? telling : last;
    return new Response(out.body, { status: out.status, headers: json });
  }

  if (!body.startsWith(`{"model":"${MODEL}"`)) return reply(400, { error: 'Pedido no permitido.' }, h);
  const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body,
  });
  return new Response(r.body, { status: r.status, headers: json });
}

// Sólo `default`: Cloudflare trata otros exports como puntos de entrada. `_test` lo usan las pruebas.
export default { fetch: (request, env) => handle(request, env), _test: { handle, verifyIdToken, isMember, MODEL, GEMINI_MODELS, resetMaxirest: () => { mconnTokens = {}; } } };
