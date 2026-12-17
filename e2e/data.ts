import { fileURLToPath } from 'node:url';

export const ADMIN_PASSWORD = 'e2e-admin-password-123';
export const E2E_DB_PATH = fileURLToPath(new URL('./.tmp/e2e.db', import.meta.url));
export const E2E_DB = `file:${E2E_DB_PATH}`;
export const PORT = 4410;
