import { expect, test } from '@playwright/test';

// 4 rows: the 3 seeded + the one admin.spec creates with the one-step page (checked right away).
test('the public dashboard loads and a product shows its chart', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Mi precio contra el más barato' })).toBeVisible();
  const rows = page.getByTestId('product-row');
  await expect(rows).toHaveCount(4);

  const yerba = rows.filter({ hasText: 'Yerba Canarias' });
  await expect(yerba).toContainText('$ 195'); // El Dorado's new price
  await expect(yerba).toContainText('El Dorado');
  await expect(yerba).toContainText('+2,6 % sobre el más barato');
  await expect(rows.filter({ hasText: 'Arroz Blue Patna 1 kg' })).toContainText('1 con error');

  await yerba.getByRole('link', { name: 'Yerba Canarias 1 kg' }).click();
  await expect(page.getByRole('heading', { name: 'Yerba Canarias 1 kg' })).toBeVisible();
  await expect(page.getByRole('img', { name: /Precio por tienda/ })).toBeVisible();
  await expect(page.getByTestId('store-row')).toHaveCount(2);
  await expect(page.getByTestId('store-row').filter({ hasText: 'El Dorado' })).toContainText('más barato');
});

test('admin pages are closed without a session', async ({ page }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/login$/);
});
