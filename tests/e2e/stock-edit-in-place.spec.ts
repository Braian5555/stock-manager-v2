import { expect, test } from '@playwright/test';
import { dialog, go, loadDemo } from './helpers';

test('Stock: Editar abre el producto ahí mismo, sin irse a Productos', async ({ page }) => {
  await loadDemo(page);
  await go(page, '/stock');
  const card = page.getByRole('article', { name: 'Agua mineral 500 ml' });
  await card.getByRole('button', { name: 'Editar Agua mineral 500 ml' }).click();
  await expect(dialog(page)).toContainText('Editar producto');
  await expect(page).toHaveURL(/#\/stock/);
  await expect(dialog(page).getByRole('textbox').first()).toHaveValue('Agua mineral 500 ml');
  // Guardar cierra el formulario y deja al usuario en el Stock.
  await dialog(page).getByRole('button', { name: 'Guardar' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#\/stock/);
  await expect(card).toBeVisible();
});
