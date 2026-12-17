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
