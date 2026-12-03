/**
 * Remitos internos: mercadería que sale del Depósito Central hacia un punto gastronómico.
 *
 * Cada remito genera, por producto, dos movimientos inmutables con clave de idempotencia:
 *   - salida en el Depósito Central (resta Product.stock)
 *   - ingreso en el punto (suma al stock del punto)
 * Anular un remito NO borra esos movimientos: registra los inversos.
 *
 * Maxirest: no hay una interfaz oficial para escribir stock. Cada remito queda "pendiente
 * en Maxirest" hasta que alguien lo carga allá (a mano o con el Excel) y lo marca como cargado.
 */
import { db } from '../database/db';
import type { Category, Outlet, Product, Transfer, TransferItem } from '../models';
import { fmtNumber, normalize } from '../utils/format';
import { nowIso, uuid } from '../utils/id';
import { round3 } from '../utils/format';
import { applyMovement, negativeStockAllowed } from './stockService';
import { getCurrentActor } from './userService';
import { getSettings, updateSettings } from './settingsService';

export const transferCode = (n: number) => `R-${String(n).padStart(4, '0')}`;

export const MAXIREST_LABEL: Record<Transfer['maxirest'], string> = {
  pendiente: 'Pendiente en Maxirest',
  cargado: 'Cargado en Maxirest',
  no_aplica: 'No va a Maxirest',
};

// ───────────── Puntos ─────────────

/**
 * Familias que maneja un punto. Si nunca se eligieron, son las bebidas (con y sin alcohol), las
 * cervezas, los vinos y los espumantes (lo que se vende en todos los puntos), así se pueden contar
 * desde el primer día.
 */
export function outletCategoryIds(outlet: Pick<Outlet, 'categoryIds'> | undefined, categories: Pick<Category, 'id' | 'name'>[]): string[] {
  if (outlet?.categoryIds) return outlet.categoryIds;
  return categories.filter((c) => /^(bebida|cerveza|vino|espumante)/.test(normalize(c.name))).map((c) => c.id);
}

/** Mínimo de un producto en un punto (sin valor o 0 = no avisa). */
export async function setOutletMin(outletId: string, productId: string, min: number | undefined): Promise<void> {
  await db.transaction('rw', db.outlets, async () => {
    const o = await db.outlets.get(outletId);
    if (!o) throw new Error('El punto no existe.');
    const next = { ...(o.minStock ?? {}) };
    if (min === undefined || !(min > 0)) delete next[productId];
    else next[productId] = round3(min);
    await db.outlets.update(outletId, { minStock: next, updatedAt: nowIso() });
  });
}

export type OutletAlertLevel = 'out' | 'low';
export interface OutletAlert { product: Product; qty: number; min: number; level: OutletAlertLevel; missing: number }

/** Lo que falta en un punto: productos con mínimo cargado que están en el mínimo o por debajo. */
export function outletAlerts(outlet: Pick<Outlet, 'minStock'> | undefined, stock: Map<string, number> | undefined, products: Product[]): OutletAlert[] {
  const mins = outlet?.minStock ?? {};
  const byId = new Map(products.map((p) => [p.id, p]));
  const out: OutletAlert[] = [];
  for (const [id, min] of Object.entries(mins)) {
    const p = byId.get(id);
    if (!p || !p.active || !(min > 0)) continue;
    const qty = stock?.get(id) ?? 0;
    if (qty > min) continue;
    out.push({ product: p, qty, min, level: qty <= 0 ? 'out' : 'low', missing: round3(min - Math.max(0, qty)) });
  }
  return out.sort((a, b) => (a.level === b.level ? a.product.name.localeCompare(b.product.name, 'es') : a.level === 'out' ? -1 : 1));
}

/** Cambia las familias que maneja el punto. */
export async function setOutletCategories(id: string, categoryIds: string[]): Promise<void> {
  const o = await db.outlets.get(id);
  if (!o) throw new Error('El punto no existe.');
  await db.outlets.update(id, { categoryIds: [...new Set(categoryIds)], updatedAt: nowIso() });
}

export async function saveOutlet(d: { id?: string; name: string; maxirestName?: string; active: boolean; code?: string; ptoVta?: number; ticketHeader?: string }): Promise<Outlet> {
  const name = d.name.trim();
  if (!name) throw new Error('Ingresá el nombre del local.');
  const all = await db.outlets.toArray();
  if (all.some((o) => o.id !== d.id && o.name.toLocaleLowerCase('es') === name.toLocaleLowerCase('es'))) throw new Error('Ya existe un local con ese nombre.');
  const code = d.code?.trim() || undefined;
  if (code && all.some((o) => o.id !== d.id && o.code === code)) throw new Error(`Ya hay un local con el número ${code}.`);
  const ptoVta = d.ptoVta && d.ptoVta > 0 ? Math.trunc(d.ptoVta) : undefined;
  if (ptoVta !== undefined && ptoVta > 99998) throw new Error('El punto de venta va de 1 a 99998.');
  // Dos locales con el mismo punto de venta se pisarían la numeración de las facturas.
  const twin = ptoVta ? all.find((o) => o.id !== d.id && o.ptoVta === ptoVta) : undefined;
  if (twin) throw new Error(`El punto de venta ${ptoVta} ya es de ${twin.name}: cada local factura con el suyo.`);
  const prev = d.id ? await db.outlets.get(d.id) : undefined;
  const t = nowIso();
  const o: Outlet = {
    id: prev?.id ?? uuid(), createdAt: prev?.createdAt ?? t, updatedAt: t, name, maxirestName: d.maxirestName?.trim() || undefined, active: d.active,
    ...(prev?.categoryIds ? { categoryIds: prev.categoryIds } : {}), ...(prev?.minStock ? { minStock: prev.minStock } : {}), ...(prev?.floorPlan ? { floorPlan: prev.floorPlan } : {}),
    ...(code ? { code } : {}), ...(ptoVta ? { ptoVta } : {}), ...(d.ticketHeader?.trim() ? { ticketHeader: d.ticketHeader.trim() } : {}),
  };
  await db.outlets.put(o);
  // El primer local se queda con lo del Salón que había antes (mesas, carta, ventas…).
  if (!(await getSettings()).defaultOutletId) await updateSettings({ defaultOutletId: o.id });
  return o;
}

/** Sólo se puede borrar un punto sin remitos ni movimientos; si no, se desactiva. */
export async function deleteOutlet(id: string): Promise<void> {
  const used = (await db.transfers.where('outletId').equals(id).count()) > 0 || (await db.movements.filter((m) => m.outletId === id).count()) > 0;
  if (used) throw new Error('El punto tiene remitos o movimientos: desactivalo en lugar de eliminarlo.');
  await db.outlets.delete(id);
}

// ───────────── Remitos ─────────────

export interface TransferDraft {
  /** Id fijo del borrador: si el mismo remito se confirma dos veces, se guarda una sola. */
  id?: string;
  date: string;
  outletId: string;
  items: TransferItem[];
  notes?: string;
}

export interface TransferResult {
  transfer: Transfer;
  /** Productos que quedaron con stock negativo en el depósito (para avisar). */
  negative: string[];
  /** Familias que el punto no contaba y se le sumaron con este remito (nombres). */
  addedFamilies: string[];
}

/**
 * Familias de los productos del remito que el punto todavía no cuenta. Si no se suman, lo que
 * llega queda fuera de sus conteos y desaparece de su stock en cuanto llega a 0.
 */
export function missingFamilies(
  outlet: Pick<Outlet, 'categoryIds'> | undefined,
  categories: Pick<Category, 'id' | 'name'>[],
  products: Pick<Product, 'id' | 'categoryId'>[],
  productIds: string[],
): Pick<Category, 'id' | 'name'>[] {
  const have = new Set(outletCategoryIds(outlet, categories));
  const byId = new Map(products.map((p) => [p.id, p]));
  const ids = new Set(productIds.map((id) => byId.get(id)?.categoryId).filter((c): c is string => !!c && !have.has(c)));
  return categories.filter((c) => ids.has(c.id));
}

/** Junta líneas repetidas del mismo producto y descarta cantidades vacías. */
export function normalizeItems(items: TransferItem[]): TransferItem[] {
  const m = new Map<string, number>();
  for (const i of items) {
    if (!i.productId || !(i.quantity > 0)) continue;
    m.set(i.productId, round3((m.get(i.productId) ?? 0) + i.quantity));
  }
  return [...m].map(([productId, quantity]) => ({ productId, quantity }));
}

/** `allowShort`: no controlar el stock del depósito (p. ej. al pasar a remito salidas que ya se descontaron). */
export async function createTransfer(d: TransferDraft, opts: { allowShort?: boolean } = {}): Promise<TransferResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) throw new Error('Ingresá la fecha del remito.');
  const outlet = await db.outlets.get(d.outletId);
  if (!outlet) throw new Error('Elegí a qué punto va la mercadería.');
  if (!outlet.active) throw new Error('Ese punto está desactivado.');
  const items = normalizeItems(d.items);
  if (!items.length) throw new Error('Agregá al menos un producto con cantidad.');
  const mxOn = (await getSettings()).maxirest === true;

  return db.transaction('rw', [db.transfers, db.products, db.movements, db.outlets, db.categories], async () => {
    // Confirmado dos veces (doble toque, o la página se recargó a mitad): se devuelve el que ya está.
    const existing = d.id ? await db.transfers.get(d.id) : undefined;
    if (existing) return { transfer: existing, addedFamilies: [], negative: [] };
    const short: string[] = [];
    for (const i of items) {
      const p = await db.products.get(i.productId);
      if (!p) throw new Error('Uno de los productos ya no existe.');
      if (i.quantity > p.stock) short.push(`${p.name} (hay ${fmtNumber(Math.max(0, p.stock))})`);
    }
    // Sin stock negativo: no sale del depósito más de lo que hay.
    if (short.length && !negativeStockAllowed() && !opts.allowShort) throw new Error(`No alcanza el stock del Depósito Central: ${short.join(', ')}.`);
    const last = await db.transfers.orderBy('number').last();
    const t = nowIso();
    const transfer: Transfer = {
      id: d.id ?? uuid(),
      createdAt: t,
      updatedAt: t,
      number: (last?.number ?? 0) + 1,
      date: d.date,
      outletId: outlet.id,
      items,
      notes: d.notes?.trim() || undefined,
      status: 'enviado',
      createdBy: getCurrentActor(),
      maxirest: mxOn ? 'pendiente' : 'no_aplica',
    };
    await db.transfers.add(transfer);
    const reason = `Remito ${transferCode(transfer.number)} → ${outlet.name}`;
    const negative: string[] = [];
    for (const i of items) {
      const { movement } = await applyMovement({
        productId: i.productId, type: 'salida', delta: -i.quantity, reason, origin: 'remito', refId: transfer.id,
        idempotencyKey: `transfer:${transfer.id}:${i.productId}:out`,
      });
      if (movement.quantityAfter < 0) negative.push(i.productId);
      await applyMovement({
        productId: i.productId, type: 'ingreso', delta: i.quantity, reason: `Remito ${transferCode(transfer.number)} desde Depósito Central`, origin: 'remito', refId: transfer.id,
        idempotencyKey: `transfer:${transfer.id}:${i.productId}:in`, outletId: outlet.id,
      });
    }
    // Lo que llega por remito se tiene que poder ver y contar en el punto: se suman sus familias.
    const categories = await db.categories.toArray();
    const add = missingFamilies(outlet, categories, await db.products.bulkGet(items.map((i) => i.productId)).then((l) => l.filter((p): p is Product => !!p)), items.map((i) => i.productId));
    if (add.length) await db.outlets.update(outlet.id, { categoryIds: [...outletCategoryIds(outlet, categories), ...add.map((c) => c.id)], updatedAt: nowIso() });
    return { transfer, negative, addedFamilies: add.map((c) => c.name) };
  });
}

/** Anula un remito: devuelve la mercadería al depósito con movimientos inversos. */
export async function voidTransfer(id: string): Promise<Transfer> {
  return db.transaction('rw', [db.transfers, db.products, db.movements, db.outlets], async () => {
    const tr = await db.transfers.get(id);
    if (!tr) throw new Error('El remito no existe.');
    if (tr.status === 'anulado') return tr;
    const outlet = await db.outlets.get(tr.outletId);
    const reason = `Anulación remito ${transferCode(tr.number)}`;
    for (const i of tr.items) {
      if (!(await db.products.get(i.productId))) continue;
      await applyMovement({ productId: i.productId, type: 'ingreso', delta: i.quantity, reason, origin: 'remito', refId: tr.id, idempotencyKey: `transfer:${tr.id}:${i.productId}:void-out` });
      await applyMovement({ productId: i.productId, type: 'salida', delta: -i.quantity, reason: `${reason}${outlet ? ` (${outlet.name})` : ''}`, origin: 'remito', refId: tr.id, idempotencyKey: `transfer:${tr.id}:${i.productId}:void-in`, outletId: tr.outletId });
    }
    const t = nowIso();
    // Si ya estaba cargado en Maxirest, la anulación también hay que cargarla allá.
    const patch: Partial<Transfer> = { status: 'anulado', voidedAt: t, voidedBy: getCurrentActor(), updatedAt: t, maxirest: tr.maxirest === 'cargado' ? 'pendiente' : 'no_aplica' };
    if (tr.maxirest === 'cargado') Object.assign(patch, { maxirestAt: undefined, maxirestBy: undefined });
    await db.transfers.update(id, patch);
    return { ...tr, ...patch };
  });
}

/** Marca remitos como cargados (o pendientes otra vez) en Maxirest. */
export async function setMaxirestLoaded(ids: string[], loaded: boolean): Promise<number> {
  const t = nowIso();
  const actor = getCurrentActor();
  let n = 0;
  await db.transaction('rw', db.transfers, async () => {
    for (const id of ids) {
      const tr = await db.transfers.get(id);
      if (!tr || tr.maxirest === 'no_aplica') continue;
      await db.transfers.update(id, loaded ? { maxirest: 'cargado', maxirestAt: t, maxirestBy: actor, updatedAt: t } : { maxirest: 'pendiente', maxirestAt: undefined, maxirestBy: undefined, updatedAt: t });
      n++;
    }
  });
  return n;
}

// ───────────── Excel para Maxirest ─────────────

export const MAXIREST_EXPORT_COLUMNS = ['Fecha', 'Remito', 'Tipo', 'Depósito origen', 'Depósito destino', 'Código Maxirest', 'Insumo', 'Cantidad', 'Unidad'];

/**
 * Filas para el Excel de carga en Maxirest (una por producto). Un remito anulado que ya
 * estaba cargado sale con tipo "Anulación" y la mercadería vuelve al depósito.
 * Formato GENÉRICO: se ajusta al formato exacto de importación de Maxirest cuando haya un ejemplo real.
 */
export async function maxirestRows(transfers: Transfer[], centralName = 'Depósito Central'): Promise<(string | number)[][]> {
  const [products, units, outlets] = await Promise.all([db.products.toArray(), db.units.toArray(), db.outlets.toArray()]);
  const p = new Map(products.map((x) => [x.id, x]));
  const u = new Map(units.map((x) => [x.id, x.abbreviation || x.name]));
  const o = new Map(outlets.map((x) => [x.id, x.maxirestName || x.name]));
  const rows: (string | number)[][] = [];
  for (const tr of [...transfers].sort((a, b) => a.number - b.number)) {
    const voided = tr.status === 'anulado';
    const dest = o.get(tr.outletId) ?? '';
    for (const i of tr.items) {
      const prod = p.get(i.productId);
      const code = prod?.externalSystems?.maxirest?.code ?? prod?.externalSystems?.maxirest?.id ?? prod?.sku ?? '';
      rows.push([
        `${tr.date.slice(8, 10)}/${tr.date.slice(5, 7)}/${tr.date.slice(0, 4)}`,
        transferCode(tr.number),
        voided ? 'Anulación' : 'Transferencia',
        voided ? dest : centralName,
        voided ? centralName : dest,
        code,
        prod?.name ?? '(producto eliminado)',
        i.quantity,
        u.get(prod?.unitId ?? '') ?? '',
      ]);
    }
  }
  return rows;
}
