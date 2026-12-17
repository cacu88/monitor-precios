import { expect, test, type Page } from '@playwright/test';
import { ADMIN_PASSWORD } from './data';

async function login(page: Page, password = ADMIN_PASSWORD) {
  await page.goto('/admin/login');
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

test('login: wrong password is refused, the right one opens the admin', async ({ page }) => {
  await login(page, 'not-the-password');
  await expect(page.getByRole('alert')).toHaveText('Contraseña incorrecta.');
  await login(page);
  await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible();
  await page.getByRole('button', { name: 'Salir' }).click();
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/login$/);
});

test('Telegram alerts: choose the stores; none is refused', async ({ page }) => {
  await login(page);
  const box = page.getByTestId('alert-stores');
  await expect(box).toContainText('todas las tiendas');
  await box.locator('summary').click();
  for (const name of ['Disco', 'Devoto', 'Geant']) await box.getByLabel(name).uncheck();
  await box.getByRole('button', { name: 'Guardar avisos' }).click();
  await expect(page.getByRole('status')).toHaveText('Avisos guardados.');
  await expect(box.locator('summary')).toHaveText('Avisos de Telegram: El Dorado, El Revoltijo');

  await box.locator('summary').click();
  for (const name of ['El Dorado', 'El Revoltijo']) await box.getByLabel(name).uncheck();
  await box.getByRole('button', { name: 'Guardar avisos' }).click();
  await expect(page.getByRole('alert')).toHaveText('Elegí al menos una tienda.');
  await expect(box.locator('summary')).toContainText('El Dorado, El Revoltijo');
});

test('add a store to a product with search and preview (fake El Revoltijo)', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: /Arroz Blue Patna 1 kg/ }).click();
  await expect(page.getByTestId('listing')).toHaveCount(1);

  await page.getByRole('combobox').selectOption('revoltijo');
  await page.getByPlaceholder('Buscar por nombre').fill('arroz');
  await page.getByRole('button', { name: 'Buscar' }).click();
  const hit = page.locator('[data-results] li').filter({ hasText: 'ARROZ COOPAR BLUE PATNA 1/2 KG.' });
  await hit.getByRole('button', { name: 'Usar' }).click();

  const preview = page.locator('[data-preview]');
  await expect(preview).toContainText('ARROZ COOPAR BLUE PATNA 1/2 KG.');
  await expect(preview).toContainText('$ 28 · hay stock');
  await expect(page.getByLabel('Producto en la tienda')).toHaveValue('23407');

  await page.getByRole('button', { name: 'Agregar' }).click();
  const added = page.getByTestId('listing').filter({ hasText: 'El Revoltijo' });
  await expect(added).toContainText('23407');
  await expect(added.getByRole('link', { name: 'El Revoltijo' })).toHaveAttribute('href', /^https:\/\/www\.elrevoltijo\.com\.uy\/producto\//);
});

test('find a Disco product by name; the preview fills the missing barcode', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: /Arroz Blue Patna 5 kg/ }).click();
  await page.getByRole('combobox').selectOption('disco');
  await expect(page.getByRole('combobox').locator('option:checked')).toHaveText('Disco'); // not the hint text
  await page.getByRole('button', { name: 'Agregar' }).click(); // nothing picked yet
  await expect(page.getByRole('alert')).toContainText('tocá "Usar"');
  await page.getByRole('combobox').selectOption('disco');
  await page.getByPlaceholder('Buscar por nombre').fill('arroz patna 5kg');
  await page.getByRole('button', { name: 'Buscar' }).click();
  const hit = page.locator('[data-results] li').filter({ hasText: 'Arroz parboiled blue patna 5 kg' });
  await expect(hit).toContainText('también en Devoto');
  await hit.getByRole('button', { name: 'Usar' }).click();

  const preview = page.locator('[data-preview]');
  await expect(preview).toContainText('Arroz parboiled BLUE PATNA 5 kg');
  await expect(preview).toContainText('Código de barras: 7730114000575');
  await page.getByRole('button', { name: 'Agregar' }).click();
  await expect(page.getByTestId('listing').filter({ hasText: 'Disco' })).toContainText('arroz-parboiled-blue-patna-5-kg/379159');
  await expect(page.getByLabel('Código de barras')).toHaveValue('7730114000575');
});

test('"check this product now" skips what already has today\'s price', async ({ page }) => {
  // Uses the yerba (both stores ok today) so the dashboard test keeps the arroz error it expects.
  await login(page);
  await page.getByRole('link', { name: /Yerba Canarias 1 kg/ }).click();
  await page.getByRole('button', { name: 'Revisar este producto ahora' }).click();
  await expect(page.getByRole('status')).toHaveText('Nada para revisar: 2 ya tenían precio de hoy.');
});

test('one-step new product: search once, stores fill in, size guard, create', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: '+ Nuevo producto' }).click();
  await page.getByLabel('Buscar producto').fill('green chef 1kg');
  await page.getByRole('button', { name: 'Buscar' }).click();
  const choice = page.locator('#choices li').filter({ hasText: 'Arroz patna green chef 1 kg' });
  await expect(choice).toContainText('En Disco, Devoto');
  await choice.getByRole('button', { name: 'Elegir' }).click();

  const row = (s: string) => page.locator(`[data-row=${s}]`);
  await expect(page.getByLabel('Nombre')).toHaveValue('Arroz patna green chef 1 kg');
  await expect(row('disco')).toContainText('Arroz patna GREEN CHEF 1 kg');
  await expect(row('disco').getByRole('checkbox')).toBeChecked();
  await expect(row('devoto').getByRole('checkbox')).toBeChecked();
  await expect(page.getByLabel('Código de barras')).toHaveValue('7730114400016'); // from the store page
  await expect(row('geant')).toContainText('No lo encontré');
  await expect(row('eldorado')).toContainText('No lo encontré'); // fake El Dorado has nothing: doesn't block
  // El Revoltijo only has the 1/2 kg: offered in the list, never picked for a 1 kg product.
  await expect(row('revoltijo').getByRole('combobox')).toHaveValue('');
  await expect(row('revoltijo').getByRole('checkbox')).not.toBeChecked();

  await page.getByLabel('Avisame si llega a ($)').fill('55');
  await page.getByRole('button', { name: 'Crear producto' }).click();
  await expect(page).toHaveURL(/\/admin\/producto\/\d+/);
  await expect(page.getByTestId('listing')).toHaveCount(2);
  await expect(page.getByTestId('listing').filter({ hasText: 'Disco' })).toContainText('arroz-patna-green-chef-1-kg/521120');

  // Creating it again warns about the duplicate (does not block).
  await page.goto('/admin/nuevo');
  await page.getByLabel('Buscar producto').fill('green chef 1kg');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.locator('#choices li').filter({ hasText: 'Arroz patna green chef 1 kg' }).getByRole('button', { name: 'Elegir' }).click();
  await expect(page.locator('#similar')).toContainText('Arroz patna green chef 1 kg');
});

test("the owner's stores and list are the same on another device; visitors don't see them", async ({ browser }) => {
  const [pc, phone, visitor] = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext()]);
  const a = await pc.newPage();
  await login(a);
  await expect(a.getByRole('heading', { name: 'Productos' })).toBeVisible();
  await a.goto('/lista');
  await a.getByLabel('Cantidad de Yerba Canarias 1 kg').fill('3');
  await a.getByRole('button', { name: 'Calcular' }).click();
  await expect(a.getByTestId('split')).toContainText('3 × Yerba Canarias 1 kg');

  const b = await phone.newPage();
  await login(b);
  await expect(b.getByRole('heading', { name: 'Productos' })).toBeVisible();
  await b.goto('/lista');
  await expect(b.getByTestId('split')).toContainText('3 × Yerba Canarias 1 kg');
  await expect(b.getByText('es la misma en todos los dispositivos')).toBeVisible();

  const c = await visitor.newPage();
  await c.goto('/lista');
  await expect(c.getByTestId('basket')).toContainText('Todavía no pusiste nada');
  await expect(c.getByText('guardada en este navegador')).toBeVisible();
  await Promise.all([pc.close(), phone.close(), visitor.close()]);
});
