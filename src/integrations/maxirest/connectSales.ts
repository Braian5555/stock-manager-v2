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
import type { MaxirestArticleLink, MaxirestComponent, Outlet, Product } from '../../models';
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

export interface PreviewPart {
  product: Product;
  /** Lo que sale por cada artículo vendido. */
  per: number;
  /** Total a restar (vendidos × per). */
  units: number;
  stock: number;
}

export interface PreviewLine extends SaleLine {
  link?: MaxirestArticleLink;
  /** Productos que salen por esta venta (vacío = sin vincular). */
  parts: PreviewPart[];
  suggestion?: Product;
}

/** Componentes de un vínculo (los de un solo producto se leen como un componente). */
export function linkComponents(link: MaxirestArticleLink | undefined): MaxirestComponent[] {
  if (!link) return [];
  if (link.components?.length) return link.components;
  return link.productId ? [{ productId: link.productId, qty: link.factor || 1 }] : [];
}

/** "1", "0,5", "1/8" (una cada 8 ventas) → número; undefined si no se entiende. */
export function parsePer(text: string): number | undefined {
  const t = text.trim().replace(',', '.');
  const frac = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(t);
  const n = frac ? Number(frac[1]) / Number(frac[2]) : Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1e6) / 1e6 : undefined;
}

/** Cómo mostrar lo que sale por venta: 1 → "1", 0,125 → "1/8", 0,3 → "0,3". */
export function fmtPer(n: number): string {
  if (n > 0 && n < 1) {
    const inv = 1 / n;
    if (Math.abs(inv - Math.round(inv)) < 1e-6) return `1/${Math.round(inv)}`;
  }
  return String(Math.round(n * 1000) / 1000).replace('.', ',');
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

/** Arma la vista previa: qué productos salen por cada artículo, cuánto y el stock actual del punto. */
export async function previewSales(outlet: Outlet, day: SalesDay): Promise<PreviewLine[]> {
  const products = (await db.products.toArray()).filter((p) => p.active !== false);
  const byId = new Map(products.map((p) => [p.id, p]));
  const byName = new Map(products.map((p) => [normalize(p.name), p]));
  const out: PreviewLine[] = [];
  for (const l of day.lines) {
    const link = outlet.maxirestLinks?.[l.code];
    const parts: PreviewPart[] = [];
    for (const c of linkComponents(link)) {
      const product = byId.get(c.productId);
      if (!product) continue;
      parts.push({ product, per: c.qty, units: Math.round(l.qty * c.qty * 1000) / 1000, stock: await outletStockOf(outlet.id, product.id) });
    }
    out.push({ ...l, link, parts, suggestion: parts.length ? undefined : byName.get(normalize(l.name)) });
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

/** Guarda los productos que salen por un artículo (lista vacía = desvincular). */
export async function setArticleComponents(outletId: string, code: string, name: string, components: MaxirestComponent[]): Promise<void> {
  const clean = components.filter((c) => c.productId && c.qty > 0);
  if (!clean.length) return linkArticle(outletId, code, null);
  const uniq = [...new Map(clean.map((c) => [c.productId, c])).values()];
  await linkArticle(outletId, code, uniq.length === 1 ? { productId: uniq[0].productId, factor: uniq[0].qty, name } : { productId: uniq[0].productId, components: uniq, name });
}

export const salesKey = (cli: string, day: string, code: string, productId: string) => `mx-venta:${cli}:${day}:${code}:${productId}`;

export interface ApplyResult {
  applied: number;
  repeated: number;
  unlinked: number;
  short: number;
}

/** Resta del stock del punto lo vendido (sólo artículos vinculados). Idempotente por cliente+día+artículo+producto. */
export async function applySales(outlet: Outlet, day: string, lines: PreviewLine[]): Promise<ApplyResult> {
  const cli = outlet.maxirestClient;
  if (!cli) throw new Error('Este punto no tiene número de cliente de Maxirest.');
  const res: ApplyResult = { applied: 0, repeated: 0, unlinked: 0, short: 0 };
  const [y, m, d] = day.split('-');
  for (const l of lines) {
    if (!l.parts.length) {
      res.unlinked++;
      continue;
    }
    for (const part of l.parts) {
      if (!part.units) continue;
      const r = await applyMovement({
        productId: part.product.id,
        type: part.units >= 0 ? 'venta' : 'devolucion',
        delta: -part.units,
        reason: `Venta Maxirest ${outlet.name} ${d}/${m}/${y}: ${l.qty} × ${l.name}`,
        origin: 'importacion',
        sourceSystem: 'maxirest',
        idempotencyKey: salesKey(cli, day, l.code, part.product.id),
        outletId: outlet.id,
      });
      if (r.duplicate) res.repeated++;
      else {
        res.applied++;
        if (/no alcanzaba/.test(r.movement.reason ?? '')) res.short++;
      }
    }
  }
  return res;
}
