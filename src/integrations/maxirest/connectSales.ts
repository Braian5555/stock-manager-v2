/**
 * MAXIREST CONNECT — VENTAS → STOCK DE CADA PUNTO (sólo lectura de Maxirest).
 *
 * Orillas no habla directo con Maxirest: le pide al servidor propio (Cloudflare, `maxirestConnectUrl`)
 * que tiene las credenciales como secretos. Cada local es un cliente de Maxirest (`outlet.maxirestClient`)
 * con su propia carta (`cod_art`), así que los vínculos artículo → producto se guardan en el punto.
 *
 * Al aplicar, cada artículo vendido en el día resta del stock del punto con una clave fija
 * (cliente + día + artículo): aplicar dos veces el mismo día, o desde dos dispositivos, no resta dos veces.
 */
import { cloudSession } from '../../cloud/cloudService';
import { db } from '../../database/db';
import type { MaxirestArticleLink, Outlet, Product } from '../../models';
import { getSettings } from '../../services/settingsService';
import { applyMovement, outletStockOf } from '../../services/stockService';
import { normalize } from '../../utils/format';
import { nowIso } from '../../utils/id';

export interface SaleLine {
  code: string;
  name: string;
  /** Unidades vendidas del artículo (ya descontadas las notas de crédito). */
  qty: number;
}

export interface SalesDay {
  tickets: number;
  lines: SaleLine[];
  /** Comprobantes que se tomaron como devolución (notas de crédito). */
  credits: number;
}

export interface PreviewLine extends SaleLine {
  link?: MaxirestArticleLink;
  product?: Product;
  /** Unidades del producto a restar (qty × factor). */
  units: number;
  stock?: number;
  suggestion?: Product;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Busca un arreglo por nombre dentro de la respuesta (Maxirest anida content.content). */
function findArray(node: unknown, key: string, depth = 0): unknown[] | undefined {
  if (!node || typeof node !== 'object' || depth > 5) return undefined;
  const o = node as Record<string, unknown>;
  if (Array.isArray(o[key])) return o[key] as unknown[];
  for (const v of Object.values(o)) {
    const found = findArray(v, key, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** "Sin contenido", "EMPTY", error remoto… → mensaje para mostrar (undefined si vino bien). */
export function connectProblem(json: unknown): string | undefined {
  const o = (json ?? {}) as Record<string, unknown>;
  const c = (o.content ?? {}) as Record<string, unknown>;
  const codes = [o.resultCode, c.resultCode, c.result].map(String);
  if (codes.includes('UNAUTHORIZED_ACCESS')) return 'Maxirest no habilitó este local para el partner (falta vincularlo).';
  if (codes.includes('REMOTE_SOURCE_EXCEPTION')) return `Maxirest respondió un error: ${String(c.resultDescription ?? o.resultDescription ?? 'desconocido')}.`;
  return undefined;
}

const isCredit = (cab: Record<string, unknown>) => /cr[eé]dito|^nc\b|devoluc/i.test(String(cab.nombre_cpb ?? '')) || ['C', 'NC', 'CR'].includes(String(cab.cod_cpb ?? '').toUpperCase());

/** Suma las ventas del día por artículo (las notas de crédito restan). */
export function parseSales(json: unknown): SalesDay {
  const facturas = findArray(json, 'facturas') ?? [];
  const byCode = new Map<string, SaleLine>();
  let credits = 0;
  for (const f of facturas) {
    const fac = ((f as Record<string, unknown>).factura ?? f) as Record<string, unknown>;
    const cab = (fac.cabecera ?? {}) as Record<string, unknown>;
    const sign = isCredit(cab) ? -1 : 1;
    if (sign < 0) credits++;
    for (const it of (fac.items ?? []) as Record<string, unknown>[]) {
      const code = String(it.cod_art ?? '').trim();
      const qty = Number(it.cantidad);
      if (!code || !Number.isFinite(qty)) continue;
      const line = byCode.get(code) ?? { code, name: String(it.nombre_art ?? code).trim(), qty: 0 };
      line.qty = Math.round((line.qty + sign * qty) * 1000) / 1000;
      byCode.set(code, line);
    }
  }
  const lines = [...byCode.values()].filter((l) => l.qty !== 0).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return { tickets: facturas.length, lines, credits };
}

/** Días con ventas que Maxirest ya tiene (más nuevo primero). */
export function parseDates(json: unknown): string[] {
  const o = (json ?? {}) as Record<string, unknown>;
  const c = (o.content ?? {}) as Record<string, unknown>;
  const arr = Array.isArray(c.content) ? c.content : Array.isArray(c) ? c : findArray(json, 'fechas') ?? [];
  return (arr as unknown[]).map(String).filter((d) => DAY.test(d)).sort().reverse();
}

async function serverUrl(): Promise<string> {
  const url = (await getSettings()).maxirestConnectUrl?.trim().replace(/\/+$/, '');
  if (!url) throw new Error('Falta la dirección del servidor de Maxirest (Integraciones → Ventas de Maxirest).');
  return url;
}

async function connect(path: string, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const base = await serverUrl();
  const { token, wsId } = await cloudSession();
  const r = await fetchImpl(`${base}/v1/maxirest/connect${path}`, { headers: { Authorization: `Bearer ${token}`, 'X-Workspace': wsId }, credentials: 'omit' });
  let json: unknown = null;
  try {
    json = await r.json();
  } catch {
    /* sin cuerpo */
  }
  const problem = connectProblem(json);
  if (problem) throw new Error(problem);
  if (!r.ok) throw new Error(String((json as { message?: string } | null)?.message ?? `El servidor respondió ${r.status}.`));
  return json;
}

/** Estado del servidor (sin sesión): si tiene las credenciales cargadas y qué clientes. */
export async function connectHealth(fetchImpl: typeof fetch = fetch): Promise<{ configured: boolean; clients: string[] }> {
  const r = await fetchImpl(`${await serverUrl()}/v1/maxirest/health`, { credentials: 'omit' });
  if (!r.ok) throw new Error(`El servidor respondió ${r.status}.`);
  const j = (await r.json()) as { maxirest?: string; clientes?: string[] };
  return { configured: j.maxirest === 'configurado', clients: j.clientes ?? [] };
}

export async function fetchSalesDates(cli: string, fetchImpl?: typeof fetch): Promise<string[]> {
  return parseDates(await connect(`/dates/invoice?cli=${encodeURIComponent(cli)}`, fetchImpl));
}

export async function fetchSales(cli: string, day: string, fetchImpl?: typeof fetch): Promise<SalesDay> {
  if (!DAY.test(day)) throw new Error('Fecha inválida.');
  return parseSales(await connect(`/ventas?from=${day}&to=${day}&cli=${encodeURIComponent(cli)}`, fetchImpl));
}

/** Arma la vista previa: vínculo, producto, unidades a restar y stock actual del punto. */
export async function previewSales(outlet: Outlet, day: SalesDay): Promise<PreviewLine[]> {
  const products = (await db.products.toArray()).filter((p) => p.active !== false);
  const byId = new Map(products.map((p) => [p.id, p]));
  const byName = new Map(products.map((p) => [normalize(p.name), p]));
  const out: PreviewLine[] = [];
  for (const l of day.lines) {
    const link = outlet.maxirestLinks?.[l.code];
    const product = link ? byId.get(link.productId) : undefined;
    const units = Math.round(l.qty * (link?.factor || 1) * 1000) / 1000;
    out.push({
      ...l,
      link,
      product,
      units,
      stock: product ? await outletStockOf(outlet.id, product.id) : undefined,
      suggestion: product ? undefined : byName.get(normalize(l.name)),
    });
  }
  return out;
}

export async function linkArticle(outletId: string, code: string, link: MaxirestArticleLink | null): Promise<void> {
  const o = await db.outlets.get(outletId);
  if (!o) throw new Error('El punto no existe.');
  const next = { ...(o.maxirestLinks ?? {}) };
  if (link) next[code] = link;
  else delete next[code];
  await db.outlets.update(outletId, { maxirestLinks: next, updatedAt: nowIso() });
}

export const salesKey = (cli: string, day: string, code: string) => `mx-venta:${cli}:${day}:${code}`;

export interface ApplyResult {
  applied: number;
  repeated: number;
  unlinked: number;
  short: number;
}

/** Resta del stock del punto lo vendido (sólo artículos vinculados). Idempotente por cliente+día+artículo. */
export async function applySales(outlet: Outlet, day: string, lines: PreviewLine[]): Promise<ApplyResult> {
  const cli = outlet.maxirestClient;
  if (!cli) throw new Error('Este punto no tiene número de cliente de Maxirest.');
  const res: ApplyResult = { applied: 0, repeated: 0, unlinked: 0, short: 0 };
  const [y, m, d] = day.split('-');
  for (const l of lines) {
    if (!l.product || !l.link) {
      res.unlinked++;
      continue;
    }
    const r = await applyMovement({
      productId: l.product.id,
      type: l.units >= 0 ? 'venta' : 'devolucion',
      delta: -l.units,
      reason: `Venta Maxirest ${outlet.name} ${d}/${m}/${y}: ${l.qty} × ${l.name}`,
      origin: 'importacion',
      sourceSystem: 'maxirest',
      idempotencyKey: salesKey(cli, day, l.code),
      outletId: outlet.id,
    });
    if (r.duplicate) res.repeated++;
    else {
      res.applied++;
      if (/no alcanzaba/.test(r.movement.reason ?? '')) res.short++;
    }
  }
  return res;
}
