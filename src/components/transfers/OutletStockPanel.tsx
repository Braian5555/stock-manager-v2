import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, ArrowLeftRight, ClipboardCheck, Copy, Hourglass, Pencil, SlidersHorizontal, Store, Tags } from 'lucide-react';
import type { Product, StockStatus } from '../../models';
import { MovementModal } from '../MovementModal';
import { ProductForm } from '../ProductForm';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { db } from '../../database/db';
import { startCount } from '../../services/countService';
import { stockByOutlet } from '../../services/stockService';
import { outletAlerts, outletCategoryIds, setOutletCategories, setOutletMin } from '../../services/transferService';
import { Modal } from '../ui/Modal';
import { useLookups, useOutlets, useProducts } from '../../hooks/useData';
import { useFeedback } from '../../store/feedback';
import { useSession } from '../../store/session';
import { EmptyState, NumberInput, SearchInput, Select, StatusBadge } from '../ui';
import { GroupBar, useProductGroups } from '../GroupBar';
import { daysLabel, usageByProduct } from '../../services/consumptionService';
import { fmtNumber, matches } from '../../utils/format';

/** Se marca "se termina pronto" si alcanza para esta cantidad de días o menos (igual que en el depósito). */
const SOON_DAYS = 3;
const rowProduct = (r: { p: Product }) => r.p;

/** Stock de un punto. Con `outletId` muestra ese punto fijo (sin el selector), como en la pantalla de Stock. */
export function OutletStockPanel({ outletId: fixedId }: { outletId?: string } = {}) {
  const outlets = useOutlets();
  const products = useProducts();
  const lk = useLookups();
  const { can } = useSession();
  const { run } = useFeedback();
  const navigate = useNavigate();
  const [outletId, setOutletId] = useState('');
  const [q, setQ] = useState('');
  const movements = useLiveQuery(() => db.movements.filter((m) => !!m.outletId).toArray(), []);
  const byOutlet = useMemo(() => stockByOutlet(movements ?? []), [movements]);
  const current = fixedId || outletId || outlets.find((o) => o.active)?.id || '';
  const stock = byOutlet.get(current);
  const outlet = outlets.find((o) => o.id === current);
  const cats = new Set(outletCategoryIds(outlet, lk.categories));
  const [editCats, setEditCats] = useState(false);
  const [moving, setMoving] = useState<Product | null>(null);
  const [editing, setEditing] = useState<Product | null>(null);
  const [editMins, setEditMins] = useState(false);
  const [onlyMissing, setOnlyMissing] = useState(false);
  // Mínimos que se están escribiendo: se guardan al salir del campo (no en cada tecla).
  const [draft, setDraft] = useState<Record<string, number | undefined>>({});
  const saveMin = (productId: string, typed: string) => {
    if (!outlet) return;
    const cleared = typed.trim() === '';
    if (!cleared && !(productId in draft)) return;
    const v = cleared ? undefined : draft[productId];
    setDraft((d) => { const n = { ...d }; delete n[productId]; return n; });
    if ((v ?? 0) !== (outlet.minStock?.[productId] ?? 0)) void run(() => setOutletMin(outlet.id, productId, v));
  };
  const canEdit = can('catalog.manage') || can('admin');
  const alerts = outletAlerts(outlet, stock, products);
  const alertOf = new Map(alerts.map((a) => [a.product.id, a]));
  const hasMins = Object.keys(outlet?.minStock ?? {}).length > 0;
  const outCount = alerts.filter((a) => a.level === 'out').length;
  // Lo que maneja el punto (sus familias, aunque esté en 0) más lo que recibió por remito.
  const rows = products
    .filter((p) => p.active && ((!!p.categoryId && cats.has(p.categoryId)) || (stock?.get(p.id) ?? 0) !== 0 || alertOf.has(p.id)) && matches(q, p.name, p.sku))
    .filter((p) => !onlyMissing || alertOf.has(p.id))
    .map((p) => ({ p, qty: stock?.get(p.id) ?? 0 }))
    .sort((a, b) => (lk.category(a.p.categoryId) || '~').localeCompare(lk.category(b.p.categoryId) || '~', 'es') || a.p.name.localeCompare(b.p.name, 'es'));
  // Consumo del punto en los últimos 30 días (salidas, consumos y faltantes de sus conteos): cuánto dura lo que hay.
  const usage = useMemo(
    () => usageByProduct(rows.map(({ p, qty }) => ({ id: p.id, stock: qty, createdAt: p.createdAt, active: p.active })), (movements ?? []).filter((m) => m.outletId === current), 30),
    [rows, movements, current],
  );
  // Columna de familias (o unidades), como en el depósito.
  const g = useProductGroups(rows, rowProduct, lk);
  const activeGroup = g.groups.some((x) => x.id === g.group) ? g.group : '';
  const grouped = activeGroup ? rows.filter((r) => g.groupOf(r) === activeGroup) : rows;

  // Si ya hay un conteo abierto de este punto, se sigue ese (tocar dos veces no arma conteos repetidos).
  const openCount = useLiveQuery(
    async () => {
      if (!current) return undefined;
      const list = await db.counts.filter((c) => c.status === 'abierto' && c.outletId === current).toArray();
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    },
    [current],
  );
  const [starting, setStarting] = useState(false);
  // Último conteo terminado del punto: sin conteos, lo vendido nunca se descuenta y el stock sólo sube.
  const lastCount = useLiveQuery(
    async () => {
      if (!current) return null;
      const done = await db.counts.filter((c) => c.outletId === current && (c.status === 'aplicado' || c.status === 'finalizado') && !!c.finishedAt).toArray();
      return done.map((c) => c.finishedAt!).sort().pop() ?? null;
    },
    [current],
  );
  const daysSinceCount = lastCount ? Math.floor((Date.now() - new Date(lastCount).getTime()) / 86_400_000) : undefined;
  const hasStock = !!stock && [...stock.values()].some((v) => v > 0);
  const countStale = lastCount !== undefined && hasStock && (lastCount === null || (daysSinceCount ?? 0) >= 7);

  if (!outlets.length) return <div className="card"><EmptyState icon={<Store size={40} />} title="Todavía no hay puntos">Crealos en la pestaña Puntos.</EmptyState></div>;

  const count = async () => {
    if (starting) return;
    if (openCount) return navigate(`/conteo/${openCount.id}`);
    setStarting(true);
    const c = await run(() => startCount({ outletId: current }));
    setStarting(false);
    if (c) navigate(`/conteo/${c.id}`);
  };

  return (
    <>
      <div className="toolbar">
        {!fixedId && (
          <Select aria-label="Punto" value={current} onChange={(e) => setOutletId(e.target.value)} style={{ maxWidth: 240 }}>
            {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}{o.active ? '' : ' (desactivado)'}</option>)}
          </Select>
        )}
        <SearchInput value={q} onChange={setQ} placeholder="Buscar producto" label="Buscar producto en el punto" />
        {can('count.do') && rows.length > 0 && <button type="button" className="btn" disabled={starting} onClick={count}><ClipboardCheck size={18} aria-hidden /> {openCount ? 'Seguir el conteo abierto' : 'Contar este punto'}</button>}
        {canEdit && outlet && <button type="button" className={`btn ${editMins ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={editMins} onClick={() => setEditMins((v) => !v)}><SlidersHorizontal size={18} aria-hidden /> {editMins ? 'Listo con los mínimos' : 'Mínimos'}</button>}
        {canEdit && outlet && <button type="button" className="btn btn-ghost" onClick={() => setEditCats(true)}><Tags size={18} aria-hidden /> Familias del punto</button>}
      </div>
      {outlet && alerts.length > 0 && (
        <div className="alert alert-warn" role="status">
          <AlertTriangle size={18} aria-hidden />
          <div className="grow">
            <b>{alerts.length === 1 ? 'Falta 1 producto' : `Faltan ${alerts.length} productos`} en {outlet.name}</b>
            {outCount > 0 && <>: {outCount} sin stock</>}{alerts.length - outCount > 0 && <>{outCount > 0 ? ' y ' : ': '}{alerts.length - outCount} bajo el mínimo</>}.
            <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
              <button type="button" className="btn btn-sm" aria-pressed={onlyMissing} onClick={() => setOnlyMissing((v) => !v)}>{onlyMissing ? 'Ver todo' : 'Ver solo lo que falta'}</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void run(async () => {
                const text = `Faltan en ${outlet.name}:\n${alerts.map((a) => `- ${a.product.name}: hay ${fmtNumber(a.qty)}, mínimo ${fmtNumber(a.min)} (faltan ${fmtNumber(a.missing)} ${lk.unit(a.product.unitId)})`).join('\n')}`;
                await navigator.clipboard.writeText(text);
              }, 'Lista copiada: pegala en WhatsApp')}><Copy size={15} aria-hidden /> Copiar lista</button>
            </div>
          </div>
        </div>
      )}
      {outlet && countStale && (
        <div className="alert alert-warn" role="status">
          <ClipboardCheck size={18} aria-hidden />
          <div className="grow">
            <b>{lastCount ? `${outlet.name} no se cuenta hace ${daysSinceCount} días` : `${outlet.name} todavía no se contó nunca`}</b>: lo que se vende no se descuenta solo, así que el stock de acá sólo sube con los remitos. {can('count.do') ? 'Contalo (o anotá el consumo) para que quede real.' : 'Pedí que lo cuenten para que quede real.'}
          </div>
        </div>
      )}
      {outlet && !alerts.length && hasMins && <p className="small" style={{ margin: '0 0 8px' }}>Nada por debajo del mínimo en {outlet.name}, según el último conteo.</p>}
      {outlet && !hasMins && rows.length > 0 && (
        <p className="small muted" style={{ margin: '0 0 8px' }}>
          Para que avise lo que falta en {outlet.name}, cargá cuánto tiene que haber de cada producto{canEdit ? <> con <b>Mínimos</b></> : ' (lo hace un administrador)'}.
        </p>
      )}
      {editCats && outlet && (
        <OutletCategoriesModal name={outlet.name} categories={lk.categories} selected={[...cats]} onClose={() => setEditCats(false)}
          onSave={async (ids) => { if (await run(async () => { await setOutletCategories(outlet.id, ids); return true; }, 'Familias guardadas')) setEditCats(false); }} />
      )}
      <p className="small muted" style={{ margin: '0 0 8px' }}>
        Familias que se cuentan acá: <b>{lk.categories.filter((c) => cats.has(c.id)).map((c) => c.name).join(', ') || 'ninguna'}</b>.
      </p>
      <p className="small muted" style={{ margin: '0 0 8px' }}>Stock según los remitos recibidos, los movimientos y los conteos del punto. Lo que se vende no se descuenta solo: anotalo con <ArrowLeftRight size={13} aria-label="Registrar movimiento" /> (consumo, salida, rotura) o hacé un conteo.</p>
      {editing && <ProductForm open product={products.find((x) => x.id === editing.id) ?? editing} onClose={() => setEditing(null)} />}
      {moving && outlet && <MovementModal product={moving} initialType="consumo" outlet={{ id: outlet.id, name: outlet.name, stock: stock?.get(moving.id) ?? 0 }} onClose={() => setMoving(null)} />}
      {rows.length === 0 ? (
        <div className="card">
          <EmptyState icon={<Store size={40} />} title={q ? 'Sin resultados' : 'Este punto todavía no tiene productos'}>{q ? undefined : 'Elegí qué familias maneja en “Familias del punto”, o mandale mercadería por remito.'}</EmptyState>
        </div>
      ) : (
        <GroupBar mode={g.mode} groups={g.groups} group={activeGroup} total={rows.length} onMode={g.setMode} onGroup={g.setGroup}>
          <div className="product-cards">
            {grouped.map(({ p, qty }) => {
              const unit = lk.unit(p.unitId);
              const min = outlet?.minStock?.[p.id] ?? 0;
              const a = alertOf.get(p.id);
              // Mismo semáforo que el Depósito Central, con el mínimo del punto.
              const s: StockStatus = qty <= 0 ? 'sin_stock' : a ? 'bajo' : 'normal';
              const u = usage.get(p.id);
              const soon = !!u?.perDay && qty > 0 && (u.daysLeft ?? Infinity) <= SOON_DAYS;
              const pct = min > 0 ? Math.min(100, (Math.max(0, qty) / (min * 2)) * 100) : undefined;
              return (
                <article key={p.id} className={`card pcard s-${s}${qty < 0 ? ' is-neg' : ''}`} aria-label={p.name}>
                  <div className="pcard-top">
                    <span className="pcard-dot" aria-hidden />
                    <div className="grow">
                      <h3 className="truncate">{p.name}</h3>
                      <div className="pcard-meta">
                        {p.categoryId && <span className="row" style={{ gap: 4 }}><Tags size={13} aria-hidden />{lk.category(p.categoryId)}</span>}
                        <span className="row" style={{ gap: 4 }}><Store size={13} aria-hidden />{outlet?.name}</span>
                        {p.sku && <span className="pcard-extra">{p.sku}</span>}
                      </div>
                    </div>
                    <div className="pcard-qty"><strong>{fmtNumber(qty)}</strong><span>{unit}</span></div>
                  </div>
                  <div className="row between pcard-status">
                    {qty < 0 ? <span className="badge badge-sin_stock"><span className="dot" aria-hidden />En negativo</span> : <StatusBadge status={s} />}
                    <div className="small muted num">{min > 0 ? <>mín {fmtNumber(min)}{a ? ` · faltan ${fmtNumber(a.missing)}` : ''}</> : 'sin mínimo'}</div>
                  </div>
                  {pct !== undefined && <div className="bar" aria-hidden><i style={{ width: `${pct}%` }} /></div>}
                  {u?.perDay ? (
                    <div className={`small pcard-usage${soon ? ' is-soon' : ''}`}>
                      <Hourglass size={13} aria-hidden /> Usás {fmtNumber(u.perDay)} {unit}/día · alcanza {daysLabel(u.daysLeft)}
                    </div>
                  ) : null}
                  {editMins && outlet ? (
                    <label className="row pcard-actions" style={{ gap: 8 }}>
                      <span className="small muted grow">Mínimo en {outlet.name}</span>
                      <NumberInput aria-label={`Mínimo de ${p.name} en ${outlet.name}`} placeholder="Mín." min={0} style={{ width: 96 }}
                        value={p.id in draft ? draft[p.id] : outlet.minStock?.[p.id]} onChange={(v) => setDraft((d) => ({ ...d, [p.id]: v }))} onBlur={(e) => saveMin(p.id, e.currentTarget.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                    </label>
                  ) : (
                    <div className="row pcard-actions">
                      {can('stock.move') && outlet && <button type="button" className="btn btn-sm grow" aria-label={`Registrar movimiento de ${p.name} en ${outlet.name}`} onClick={() => setMoving(p)}><ArrowLeftRight size={16} aria-hidden /><span className="btn-label">Registrar movimiento</span></button>}
                      {can('catalog.manage') && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(p)} aria-label={`Editar ${p.name}`}><Pencil size={16} aria-hidden /><span className="btn-label">Editar</span></button>}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </GroupBar>
      )}
    </>
  );
}

/** Elegir qué familias maneja un punto (sus productos se ven y se cuentan ahí). */
function OutletCategoriesModal({ name, categories, selected, onClose, onSave }: { name: string; categories: { id: string; name: string }[]; selected: string[]; onClose: () => void; onSave: (ids: string[]) => void }) {
  const [ids, setIds] = useState(new Set(selected));
  const toggle = (id: string) => setIds((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Modal open title={`Familias de ${name}`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancelar</button><button type="button" className="btn btn-primary" onClick={() => onSave([...ids])}>Guardar</button></>}>
      <p className="small muted" style={{ marginTop: 0 }}>Los productos de estas familias aparecen en el stock del punto (aunque estén en 0) y entran en sus conteos.</p>
      <div className="stack" style={{ gap: 6 }}>
        {categories.map((c) => (
          <label key={c.id} className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={ids.has(c.id)} onChange={() => toggle(c.id)} /> {c.name}
          </label>
        ))}
      </div>
    </Modal>
  );
}
