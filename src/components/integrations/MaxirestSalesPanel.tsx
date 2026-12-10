import { useLiveQuery } from 'dexie-react-hooks';
import { CloudDownload, Link2, PlugZap, Plus, X } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { db } from '../../database/db';
import type { MaxirestComponent, Outlet } from '../../models';
import {
  applySales, connectHealth, fetchSales, fetchSalesDates, fmtPer, linkComponents, parsePer, previewSales, setArticleComponents, type PreviewLine, type SalesDay,
} from '../../integrations/maxirest/connectSales';
import { updateSettings } from '../../services/settingsService';
import { useFeedback } from '../../store/feedback';
import { useSettings } from '../../store/settings';
import { Badge, CommitInput, Field, Input, Select } from '../ui';
import { fmtNumber } from '../../utils/format';

const yesterday = () => {
  const d = new Date(Date.now() - 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const NO_OUTLETS: Outlet[] = [];

/**
 * Ventas de Maxirest (Maxirest Connect, sólo lectura): trae lo vendido por un local en un día,
 * muestra qué restaría de cada producto y, con confirmación, lo resta del stock del punto.
 */
export function MaxirestSalesPanel() {
  const settings = useSettings();
  const { run, notify, confirm } = useFeedback();
  const listId = useId();
  const outlets = useLiveQuery(() => db.outlets.toArray(), []) ?? NO_OUTLETS;
  const products = useLiveQuery(() => db.products.toArray(), []);
  const active = useMemo(() => (products ?? []).filter((p) => p.active !== false).sort((a, b) => a.name.localeCompare(b.name, 'es')), [products]);
  const withClient = outlets.filter((o) => o.active !== false && o.maxirestClient);
  const [outletId, setOutletId] = useState('');
  const [day, setDay] = useState(yesterday());
  const [dates, setDates] = useState<string[] | null>(null);
  const [sales, setSales] = useState<SalesDay | null>(null);
  const [lines, setLines] = useState<PreviewLine[] | null>(null);
  const [busy, setBusy] = useState(false);
  const outlet = outlets.find((o) => o.id === outletId) ?? withClient[0];

  const refresh = async (o: Outlet, s: SalesDay) => {
    const fresh = (await db.outlets.get(o.id)) ?? o;
    setLines(await previewSales(fresh, s));
  };

  const load = async () => {
    if (!outlet?.maxirestClient) return;
    setBusy(true);
    setSales(null);
    setLines(null);
    const r = await run(async () => {
      const [ds, s] = await Promise.all([fetchSalesDates(outlet.maxirestClient!).catch(() => null), fetchSales(outlet.maxirestClient!, day)]);
      return { ds, s };
    });
    setBusy(false);
    if (!r) return;
    setDates(r.ds);
    setSales(r.s);
    await refresh(outlet, r.s);
    if (!r.s.tickets) notify(`Maxirest no tiene ventas de ${outlet.name} para ese día.`, { tone: 'info' });
  };

  /** Guarda los productos que salen por el artículo y refresca la vista previa. */
  const saveParts = async (l: PreviewLine, comps: MaxirestComponent[]) => {
    if (!outlet || !sales) return;
    await run(() => setArticleComponents(outlet.id, l.code, l.name, comps));
    await refresh(outlet, sales);
  };
  const addPart = async (l: PreviewLine, productName: string) => {
    const p = active.find((x) => x.name === productName.trim());
    if (!productName.trim()) return;
    if (!p) return notify('Elegí un producto de la lista.', { tone: 'error' });
    await saveParts(l, [...linkComponents(l.link), { productId: p.id, qty: 1 }]);
  };
  const setPer = async (l: PreviewLine, productId: string, text: string) => {
    const per = parsePer(text);
    if (!per) return notify('Poné cuánto sale por venta: 1, 2, 0,5 o 1/8 (uno cada 8 ventas).', { tone: 'error' });
    await saveParts(l, linkComponents(l.link).map((c) => (c.productId === productId ? { ...c, qty: per } : c)));
  };
  const removePart = (l: PreviewLine, productId: string) => saveParts(l, linkComponents(l.link).filter((c) => c.productId !== productId));

  const apply = async () => {
    if (!outlet || !lines) return;
    const linked = lines.flatMap((l) => l.parts);
    const ok = await confirm({
      title: `Restar ventas de ${outlet.name}`,
      message: <p>Se van a restar del stock de <b>{outlet.name}</b> {linked.length} {linked.length === 1 ? 'producto' : 'productos'} vendidos el {day.split('-').reverse().join('/')}. Los artículos sin vincular no se tocan. Si ese día ya se aplicó, no se vuelve a restar.</p>,
      confirmLabel: 'Restar del stock',
    });
    if (!ok) return;
    const r = await run(() => applySales(outlet, day, lines));
    if (!r) return;
    notify(`Listo: ${r.applied} restados${r.repeated ? `, ${r.repeated} ya estaban` : ''}${r.unlinked ? `, ${r.unlinked} sin vincular` : ''}${r.short ? ` (${r.short} no alcanzaban: quedaron en 0)` : ''}.`);
    if (sales) await refresh(outlet, sales);
  };

  const unlinkedCount = lines?.filter((l) => !l.parts.length).length ?? 0;
  const dayIncomplete = day >= today();

  return (
    <div className="stack">
      <p className="small muted" style={{ margin: 0 }}>
        Lee de Maxirest lo vendido por cada local y lo resta del stock de ese punto. Sólo lee: nunca escribe en Maxirest.
        Las claves de Maxirest están en el servidor, no en la app.
        Para cada artículo elegís qué productos salen por venta: una bebida es 1 × la lata; un plato puede ser 1 × pan + 1 × medallón + 1/8 × bolsa de papas (una bolsa cada 8 platos). Sin kilos.
      </p>

      <details className="card card-pad" open={!settings.maxirestConnectUrl || !withClient.length || undefined}>
        <summary><b>Conexión y locales</b></summary>
        <div className="stack" style={{ marginTop: 12 }}>
          <Field label="Dirección del servidor" hint="el servidor de Cloudflare que lee Maxirest Connect">
            <div className="row">
              <CommitInput value={settings.maxirestConnectUrl ?? ''} placeholder="https://….workers.dev" onCommit={(v) => void run(() => updateSettings({ maxirestConnectUrl: v.trim() || undefined }))} />
              <button type="button" className="btn" disabled={!settings.maxirestConnectUrl} onClick={() => void run(connectHealth).then((h) => h && notify(h.configured ? `Servidor listo (clientes: ${h.clients.join(', ')})` : 'El servidor responde, pero le faltan las claves de Maxirest.', { tone: h.configured ? 'info' : 'error' }))}>
                <PlugZap size={18} aria-hidden /> Probar
              </button>
            </div>
          </Field>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Punto</th><th>N° de cliente de Maxirest</th><th>Artículos vinculados</th></tr></thead>
              <tbody>
                {outlets.filter((o) => o.active !== false).map((o) => (
                  <tr key={o.id}>
                    <td className="cell-title">{o.name}</td>
                    <td><CommitInput aria-label={`Número de cliente de Maxirest de ${o.name}`} inputMode="numeric" value={o.maxirestClient ?? ''} placeholder="—" onCommit={(v) => void run(() => db.outlets.update(o.id, { maxirestClient: v.replace(/\D/g, '') || undefined, updatedAt: new Date().toISOString() }))} /></td>
                    <td>{Object.keys(o.maxirestLinks ?? {}).length || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </details>

      {withClient.length > 0 && (
        <section className="card card-pad stack" aria-label="Ventas de un día">
          <div className="form-grid cols-3">
            <Field label="Punto">
              <Select value={outlet?.id ?? ''} onChange={(e) => { setOutletId(e.target.value); setSales(null); setLines(null); setDates(null); }}>
                {withClient.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.maxirestClient})</option>)}
              </Select>
            </Field>
            <Field label="Día" hint={dates?.length ? `último con datos: ${dates[0].split('-').reverse().join('/')}` : undefined}>
              <Input type="date" value={day} max={today()} onChange={(e) => { setDay(e.target.value); setSales(null); setLines(null); }} />
            </Field>
            <div style={{ alignSelf: 'end' }}>
              <button type="button" className="btn btn-primary" disabled={busy || !settings.maxirestConnectUrl} onClick={() => void load()}>
                <CloudDownload size={18} aria-hidden /> {busy ? 'Trayendo…' : 'Traer ventas'}
              </button>
            </div>
          </div>

          {sales && lines && (
            <>
              <div className="row wrap">
                <Badge>{sales.tickets} {sales.tickets === 1 ? 'comprobante' : 'comprobantes'}</Badge>
                <Badge>{lines.length} artículos</Badge>
                {sales.credits > 0 && <Badge tone="warn">{sales.credits} notas de crédito (devuelven)</Badge>}
                {unlinkedCount > 0 && <Badge tone="warn">{unlinkedCount} sin vincular</Badge>}
              </div>
              {lines.length > 0 && (
                <div className="table-wrap">
                  <table className="table responsive">
                    <thead><tr><th>Artículo de Maxirest</th><th>Vendidos</th><th>Qué sale del stock por cada venta</th></tr></thead>
                    <tbody>
                      {lines.map((l) => (
                        <tr key={l.code}>
                          <td className="cell-title">{l.name}<div className="small muted" style={{ fontWeight: 400 }}>cód. {l.code}</div></td>
                          <td data-label="Vendidos">{fmtNumber(l.qty)}</td>
                          <td data-label="Sale del stock">
                            <div className="stack" style={{ gap: 6 }}>
                              {l.parts.map((part) => (
                                <div key={part.product.id} className="row wrap" style={{ gap: 6 }}>
                                  <CommitInput aria-label={`Cuánto sale de ${part.product.name} por cada ${l.name}`} value={fmtPer(part.per)} onCommit={(v) => void setPer(l, part.product.id, v)} style={{ maxWidth: 64 }} />
                                  <span>× <b>{part.product.name}</b></span>
                                  <span className="small muted">→ resta {fmtNumber(part.units)} · hay <span style={{ color: part.stock < part.units ? 'var(--out)' : undefined }}>{fmtNumber(part.stock)}</span></span>
                                  <button type="button" className="btn btn-sm btn-ghost icon-btn" aria-label={`Quitar ${part.product.name} de ${l.name}`} onClick={() => void removePart(l, part.product.id)}><X size={14} aria-hidden /></button>
                                </div>
                              ))}
                              <div className="row" style={{ gap: 6 }}>
                                <CommitInput list={listId} aria-label={`Agregar producto a ${l.name}`} value="" placeholder={l.parts.length ? 'Agregar otro producto…' : l.suggestion ? `¿${l.suggestion.name}?` : 'Elegir producto…'} onCommit={(v) => void addPart(l, v)} />
                                {!l.parts.length && l.suggestion && <button type="button" className="btn btn-sm" title="Usar la sugerencia" onClick={() => void addPart(l, l.suggestion!.name)}><Link2 size={16} aria-hidden /></button>}
                                {l.parts.length > 0 && <Plus size={14} aria-hidden className="muted" />}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <datalist id={listId}>{active.map((p) => <option key={p.id} value={p.name} />)}</datalist>
              <div className="row wrap">
                <button type="button" className="btn btn-primary" disabled={!lines.some((l) => l.parts.length) || dayIncomplete} onClick={() => void apply()}>
                  Restar del stock de {outlet?.name}
                </button>
                {dayIncomplete && <span className="small muted">El día todavía no terminó: se puede restar a partir de mañana.</span>}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
