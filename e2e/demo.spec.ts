import { expect, test } from '@playwright/test';

// 4 rows: the 3 seeded + the one admin.spec creates with the one-step page (checked right away).
test('the public dashboard loads and a product shows its chart', async ({ page }) => {
  await page.goto('/productos');
  await expect(page.getByRole('heading', { name: '¿Dónde está más barato hoy?' })).toBeVisible();
  const rows = page.getByTestId('product-row');
  await expect(rows).toHaveCount(4);

  const yerba = rows.filter({ hasText: 'Yerba Canarias' });
  await expect(yerba).toContainText('$ 195'); // El Dorado's new price
  await expect(yerba).toContainText('El Dorado');
  await expect(yerba).toContainText('en tu objetivo ($ 5 abajo)'); // target $ 200
  await expect(yerba.getByTestId('unit-price')).toHaveText('$ 195/kg en El Dorado');
  await expect(yerba.locator('[data-cheapest]')).toHaveAttribute('data-store', 'eldorado'); // one column per store
  await expect(rows.filter({ hasText: 'Arroz Blue Patna 1 kg' })).toContainText('⚠ error');
  const arroz = page.getByTestId('kind-group').filter({ hasText: 'Arroz · ' });
  await expect(arroz.getByTestId('product-row')).toHaveCount(3); // the 2 seeded presentations + the one admin.spec creates
  await expect(page.getByTestId('category')).toHaveText(['Almacén']); // arroz and yerba: one aisle
  await expect(rows.filter({ hasText: 'Yerba Canarias' }).locator('[data-store="eldorado"]').getByTestId('offer')).toHaveText('oferta · antes $ 210');
  await page.getByLabel('Buscar un producto').fill('yerba');
  await expect(page.getByTestId('product-row').filter({ visible: true })).toHaveCount(1);
  await page.getByLabel('Buscar un producto').fill('');

  await yerba.getByRole('link', { name: 'Yerba Canarias 1 kg' }).click();
  await expect(page.getByRole('heading', { name: 'Yerba Canarias 1 kg' })).toBeVisible();
  await expect(page.getByRole('img', { name: /Precio por tienda/ })).toBeVisible();
  await expect(page.getByTestId('store-row')).toHaveCount(2);
  await expect(page.getByTestId('store-row').filter({ hasText: 'El Dorado' })).toContainText('más barato');
});

test('my stores (per visitor, in cookies)', async ({ page }) => {
  await page.goto('/productos');
  // Only Disco: the yerba's cheapest becomes Disco's price.
  const box = page.getByTestId('my-stores');
  await box.locator('summary').click();
  for (const s of ['Devoto', 'Geant', 'El Dorado', 'El Revoltijo']) await box.getByLabel(s).uncheck();
  await box.getByRole('button', { name: 'Guardar' }).click();
  await expect(page).toHaveURL(/\/productos$/);
  await expect(box).toContainText('Mis tiendas: Disco');
  await expect(page.locator('[data-testid="store-col"][data-mine]')).toHaveText(['Discomi tienda']);
  // The comparison still shows every store: El Dorado is still the cheapest overall.
  const yerba = page.getByTestId('product-row').filter({ hasText: 'Yerba Canarias' });
  await expect(yerba.locator('[data-cheapest]')).toHaveAttribute('data-store', 'eldorado');

  // Only El Dorado: noting down offers just what El Dorado sells.
  await box.locator('summary').click();
  await box.getByLabel('Disco').uncheck();
  await box.getByLabel('El Dorado').check();
  await box.getByRole('button', { name: 'Guardar' }).click();
  await page.goto('/');
  await page.getByText('+ Anotar un producto').click();
  await expect(page.getByRole('button', { name: 'Anotar Yerba Canarias 1 kg' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Anotar Arroz/ })).toHaveCount(0); // Disco only, or no store
  await expect(page.getByTestId('not-here')).toContainText('no se venden en tus tiendas');
});

test('the notebook: add, quantity, cross out, remove; it survives a reload', async ({ page }) => {
  await page.goto('/lista'); // the old address
  await expect(page).toHaveURL(/\/$/);
  const sheet = page.getByTestId('notebook');
  await expect(sheet).toContainText('Todavía no hay nada anotado');

  await sheet.getByText('+ Anotar un producto').click();
  const search = sheet.getByLabel('Buscar un producto para anotar');
  await search.fill('zzz');
  await expect(sheet.getByText('No está entre los productos cargados.')).toBeVisible();
  await search.fill('canarias');
  await search.press('Enter');
  const yerba = sheet.getByTestId('list-item').filter({ hasText: 'Yerba Canarias' });
  await expect(yerba).toContainText('$ 195');
  await expect(sheet.getByTestId('store-group').filter({ hasText: 'Comprar en El Dorado' })).toContainText('Yerba');
  await expect(sheet.getByTestId('where')).toContainText('todo en El Dorado');

  await yerba.locator('summary').click();
  const more = yerba.getByRole('button', { name: /Uno más/ });
  await more.click();
  await more.click(); // quick taps: none is lost
  await expect(yerba).toContainText('3 × Yerba Canarias 1 kg');
  await expect(page.getByTestId('total')).toContainText('$ 585');
  await expect(more).toBeVisible(); // the row stays open
  await expect(more).toBeFocused();

  const tick = yerba.getByRole('button', { name: /Tachar/ });
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/preferencias')), tick.click()]);
  await expect(tick).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Sacar lo tachado' })).toBeVisible();
  await page.reload();
  await expect(tick).toHaveAttribute('aria-pressed', 'true');
  // A second tap un-crosses it (the faded row must not cover the box), and it stays that way.
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/preferencias')), tick.click()]);
  await expect(tick).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Sacar lo tachado' })).toHaveCount(0);
  await page.reload();
  await expect(tick).toHaveAttribute('aria-pressed', 'false');
  await tick.click();
  await page.getByRole('button', { name: 'Sacar lo tachado' }).click();
  await expect(sheet).toContainText('Todavía no hay nada anotado');
});

test('the notebook: example list, empty it with confirmation; works without JavaScript', async ({ page, browser, baseURL }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Probar con una lista de ejemplo' }).click();
  await expect(page.getByTestId('list-item').first()).toBeVisible();
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: 'Vaciar lista' }).click();
  await expect(page.getByTestId('list-item').first()).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Vaciar lista' }).click();
  await expect(page.getByTestId('notebook')).toContainText('Todavía no hay nada anotado');

  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const plain = await context.newPage();
  await plain.goto('/');
  await plain.getByText('+ Anotar un producto').click();
  await plain.getByRole('button', { name: 'Anotar Yerba Canarias 1 kg' }).click();
  await plain.getByRole('button', { name: 'Tachar Yerba Canarias 1 kg' }).click();
  await expect(plain.getByTestId('list-item')).toHaveAttribute('data-done', '');
  await context.close();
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
  const op = await request.post('/preferencias', { form: { kind: 'item', op: 'drop:1' }, headers: origin, maxRedirects: 0 });
  expect(op.status()).toBe(400);
  for (const path of ['/', '/productos']) expect((await request.get(path)).headers()['cache-control']).toBe('private, no-store');
});

test('admin pages are closed without a session', async ({ page }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/login$/);
});

test('"Buscar ahorros" proposes a cheaper one of the same type; skip, undo, accept', async ({ page }) => {
  await page.goto('/');
  await page.getByText('+ Anotar un producto').click();
  await page.getByRole('button', { name: 'Anotar Arroz patna green chef 1 kg' }).click();
  await expect(page.getByTestId('list-item')).toContainText('Arroz patna green chef 1 kg');
  const box = page.getByTestId('swaps');
  await expect(box.locator('summary')).toContainText('1 cambio · hasta $ 249'); // 309 → 60 a kilo
  await box.locator('summary').click();
  const swap = box.getByTestId('swap');
  await expect(swap).toContainText(/green chef 1 kg.*por Arroz Blue Patna 1 kg−\$ 249 \(−81 %\)/);
  await swap.getByRole('button', { name: 'No me propongas Arroz Blue Patna 1 kg' }).click();
  await expect(page.getByTestId('swaps')).toHaveAttribute('open', ''); // comes back open
  await expect(page.getByTestId('swaps').locator('summary')).toContainText('nada para cambiar');
  await page.getByRole('button', { name: 'Volver a proponer todo' }).click();
  await page.getByTestId('swap').getByRole('button', { name: 'Cambiar', exact: true }).click();
  await expect(page.getByTestId('list-item')).toHaveText([/Arroz Blue Patna 1 kg/]);
  await expect(page.getByTestId('swaps').locator('summary')).toContainText('nada para cambiar');
});

test('downloads the comparison and one product history as CSV', async ({ page, request }) => {
  await page.goto('/productos');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Comparación de hoy' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^comparacion-\d{4}-\d{2}-\d{2}\.csv$/);

  const all = await (await request.get('/exportar/historial.csv?formato=intl')).text();
  expect(all).toContain('Yerba Canarias 1 kg');
  expect(all).toContain('Arroz Blue Patna 1 kg');
  expect((await request.get('/exportar/historial.csv?producto=abc')).status()).toBe(400);
  expect((await request.get('/exportar/historial.csv?producto=999999')).status()).toBe(404);
});
