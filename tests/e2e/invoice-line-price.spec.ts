import { expect, test } from '@playwright/test';
import { dialog, go, loadDemo } from './helpers';

test('factura a mano: precio por renglón y suma de renglones', async ({ page }) => {
  await loadDemo(page);
  await go(page, '/facturas');
  await page.getByRole('button', { name: 'Nueva factura' }).click();
  const d = dialog(page);
  await d.getByRole('button', { name: 'Agregar renglón' }).click();
  await d.getByLabel('Buscar producto para agregar a la factura').fill('Harina 000');
  await d.getByRole('button', { name: 'Agregar Harina 000 a la factura' }).first().click();
  const line = d.getByRole('listitem').filter({ hasText: 'Harina 000' });
  await line.getByLabel(/^Cantidad comprada de/).fill('3');
  await line.getByLabel(/^Precio unitario de/).fill('1500');
  await expect(d.getByText(/Renglones: \$\s*4\.500/)).toBeVisible();
  // Cambiar la cantidad recalcula el total del renglón.
  await line.getByLabel(/^Cantidad comprada de/).fill('4');
  await expect(d.getByText(/Renglones: \$\s*6\.000/)).toBeVisible();
  await d.getByLabel('Proveedor').fill('Molino Precio');
  await d.getByRole('button', { name: 'Guardar y cargar al stock' }).click();
  await expect(page.getByText(/Factura guardada y cargada al stock/)).toBeVisible();
  // El precio queda guardado en el renglón.
  await expect(d.getByText(/\$\s*1\.500 c\/u/)).toBeVisible();
});
