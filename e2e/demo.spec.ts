import { expect, test } from '@playwright/test';

// 4 rows: the 3 seeded + the one admin.spec creates with the one-step page (checked right away).
test('the public dashboard loads and a product shows its chart', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '¿Dónde está más barato hoy?' })).toBeVisible();
  const rows = page.getByTestId('product-row');
  await expect(rows).toHaveCount(4);

  const yerba = rows.filter({ hasText: 'Yerba Canarias' });
  await expect(yerba).toContainText('$ 195'); // El Dorado's new price
  await expect(yerba).toContainText('El Dorado');
  await expect(yerba).toContainText('en tu objetivo ($ 5 abajo)'); // target $ 200
  await expect(yerba.getByTestId('unit-price')).toHaveText('$ 195/kg');
  await expect(rows.filter({ hasText: 'Arroz Blue Patna 1 kg' })).toContainText('1 con error');

  await yerba.getByRole('link', { name: 'Yerba Canarias 1 kg' }).click();
  await expect(page.getByRole('heading', { name: 'Yerba Canarias 1 kg' })).toBeVisible();
  await expect(page.getByRole('img', { name: /Precio por tienda/ })).toBeVisible();
  await expect(page.getByTestId('store-row')).toHaveCount(2);
  await expect(page.getByTestId('store-row').filter({ hasText: 'El Dorado' })).toContainText('más barato');
});

test('my stores and my shopping list (per visitor, in cookies)', async ({ page }) => {
  await page.goto('/');
  // Only Disco: the yerba's cheapest becomes Disco's price.
  await page.getByTestId('my-stores').locator('summary').click();
  for (const s of ['Devoto', 'Geant', 'El Dorado', 'El Revoltijo']) await page.getByTestId('my-stores').getByLabel(s).uncheck();
  await page.getByTestId('my-stores').getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByTestId('my-stores')).toContainText('Mis tiendas: Disco');
  const yerba = page.getByTestId('product-row').filter({ hasText: 'Yerba Canarias' });
  await expect(yerba).not.toContainText('El Dorado');

  // Back to all stores, then a list.
  await page.getByTestId('my-stores').locator('summary').click();
  for (const s of ['Devoto', 'Geant', 'El Dorado', 'El Revoltijo']) await page.getByTestId('my-stores').getByLabel(s).check();
  await page.getByTestId('my-stores').getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByTestId('my-stores')).toContainText('Mis tiendas: todas');

  await page.getByRole('link', { name: /Mi lista/ }).click();
  await expect(page.getByTestId('basket')).toContainText('Todavía no pusiste nada');
  await page.getByLabel('Cantidad de Yerba Canarias 1 kg').fill('2');
  await page.getByRole('button', { name: 'Calcular' }).click();
  await expect(page.getByTestId('split')).toContainText('$ 390'); // 2 × $ 195 at El Dorado
  await expect(page.getByTestId('split')).toContainText('2 × Yerba Canarias 1 kg');
  await expect(page.getByTestId('store-totals')).toContainText('El Dorado');
  await expect(page.getByRole('link', { name: 'Mi lista (1)' })).toHaveCount(0); // only on the dashboard
  await page.goto('/');
  await expect(page.getByRole('link', { name: '🛒 Mi lista (1)' })).toBeVisible();
  await page.goto('/lista');
  await page.getByRole('button', { name: 'Vaciar' }).click();
  await expect(page.getByTestId('basket')).toContainText('Todavía no pusiste nada');
});

test('/preferencias: odd input never errors or redirects away; pages that read cookies are not cacheable', async ({ request, baseURL }) => {
  const origin = { Origin: baseURL! };
  const odd = await request.post('/preferencias', { form: { kind: 'stores', back: 'toString', store: 'disco' }, headers: origin, maxRedirects: 0 });
  expect(odd.status()).toBe(303);
  expect(odd.headers().location).toBe('/');
  const external = await request.post('/preferencias', { form: { kind: 'list', back: 'https://evil.example', qty_1: '2' }, headers: origin, maxRedirects: 0 });
  expect(external.headers().location).toBe('/');
  const json = await request.post('/preferencias', { data: { kind: 'stores' }, headers: origin, maxRedirects: 0 });
  expect([400, 403, 415]).toContain(json.status());
  for (const path of ['/', '/lista']) expect((await request.get(path)).headers()['cache-control']).toBe('private, no-store');
});

test('admin pages are closed without a session', async ({ page }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/login$/);
});
