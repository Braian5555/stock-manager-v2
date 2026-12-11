/**
 * Respaldo en una carpeta: guarda TODO lo de la app en una carpeta de la computadora o en un
 * pen drive, ordenado para que se pueda leer sin la app y, además, volver a cargarlo.
 *
 *   Respaldo <negocio> <fecha>/
 *     LEEME.txt                    qué hay en cada lugar y cómo se vuelve a cargar
 *     respaldo-completo.json       todos los datos (es lo que se usa para restaurar)
 *     planillas/*.xlsx             una planilla por tema (stock, puntos, movimientos, remitos…)
 *     fotos-facturas/*.jpg         las fotos de las facturas de proveedores
 *     fotos-facturas/indice.json   qué foto es de qué factura (para restaurarlas)
 *
 * Elegir la carpeta usa el selector de carpetas del navegador (Chrome o Edge en computadora).
 * Donde no existe, se descarga lo mismo en un .zip.
 */
import { db } from '../database/db';
import type { Invoice, StockMovement } from '../models';
import { buildDatasets, type Dataset } from '../exports/datasets';
import { safeFilename, stamp } from '../exports/download';
import { toXlsx } from '../exports/writers';
import { fetchCloudImage } from '../cloud/cloudService';
import { fmtDate, fmtDateTime } from '../utils/format';
import { createBackup, restoreBackup, validateBackup, type BackupFile } from './backupService';
import { invoiceFileName, paymentText } from './invoiceService';
import { MOVEMENT_LABEL, stockByOutlet } from './stockService';
import { transferCode } from './transferService';
import { getSettings } from './settingsService';

export const BACKUP_JSON = 'respaldo-completo.json';
export const PHOTOS_DIR = 'fotos-facturas';
export const PHOTOS_INDEX = 'indice.json';

export interface BackupEntry {
  /** Ruta dentro de la carpeta del respaldo, con "/" (p. ej. "planillas/Stock.xlsx"). */
  path: string;
  data: Blob | Uint8Array | string;
}

export interface PhotoIndexEntry { file: string; pageId: string; invoiceId: string; type: string }

export interface FolderBackupResult {
  folder: string;
  files: number;
  photos: number;
  /** Fotos que no se pudieron traer (sin Internet o borradas de la nube). */
  missingPhotos: number;
}

export type Progress = (text: string) => void;

// ───────────── Navegador ─────────────

interface DirHandle {
  name: string;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(d: Blob | BufferSource | string): Promise<void>; close(): Promise<void> }>; getFile(): Promise<File> }>;
  values?(): AsyncIterable<{ kind: 'file' | 'directory'; name: string }>;
}
type PickerWindow = Window & { showDirectoryPicker?: (o?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<DirHandle> };

/** ¿Este navegador deja elegir una carpeta? (Chrome y Edge en computadora, sí.) */
export const supportsFolderPicker = () => typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';

/** true si la persona cerró el selector sin elegir (no es un error). */
export const pickerCancelled = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

async function pickFolder(mode: 'read' | 'readwrite'): Promise<DirHandle> {
  const w = window as PickerWindow;
  if (!w.showDirectoryPicker) throw new Error('Este navegador no deja elegir carpetas. Usá Chrome o Edge en la computadora.');
  return w.showDirectoryPicker({ mode, id: 'orillas-respaldo' });
}

// ───────────── Armar el respaldo ─────────────

const b64ToBytes = (b64: string) => {
  const bin = atob(b64.replace(/^data:[^,]*,/, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const extOf = (type: string) => (/png/i.test(type) ? 'png' : /webp/i.test(type) ? 'webp' : 'jpg');

/** Planillas que no están en la exportación común: stock de cada punto, remitos y facturas. */
export async function extraDatasets(): Promise<Dataset[]> {
  const [products, outlets, transfers, invoices, suppliers, movements] = await Promise.all([
    db.products.toArray(), db.outlets.toArray(), db.transfers.toArray(), db.invoices.toArray(), db.suppliers.toArray(), db.movements.toArray(),
  ]);
  const prod = new Map(products.map((p) => [p.id, p.name]));
  const outletName = new Map(outlets.map((o) => [o.id, o.name]));
  const sup = new Map(suppliers.map((s) => [s.id, s.name]));
  const place = (id?: string) => (id ? (outletName.get(id) ?? 'Punto eliminado') : 'Depósito Central');
  const out: Dataset[] = [];

  const byOutlet = stockByOutlet(movements as StockMovement[]);
  const rows: (string | number)[][] = [];
  for (const [outletId, m] of byOutlet)
    for (const [productId, qty] of m) if (qty !== 0) rows.push([place(outletId), prod.get(productId) ?? '(eliminado)', qty]);
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es') || String(a[1]).localeCompare(String(b[1]), 'es'));
  out.push({ title: 'Stock de cada punto', columns: ['Punto', 'Producto', 'Stock'], rows });

  out.push({
    title: 'Remitos',
    columns: ['Remito', 'Fecha', 'Destino', 'Estado', 'Producto', 'Cantidad', 'Observaciones', 'Hecho por'],
    rows: [...transfers].sort((a, b) => b.number - a.number).flatMap((t) =>
      (t.items.length ? t.items : [undefined]).map((i) => [
        transferCode(t.number), fmtDate(t.date), place(t.outletId), t.status, i ? (prod.get(i.productId) ?? '(eliminado)') : '', i?.quantity ?? '', t.notes ?? '', t.createdBy?.name ?? '',
      ]),
    ),
  });

  out.push({
    title: 'Facturas',
    columns: ['Fecha', 'Proveedor', 'Número', 'Total', 'Destino', 'Pago', 'Fotos', 'Cargada al stock', 'Observaciones'],
    rows: [...invoices].sort((a, b) => b.date.localeCompare(a.date)).map((f) => [
      fmtDate(f.date), sup.get(f.supplierId ?? '') ?? '', f.number ?? '', f.total ?? '', place(f.outletId), paymentText(f.payment), f.pages.length,
      f.stockAppliedAt ? fmtDateTime(f.stockAppliedAt) : f.stockElsewhere ? 'Ya había entrado' : 'No', f.notes ?? '',
    ]),
  });

  out.push({
    title: 'Movimientos de los puntos',
    columns: ['Fecha y hora', 'Punto', 'Producto', 'Tipo', 'Anterior', 'Nuevo', 'Diferencia', 'Motivo', 'Usuario'],
    rows: movements.filter((m) => m.outletId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((m) => [
      fmtDateTime(m.createdAt), place(m.outletId), prod.get(m.productId) ?? '(eliminado)', MOVEMENT_LABEL[m.type], m.quantityBefore, m.quantityAfter, m.delta, m.reason ?? '', m.performedBy?.name ?? '',
    ]),
  });
  return out;
}

/** Foto de una página: primero la del dispositivo, si no la de la nube (sin guardarla acá). */
async function pagePhoto(pageId: string): Promise<{ type: string; data: string } | null> {
  const local = await db.invoiceImages.get(pageId);
  if (local) return local;
  try {
    return await fetchCloudImage(pageId);
  } catch {
    return null;
  }
}

/** Arma todos los archivos del respaldo (sin escribir nada todavía). */
export async function buildFolderBackup(opts: { includeUsers: boolean; progress?: Progress }): Promise<{ entries: BackupEntry[]; photos: number; missingPhotos: number; backup: BackupFile }> {
  const say = opts.progress ?? (() => undefined);
  const entries: BackupEntry[] = [];

  say('Juntando todos los datos…');
  const backup = await createBackup({ includeUsers: opts.includeUsers });
  entries.push({ path: BACKUP_JSON, data: JSON.stringify(backup, null, 2) });

  say('Armando las planillas…');
  const { datasets } = await buildDatasets('all');
  const all = [...datasets.filter((d) => d.title !== 'Configuración'), ...(await extraDatasets())];
  for (const ds of all) entries.push({ path: `planillas/${safeFilename(ds.title)}.xlsx`, data: await toXlsx(ds.title, [ds]) });

  const invoices: Invoice[] = await db.invoices.toArray();
  const suppliers = new Map((await db.suppliers.toArray()).map((s) => [s.id, s.name]));
  const pages = invoices.flatMap((inv) => inv.pages.map((p, i) => ({ inv, page: p, i })));
  const index: PhotoIndexEntry[] = [];
  const used = new Set<string>();
  let missing = 0;
  for (const [n, { inv, page, i }] of pages.entries()) {
    say(`Guardando fotos de facturas (${n + 1} de ${pages.length})…`);
    const img = await pagePhoto(page.id);
    if (!img) {
      missing++;
      continue;
    }
    let file = invoiceFileName(inv, suppliers.get(inv.supplierId ?? '') ?? 'sin-proveedor', i, safeFilename).replace(/\.jpg$/, `.${extOf(img.type)}`);
    for (let k = 2; used.has(file); k++) file = file.replace(/(_\d+)?(\.\w+)$/, `_${k}$2`);
    used.add(file);
    entries.push({ path: `${PHOTOS_DIR}/${file}`, data: b64ToBytes(img.data) });
    index.push({ file, pageId: page.id, invoiceId: inv.id, type: img.type });
  }
  if (index.length) entries.push({ path: `${PHOTOS_DIR}/${PHOTOS_INDEX}`, data: JSON.stringify(index, null, 2) });

  entries.unshift({ path: 'LEEME.txt', data: await readme(backup, all, index.length, missing, opts.includeUsers) });
  return { entries, photos: index.length, missingPhotos: missing, backup };
}

async function readme(backup: BackupFile, datasets: Dataset[], photos: number, missing: number, users: boolean): Promise<string> {
  const s = await getSettings();
  const n = (t: keyof BackupFile['tables']) => backup.tables[t]?.length ?? 0;
  return [
    `Respaldo de ${s.businessName}`,
    `Guardado el ${fmtDateTime(backup.exportedAt)} con la versión ${backup.app.version} de la app.`,
    '',
    'QUÉ HAY ACÁ',
    `- ${BACKUP_JSON}: todos los datos juntos. Es el archivo que se usa para volver a cargar el respaldo.`,
    `  ${n('products')} productos, ${n('movements')} movimientos, ${n('transfers')} remitos, ${n('invoices')} facturas, ${n('counts')} conteos, ${n('suppliers')} proveedores, ${n('outlets')} puntos${users ? `, ${n('users')} usuarios` : ''}.`,
    '- planillas: una planilla de Excel por tema, para mirar sin la app:',
    ...datasets.map((d) => `    ${safeFilename(d.title)}.xlsx (${d.rows.length} filas)`),
    `- ${PHOTOS_DIR}: ${photos} fotos de facturas de proveedores.${missing ? ` ${missing} no se pudieron traer (sin Internet o ya no estaban en la nube).` : ''}`,
    '',
    'CÓMO VOLVER A CARGARLO',
    'En la app: Respaldo → Cargar un respaldo → elegir esta carpeta.',
    'Si el dispositivo está conectado a la nube, primero hay que desvincularlo (Cuenta y nube), para no pisar los datos de los demás.',
    '',
    'No incluye contraseñas ni claves de servicios. No borres ni cambies el nombre de los archivos si lo vas a volver a cargar.',
    '',
  ].join('\r\n');
}

// ───────────── Guardar ─────────────

async function writeEntries(root: DirHandle, entries: BackupEntry[], say: Progress) {
  for (const [n, e] of entries.entries()) {
    if (n % 10 === 0) say(`Escribiendo en la carpeta (${n + 1} de ${entries.length})…`);
    const parts = e.path.split('/');
    let dir = root;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
    const w = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write(e.data as Blob | BufferSource | string);
    await w.close();
  }
}

/** Nombre de la carpeta nueva que se crea adentro de la elegida. */
export async function backupFolderName(): Promise<string> {
  return `Respaldo_${safeFilename((await getSettings()).businessName)}_${stamp()}`;
}

/** Pide la carpeta (pen drive o de la compu) y guarda todo adentro, en una carpeta nueva. */
export async function saveBackupToFolder(opts: { includeUsers: boolean; progress?: Progress }): Promise<FolderBackupResult> {
  const say = opts.progress ?? (() => undefined);
  const parent = await pickFolder('readwrite');
  const built = await buildFolderBackup(opts);
  const name = await backupFolderName();
  const root = await parent.getDirectoryHandle(name, { create: true });
  await writeEntries(root, built.entries, say);
  return { folder: `${parent.name}/${name}`, files: built.entries.length, photos: built.photos, missingPhotos: built.missingPhotos };
}

/** Lo mismo, en un .zip, para navegadores sin selector de carpetas. */
export async function backupZip(opts: { includeUsers: boolean; progress?: Progress }): Promise<{ blob: Blob; name: string; result: FolderBackupResult }> {
  const built = await buildFolderBackup(opts);
  opts.progress?.('Comprimiendo…');
  const { zipSync, strToU8 } = await import('fflate');
  const name = await backupFolderName();
  const files: Record<string, Uint8Array> = {};
  for (const e of built.entries)
    files[`${name}/${e.path}`] = typeof e.data === 'string' ? strToU8(e.data) : e.data instanceof Uint8Array ? e.data : new Uint8Array(await e.data.arrayBuffer());
  const zipped = zipSync(files, { level: 6 });
  return {
    blob: new Blob([zipped], { type: 'application/zip' }),
    name: `${name}.zip`,
    result: { folder: `${name}.zip`, files: built.entries.length, photos: built.photos, missingPhotos: built.missingPhotos },
  };
}

// ───────────── Volver a cargar ─────────────

export interface FolderRestorePlan {
  backup: BackupFile;
  counts: Partial<Record<keyof BackupFile['tables'], number>>;
  photos: number;
  folder: string;
  /** Carga los datos y después las fotos. */
  run: () => Promise<{ photos: number }>;
}

async function readText(dir: DirHandle, name: string): Promise<string | null> {
  try {
    return await (await (await dir.getFileHandle(name)).getFile()).text();
  } catch {
    return null;
  }
}

/** Elige la carpeta de un respaldo y la revisa (no toca nada hasta llamar a run). */
export async function planFolderRestore(): Promise<FolderRestorePlan> {
  const dir = await pickFolder('read');
  const text = await readText(dir, BACKUP_JSON);
  if (text === null) throw new Error(`En esa carpeta no está "${BACKUP_JSON}". Elegí la carpeta "Respaldo_…" que guardó la app.`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`"${BACKUP_JSON}" está dañado y no se puede leer.`);
  }
  const check = validateBackup(data);
  if (!check.ok) throw new Error(`No se puede cargar: ${check.errors[0]}`);
  let photosDir: DirHandle | null = null;
  let index: PhotoIndexEntry[] = [];
  try {
    photosDir = await dir.getDirectoryHandle(PHOTOS_DIR);
    index = JSON.parse((await readText(photosDir, PHOTOS_INDEX)) ?? '[]') as PhotoIndexEntry[];
  } catch {
    index = [];
  }
  const backup = data as BackupFile;
  return {
    backup,
    counts: check.counts,
    photos: index.length,
    folder: dir.name,
    run: async () => {
      await restoreBackup(backup);
      let n = 0;
      if (photosDir)
        for (const p of index) {
          try {
            const buf = new Uint8Array(await (await (await photosDir.getFileHandle(p.file)).getFile()).arrayBuffer());
            let bin = '';
            for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
            // uploaded 0: si después se vincula a la nube, se suben.
            await db.invoiceImages.put({ id: p.pageId, invoiceId: p.invoiceId, type: p.type, data: btoa(bin), uploaded: 0 });
            n++;
          } catch {
            /* una foto que falta no frena el resto */
          }
        }
      return { photos: n };
    },
  };
}
