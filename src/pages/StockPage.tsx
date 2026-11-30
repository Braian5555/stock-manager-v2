import { useSession } from '../store/session';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeftRight, Boxes, Forklift, Hourglass, MapPin, Pencil, Plus, SlidersHorizontal, Tags, TrendingDown, Truck, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { db } from '../database/db';
import { useLookups, useOutlets, useProducts, EMPTY } from '../hooks/useData';
import type { Product, StockStatus } from '../models';
import { STATUS_LABEL, statusOf, stockByOutlet } from '../services/stockService';
import { outletAlerts } from '../services/transferService';
import { menuLabel } from '../services/settingsService';
import { useSettings } from '../store/settings';
import { maxirestOn } from '../layouts/modules';
import { ScanButton } from '../components/scanner/ScanButton';
import { GroupBar, useProductGroups } from '../components/GroupBar';
import { EmptyState, PageHeader, SearchInput, Segmented, Select, StatusBadge } from '../components/ui';
import { OutletStockPanel } from '../components/transfers/OutletStockPanel';
import { TotalStockPanel } from '../components/transfers/TotalStockPanel';
import { MovementModal } from '../components/MovementModal';
import { ProductForm } from '../components/ProductForm';
import { fmtNumber, matches, normalize } from '../utils/format';
import { useIncremental } from '../hooks/useIncremental';
import { useUsage } from '../hooks/useUsage';
import { daysLabel } from '../services/consumptionService';

type SortKey = 'name' | 'qty' | 'category' | 'location' | 'runout';
/** Se marca "se termina pronto" si alcanza para esta cantidad de días o menos. */
const SOON_DAYS = 3;

const rowProduct = (r: { p: Product }) => r.p;

export function StockPage() {
  const settings = useSettings();
  const { can, user } = useSession();
  const products = useProducts();
  const lk = useLookups();
  const [params, setParams] = useSearchParams();
  const outlets = useOutlets().filter((o) => o.active);
  // Cuántas cosas faltan en cada punto (para verlo sin entrar a cada uno).
  const outletMoves = useLiveQuery(() => db.movements.filter((m) => !!m.outletId).toArray(), []) ?? EMPTY;
  const missingByOutlet = useMemo(() => {
    const st = stockByOutlet(outletMoves);
    return new Map(outlets.map((o) => [o.id, outletAlerts(o, st.get(o.id), products).length]));
  }, [outletMoves, outlets, products]);
  // Dónde mirar: Depósito Central (el stock de siempre) o un punto (lo que recibió por remitos).
  // Quien trabaja en ciertos puntos (y no es administrador) ve sólo el stock de esos puntos.
  const mineIds = !can('admin') && user?.outletIds?.length ? new Set(user.outletIds) : null;
  const shownOutlets = mineIds ? outlets.filter((o) => mineIds.has(o.id)) : outlets;
  const asked = params.get('punto');
  // Con puntos, se abre en "Por lugar" (lo que hay en el depósito y en cada punto, sin sumar). Los enlaces con filtros o búsqueda
  // (alertas del Inicio, "para reponer", una familia) siguen abriendo el Depósito Central.
  const fromLink = ['q', 'estado', 'familia', 'ubicacion', 'proveedor'].some((k) => params.has(k));
  const canTotal = !mineIds && shownOutlets.length > 0;
  const total = canTotal && (asked === 'total' || (!asked && !fromLink));
  const punto = shownOutlets.some((o) => o.id === asked) ? asked! : mineIds ? shownOutlets[0]?.id ?? '' : '';
  const place = total ? 'total' : punto || 'central';
  const setPunto = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('punto', id || 'central');
    setParams(next, { replace: true });
  };
  // ?q= viene de los links del Inicio (p. ej. un producto para reponer).
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const [sort, setSort] = useState<SortKey>('name');
  const [moving, setMoving] = useState<Product | null>(null);
  // Editar abre el formulario acá mismo, sin irse a Productos.
  const [editing, setEditing] = useState<Product | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const refs = useLiveQuery(() => db.externalReferences.where({ system: 'maxirest', entityType: 'product' }).toArray(), []) ?? EMPTY;
  const extStock = useMemo(() => new Map(refs.map((r) => [r.externalId, r.stock])), [refs]);

  const f = { familia: params.get('familia') ?? '', proveedor: params.get('proveedor') ?? '', ubicacion: params.get('ubicacion') ?? '', estado: params.get('estado') ?? '' };
  const setF = (k: keyof typeof f, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const activeFilters = Object.values(f).filter(Boolean).length;
  const usage = useUsage(30);
  const soon = (id: string) => { const d = usage.get(id)?.daysLeft; return d !== undefined && d <= SOON_DAYS; };

  // Alertas: cuántos hay en cada estado (de todo el stock activo, sin filtros) y cuántos no avisan por no tener mínimo.
  const alerts = useMemo(() => {
    const a = { sin_stock: 0, reponer: 0, noMin: 0, negativo: 0, pronto: 0 };
    for (const p of products) {
      if (!p.active) continue;
      if (p.stock < 0) a.negativo++;
      const st = statusOf(p, settings);
      if (st === 'sin_stock') a.sin_stock++;
      else if (st === 'bajo' || st === 'critico') a.reponer++;
      if (p.minStock <= 0) a.noMin++;
      if (p.stock > 0 && soon(p.id)) a.pronto++;
    }
    return a;
  }, [products, settings, usage]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    const list = products
      .filter((p) => p.active)
      .map((p) => ({ p, s: statusOf(p, settings) }))
      .filter(({ p, s }) =>
        matches(q, p.name, p.sku, p.barcode) &&
        (!f.familia || p.categoryId === f.familia) &&
        (!f.ubicacion || p.locationId === f.ubicacion) &&
        (!f.proveedor || p.supplierId === f.proveedor || p.alternativeSupplierIds.includes(f.proveedor)) &&
        (!f.estado || (f.estado === 'negativo' ? p.stock < 0 : f.estado === 'pronto' ? p.stock > 0 && soon(p.id) : f.estado === 'reponer' ? s !== 'normal' : f.estado === 'bajo' ? s === 'bajo' || s === 'critico' : s === f.estado)),
      );
    const by = (a: string, b: string) => normalize(a).localeCompare(normalize(b), 'es');
    const left = (id: string) => usage.get(id)?.daysLeft ?? Infinity;
    list.sort((a, b) =>
      sort === 'runout' ? left(a.p.id) - left(b.p.id) || by(a.p.name, b.p.name)
        : sort === 'qty' ? a.p.stock - b.p.stock
        : sort === 'category' ? by(lk.category(a.p.categoryId), lk.category(b.p.categoryId)) || by(a.p.name, b.p.name)
        : sort === 'location' ? by(lk.location(a.p.locationId), lk.location(b.p.locationId)) || by(a.p.name, b.p.name)
        : by(a.p.name, b.p.name),
    );
    return list;
  }, [products, settings, q, f.familia, f.ubicacion, f.proveedor, f.estado, sort, lk, usage]); // eslint-disable-line react-hooks/exhaustive-deps
  // Columna de familias (o ubicaciones/unidades): filtra sin cambiar el orden elegido.
  const g = useProductGroups(rows, rowProduct, lk);
  const grouped = useMemo(() => (g.group ? rows.filter((r) => g.groupOf(r) === g.group) : rows), [rows, g]);
  const { visible: shown, sentinel } = useIncremental(grouped, `${q}|${f.familia}|${f.ubicacion}|${f.proveedor}|${f.estado}|${sort}|${g.mode}|${g.group}`);

  return (
    <>
      <PageHeader
        title={menuLabel(settings, 'stock')}
        subtitle={total ? 'Cuánto hay en cada lugar' : punto ? `Stock en ${outlets.find((o) => o.id === punto)?.name ?? 'el punto'}` : canTotal ? `Depósito Central · ${rows.length} productos` : `${rows.length} productos`}
        actions={<><ScanButton /><Link to="/stock/consumo" className="btn"><TrendingDown size={18} aria-hidden /> Consumo</Link>{outlets.length > 0 && can('transfers') && <Link to={punto ? `/remitos/nuevo?punto=${punto}` : '/remitos/nuevo'} className="btn"><Forklift size={18} aria-hidden /> {punto ? `Enviar a ${outlets.find((o) => o.id === punto)?.name ?? 'el punto'}` : 'Enviar a un punto'}</Link>}{can('catalog.manage') && <Link to="/productos?nuevo=1" className="btn btn-primary"><Plus size={18} aria-hidden /> Producto</Link>}</>}
      />
      {shownOutlets.length > (mineIds ? 1 : 0) && (can('transfers') || can('stock.view')) && (
        <div style={{ marginBottom: 12, overflowX: 'auto' }}>
          <Segmented<string> label="Dónde" value={place} onChange={(v) => setPunto(v)}
            options={[...(canTotal ? [{ value: 'total', label: 'Por lugar' }] : []), ...(mineIds ? [] : [{ value: 'central', label: 'Depósito Central' }]), ...shownOutlets.map((o) => ({ value: o.id, label: missingByOutlet.get(o.id) ? `${o.name} · faltan ${missingByOutlet.get(o.id)}` : o.name }))]} />
        </div>
      )}
      {mineIds && !punto ? <p className="muted">Los puntos donde trabajás no están activos. Pedile a un administrador que lo revise en Usuarios.</p> : total ? <TotalStockPanel outlets={shownOutlets} onPlace={setPunto} /> : punto ? <OutletStockPanel key={punto} outletId={punto} /> : (<>
      <div className="toolbar">
        <SearchInput value={q} onChange={setQ} placeholder="Buscar producto o código" label="Buscar productos" />
        <button type="button" className="btn filters-toggle" aria-expanded={showFilters} aria-controls="stock-filters" onClick={() => setShowFilters((v) => !v)}>
          <SlidersHorizontal size={18} aria-hidden /> Filtros{activeFilters ? ` (${activeFilters})` : ''}
        </button>
      </div>
      {(f.familia || f.ubicacion || f.proveedor || f.estado) && (
        <div className="filter-chips" aria-label="Filtros activos">
          {f.familia && <button type="button" className="filter-chip" onClick={() => setF('familia', '')} aria-label={`Quitar filtro familia ${lk.category(f.familia)}`}>Familia: <b>{lk.category(f.familia) || '—'}</b> <X size={14} aria-hidden /></button>}
          {f.ubicacion && <button type="button" className="filter-chip" onClick={() => setF('ubicacion', '')} aria-label={`Quitar filtro ubicación ${lk.location(f.ubicacion)}`}>Ubicación: <b>{lk.location(f.ubicacion) || '—'}</b> <X size={14} aria-hidden /></button>}
          {f.proveedor && <button type="button" className="filter-chip" onClick={() => setF('proveedor', '')} aria-label={`Quitar filtro proveedor ${lk.supplier(f.proveedor)}`}>Proveedor: <b>{lk.supplier(f.proveedor) || '—'}</b> <X size={14} aria-hidden /></button>}
          {f.estado && <button type="button" className="filter-chip" onClick={() => setF('estado', '')} aria-label="Quitar filtro estado">Estado: <b>{f.estado === 'negativo' ? 'En negativo' : f.estado === 'pronto' ? `Se terminan en ${SOON_DAYS} días o menos` : f.estado === 'reponer' ? 'Para reponer (bajo, crítico y sin stock)' : f.estado === 'bajo' ? 'Bajo y crítico' : STATUS_LABEL[f.estado as StockStatus]}</b> <X size={14} aria-hidden /></button>}
        </div>
      )}
      {/* Recuadros de alerta: tocá uno para ver sólo esos (y otra vez para quitar el filtro). */}
      {products.length > 0 && (
        <div className="stock-tiles" role="group" aria-label="Alertas de stock">
          {([
            ['negativo', alerts.negativo, 'en negativo', 'is-neg'],
            ['bajo', alerts.reponer, 'para reponer', ''],
            ['sin_stock', alerts.sin_stock, 'sin stock', ''],
            ...(alerts.pronto ? [['pronto', alerts.pronto, `se terminan en ${SOON_DAYS} días o menos`, 'is-soon'] as const] : []),
          ] as const).map(([key, n, label, cls]) => (
            <button key={key} type="button" className={`stock-tile ${n > 0 ? cls : ''} ${f.estado === key ? 'on' : ''}`} aria-pressed={f.estado === key}
              onClick={() => setF('estado', f.estado === key ? '' : key)}>
              <b className="num">{fmtNumber(n)}</b> {label}
            </button>
          ))}
        </div>
      )}
      {alerts.noMin > 0 && can('catalog.manage') && (
        <p className="small muted no-min-note">
          {alerts.noMin === 1 ? 'Un producto no tiene' : `${alerts.noMin} productos no tienen`} mínimo cargado y no avisan cuando se acaban.{' '}
          <Link to="/productos?sinMinimo=1&elegir=1">Cargar mínimos</Link>
        </p>
      )}
      <div id="stock-filters" className={`filters ${showFilters ? '' : 'collapsed'}`}>
        <Select aria-label="Filtrar por familia" value={f.familia} onChange={(e) => setF('familia', e.target.value)}>
          <option value="">Todas las familias</option>
          {lk.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        {/* Proveedores se retiró de la app: el filtro sólo aparece si llega en un enlace viejo. */}
        {f.proveedor && (
          <Select aria-label="Filtrar por proveedor" value={f.proveedor} onChange={(e) => setF('proveedor', e.target.value)}>
            <option value="">Todos los proveedores</option>
            {lk.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        )}
        <Select aria-label="Filtrar por ubicación" value={f.ubicacion} onChange={(e) => setF('ubicacion', e.target.value)}>
          <option value="">Todas las ubicaciones</option>
          {lk.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </Select>
        <Select aria-label="Filtrar por estado" value={f.estado} onChange={(e) => setF('estado', e.target.value)}>
          <option value="">Todos los estados</option>
          <option value="negativo">En negativo</option>
          <option value="pronto">Se terminan en {SOON_DAYS} días o menos</option>
          {(['normal', 'bajo', 'critico', 'sin_stock'] as StockStatus[]).map((s) => <option key={s} value={s}>{s === 'bajo' ? 'Bajo y crítico' : STATUS_LABEL[s]}</option>)}
        </Select>
        <Select aria-label="Ordenar" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="name">Ordenar: nombre</option>
          <option value="qty">Ordenar: cantidad</option>
          <option value="category">Ordenar: familia</option>
          <option value="location">Ordenar: ubicación</option>
          <option value="runout">Ordenar: se termina antes</option>
        </Select>
      </div>

      <GroupBar mode={g.mode} groups={g.groups} group={g.group} total={rows.length} onMode={g.setMode} onGroup={g.setGroup} hideBar={!products.length}>
      {grouped.length === 0 ? (
        <div className="card">
          <EmptyState icon={<Boxes size={40} />} title={products.length ? 'Sin resultados' : 'Todavía no hay productos'}
            action={!products.length && can('catalog.manage') && <Link to="/productos?nuevo=1" className="btn btn-primary">Crear producto</Link>}>
            {products.length ? 'Probá con otra búsqueda o quitá filtros.' : 'Creá tu primer producto para empezar a controlar el stock.'}
          </EmptyState>
        </div>
      ) : (
        <div className="product-cards">
          {shown.map(({ p, s }) => {
            const unit = lk.unit(p.unitId);
            const pct = p.maxStock > 0 ? Math.min(100, (Math.max(0, p.stock) / p.maxStock) * 100) : undefined;
            const ext = maxirestOn(settings) && p.externalSystems?.maxirest ? extStock.get(p.externalSystems.maxirest.id) : undefined;
            return (
              <article key={p.id} className={`card pcard s-${s}${p.stock < 0 ? ' is-neg' : ''}`} aria-label={p.name}>
                <div className="pcard-top">
                  <span className="pcard-dot" aria-hidden />
                  <div className="grow">
                    <h3 className="truncate">{p.name}</h3>
                    <div className="pcard-meta">
                      {p.categoryId && <span className="row" style={{ gap: 4 }}><Tags size={13} aria-hidden />{lk.category(p.categoryId)}</span>}
                      {p.locationId && <span className="row" style={{ gap: 4 }}><MapPin size={13} aria-hidden />{lk.location(p.locationId)}</span>}
                      {p.supplierId && <span className="row pcard-extra" style={{ gap: 4 }}><Truck size={13} aria-hidden />{lk.supplier(p.supplierId)}</span>}
                      {p.sku && <span className="pcard-extra">{p.sku}</span>}
                    </div>
                  </div>
                  <div className="pcard-qty"><strong>{fmtNumber(p.stock)}</strong><span>{unit}</span></div>
                </div>
                <div className="row between pcard-status">
                  {p.stock < 0 ? <span className="badge badge-sin_stock"><span className="dot" aria-hidden />En negativo</span> : <StatusBadge status={s} />}
                  <div className="small muted num">mín {fmtNumber(p.minStock)} · máx {fmtNumber(p.maxStock)}</div>
                </div>
                {pct !== undefined && <div className="bar" aria-hidden><i style={{ width: `${pct}%` }} /></div>}
                {usage.get(p.id)?.perDay ? (
                  <div className={`small pcard-usage${soon(p.id) && p.stock > 0 ? ' is-soon' : ''}`}>
                    <Hourglass size={13} aria-hidden /> Usás {fmtNumber(usage.get(p.id)!.perDay)} {unit}/día · alcanza {daysLabel(usage.get(p.id)!.daysLeft)}
                  </div>
                ) : null}
                {ext !== undefined && (
                  <div className="small muted">Stock Maxirest: <strong className="num">{fmtNumber(ext)}</strong> · diferencia <strong className="num">{fmtNumber(p.stock - ext)}</strong></div>
                )}
                <div className="row pcard-actions">
                  {can('stock.move') && <button type="button" className="btn btn-sm grow" onClick={() => setMoving(p)}><ArrowLeftRight size={16} aria-hidden /><span className="btn-label">Registrar movimiento</span></button>}
                  {can('catalog.manage') && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(p)} aria-label={`Editar ${p.name}`}><Pencil size={16} aria-hidden /><span className="btn-label">Editar</span></button>}
                </div>
              </article>
            );
          })}
          {sentinel}
        </div>
      )}
      </GroupBar>
      </>)}
      {moving && <MovementModal product={products.find((x) => x.id === moving.id) ?? null} onClose={() => setMoving(null)} />}
      {editing && <ProductForm open product={products.find((x) => x.id === editing.id) ?? editing} onClose={() => setEditing(null)} />}
    </>
  );
}
