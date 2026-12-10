import { describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { emptyProduct, saveProduct } from '../../src/services/productService';
import { applyMovement, outletStockOf } from '../../src/services/stockService';
import { saveOutlet } from '../../src/services/transferService';
import { applySales, connectProblem, fmtPer, linkArticle, parseDates, parsePer, parseSales, previewSales, setArticleComponents } from '../../src/integrations/maxirest/connectSales';

const ticket = (numero: number, items: { cod_art: number; nombre_art: string; cantidad: number }[], cpb = { cod_cpb: 'G', nombre_cpb: 'Tic' }) => ({
  factura: { numero: `0003-${numero}`, cabecera: { fecha: '2026-12-09', prefijo: 3, numero, ...cpb }, items },
});
const sample = {
  resultCode: 'SUCCESS',
  content: {
    resultCode: 'SUCCESS',
    content: {
      cantidad: 3,
      facturas: [
        ticket(1, [{ cod_art: 15, nombre_art: 'Lata Pepsi', cantidad: 2 }, { cod_art: 22, nombre_art: 'Lays clásicas', cantidad: 1 }]),
        ticket(2, [{ cod_art: 15, nombre_art: 'Lata Pepsi', cantidad: 3 }, { cod_art: 15, nombre_art: 'Lata Pepsi', cantidad: 1 }]),
        ticket(3, [{ cod_art: 22, nombre_art: 'Lays clásicas', cantidad: 1 }], { cod_cpb: 'C', nombre_cpb: 'Nota de Crédito' }),
      ],
    },
  },
};

describe('Maxirest Connect: ventas del día → stock del punto', () => {
  it('suma por artículo (varias líneas y tickets) y las notas de crédito restan', () => {
    const s = parseSales(sample);
    expect(s.tickets).toBe(3);
    expect(s.credits).toBe(1);
    expect(s.lines).toEqual([{ code: '15', name: 'Lata Pepsi', qty: 6 }]); // Lays: 1 vendida − 1 devuelta = 0 → no aparece
  });

  it('lee las fechas disponibles y reconoce los errores de Maxirest', () => {
    expect(parseDates({ content: { content: ['2026-12-08', '2026-12-09', 'x'] } })).toEqual(['2026-12-09', '2026-12-08']);
    expect(parseDates({ content: { resultCode: 'NOTHING_TO_DO' } })).toEqual([]);
    expect(connectProblem({ resultCode: 'UNAUTHORIZED_ACCESS' })).toMatch(/no habilitó este local/);
    expect(connectProblem(sample)).toBeUndefined();
  });

  it('vincula por local, resta con el factor y no resta dos veces el mismo día', async () => {
    const lata = await saveProduct({ ...emptyProduct(), name: 'Pepsi lata 354 ml' });
    const chiri = await saveOutlet({ name: 'Chiringuito', active: true });
    await db.outlets.update(chiri.id, { maxirestClient: '49281' });
    await applyMovement({ productId: lata.id, type: 'ingreso', delta: 30, origin: 'manual', outletId: chiri.id });

    const day = parseSales(sample);
    let o = (await db.outlets.get(chiri.id))!;
    let prev = await previewSales(o, day);
    expect(prev[0].parts).toEqual([]);

    await linkArticle(chiri.id, '15', { productId: lata.id, factor: 1, name: 'Lata Pepsi' });
    o = (await db.outlets.get(chiri.id))!;
    prev = await previewSales(o, day);
    expect(prev[0].parts[0]).toMatchObject({ units: 6, stock: 30, per: 1 });

    const r1 = await applySales(o, '2026-12-09', prev);
    expect(r1).toMatchObject({ applied: 1, repeated: 0 });
    expect(await outletStockOf(chiri.id, lata.id)).toBe(24);
    const r2 = await applySales(o, '2026-12-09', prev);
    expect(r2).toMatchObject({ applied: 0, repeated: 1 });
    expect(await outletStockOf(chiri.id, lata.id)).toBe(24);
    const mv = (await db.movements.where('productId').equals(lata.id).toArray()).find((m) => m.type === 'venta')!;
    expect(mv).toMatchObject({ outletId: chiri.id, delta: -6, sourceSystem: 'maxirest' });
    expect(mv.reason).toContain('Venta Maxirest Chiringuito 09/12/2026');

    // Un artículo que es un pack: cada venta resta 6.
    await linkArticle(chiri.id, '15', { productId: lata.id, factor: 6 });
    prev = await previewSales((await db.outlets.get(chiri.id))!, day);
    expect(prev[0].parts[0].units).toBe(36);
  });

  it('un plato resta varios productos; "1/8" es una bolsa cada 8 platos (sin kilos)', async () => {
    expect(parsePer('1/8')).toBe(0.125);
    expect(parsePer('0,5')).toBe(0.5);
    expect(parsePer('0')).toBeUndefined();
    expect(fmtPer(0.125)).toBe('1/8');
    expect(fmtPer(2)).toBe('2');
    const pan = await saveProduct({ ...emptyProduct(), name: 'Panes de hamburguesa' });
    const medallon = await saveProduct({ ...emptyProduct(), name: 'Medallón de carne' });
    const papas = await saveProduct({ ...emptyProduct(), name: 'Papas fritas (bolsa)' });
    const confi = await saveOutlet({ name: 'Confiteria', active: true });
    await db.outlets.update(confi.id, { maxirestClient: '49282' });
    for (const [p, q] of [[pan.id, 50], [medallon.id, 50], [papas.id, 5]] as const) await applyMovement({ productId: p, type: 'ingreso', delta: q, origin: 'manual', outletId: confi.id });
    await setArticleComponents(confi.id, '7', 'Hamburguesa completa', [{ productId: pan.id, qty: 1 }, { productId: medallon.id, qty: 1 }, { productId: papas.id, qty: 0.125 }]);
    const day = parseSales({ content: { content: { facturas: [ticket(9, [{ cod_art: 7, nombre_art: 'Hamburguesa completa', cantidad: 16 }])] } } });
    const o = (await db.outlets.get(confi.id))!;
    const prev = await previewSales(o, day);
    expect(prev[0].parts.map((p) => [p.product.name, p.units])).toEqual([['Panes de hamburguesa', 16], ['Medallón de carne', 16], ['Papas fritas (bolsa)', 2]]);
    expect(await applySales(o, '2026-12-09', prev)).toMatchObject({ applied: 3 });
    expect(await outletStockOf(confi.id, papas.id)).toBe(3);
    expect(await applySales(o, '2026-12-09', prev)).toMatchObject({ applied: 0, repeated: 3 });
    // Volver a un solo producto deja el vínculo simple.
    await setArticleComponents(confi.id, '7', 'Hamburguesa completa', [{ productId: pan.id, qty: 1 }]);
    expect((await db.outlets.get(confi.id))!.maxirestLinks!['7']).toMatchObject({ productId: pan.id, factor: 1 });
    expect((await db.outlets.get(confi.id))!.maxirestLinks!['7'].components).toBeUndefined();
  });
});
