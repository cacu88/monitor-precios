import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDb, type Db } from '../src/db';
import { products } from '../src/db/schema';
import { InputError } from '../src/lib/admin';
import { toCsv } from '../src/lib/export';
import { applyImport, decodeCsv, loadPlan, parseCsv, planHash, readRows } from '../src/lib/import';

let dir: string;
let db: Db;
let close: () => void;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'monitor-precios-import-'));
  const created = createDb(`file:${join(dir, 'test.db')}`);
  db = created.db;
  close = () => created.client.close();
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  await db.insert(products).values([
    { name: 'Yerba Canarias 1 kg', ean: '7730241003654', myPriceCents: 20000 },
    { name: 'Azúcar Bella Unión 1 kg' },
  ]);
});
afterEach(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

/** Preview, then confirm what was shown. */
const confirm = async (csv: string, createMissing: boolean) => applyImport(db, csv, createMissing, planHash(await loadPlan(db, csv)));
const all = () => db.select().from(products).orderBy(asc(products.id));

describe('reading the file', () => {
  test('separators, quotes, BOM and blank lines', () => {
    expect(parseCsv('\uFEFFa;b\r\n"x;y";"say ""z"""\r\n\r\n')).toEqual([['a', 'b'], ['x;y', 'say "z"']]);
    expect(parseCsv('a,b\n1,"2,5"')).toEqual([['a', 'b'], ['1', '2,5']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  test('Windows-1252 from Excel', () => {
    expect(decodeCsv(new Uint8Array([0x41, 0x7a, 0xfa, 0x63]).buffer)).toBe('Azúc');
  });

  test('needs a name and a price column', () => {
    expect(() => readRows('Nombre;Stock\nYerba;1')).toThrow(InputError);
    expect(() => readRows('')).toThrow(InputError);
    expect(() => readRows('Nombre;Precio')).toThrow(InputError);
  });

  test('takes our own export back', () => {
    const csv = toCsv([['Producto', 'Código', 'Mi precio'], ['-Raro', { code: '0012345678905' }, 109.9]], 'local');
    expect(readRows(csv)).toEqual([{ line: 2, name: '-Raro', ean: '0012345678905', price: '109,9' }]);
  });
});

test('plan: updates by barcode or name, and says why a row is left out', async () => {
  const plan = await loadPlan(db, [
    'Nombre;Código;Precio',
    'Otro nombre;7730241003654;219,90',
    'azucar bella union 1 kg;;65',
    'Yerba Canarias 1 kg;;230',
    'Arroz nuevo 1 kg;;54',
    'Fideos;7,73E+12;40',
    'Aceite;;12.50',
    'Sal;;',
  ].join('\n'));
  expect(plan.map((a) => a.type)).toEqual(['update', 'update', 'skip', 'create', 'skip', 'skip', 'create']);
  expect(await all()).toHaveLength(2); // planning writes nothing
});

test('apply: new products only when asked; nothing is erased', async () => {
  const csv = 'Nombre;Precio\nYerba Canarias 1 kg;\nAzúcar Bella Unión 1 kg;65\nArroz nuevo 1 kg;54';
  expect(await confirm(csv, false)).toEqual({ updated: 1, created: 0 });
  expect((await all()).map((p) => p.myPriceCents)).toEqual([20000, 6500]);
  expect(await confirm(csv, true)).toEqual({ updated: 0, created: 1 });
  expect((await all())[2]).toMatchObject({ name: 'Arroz nuevo 1 kg', myPriceCents: 5400, kind: 'Arroz' });
});

test('a price changed after the preview is not overwritten', async () => {
  const csv = 'Nombre;Precio\nYerba Canarias 1 kg;220';
  const shown = planHash(await loadPlan(db, csv));
  await db.update(products).set({ myPriceCents: 25000 });
  expect(await applyImport(db, csv, false, shown)).toBeNull();
  expect((await all())[0].myPriceCents).toBe(25000);
});

test('a barcode an update assigns cannot be used again by a later row', async () => {
  const plan = await loadPlan(db, 'Nombre;Código;Precio\nAzúcar Bella Unión 1 kg;7730114000117;65\nOtro;7730114000117;70');
  expect(plan.map((a) => a.type)).toEqual(['update', 'skip']);
});

test('a row without price does not block a later one for the same product', async () => {
  const plan = await loadPlan(db, 'Nombre;Precio\nAzúcar Bella Unión 1 kg;\nAzúcar Bella Unión 1 kg;65');
  expect(plan.map((a) => a.type)).toEqual(['skip', 'update']);
});

test('an unclosed quote is an error, not a shorter file', () => {
  expect(() => readRows('Nombre;Precio;Nota\nYerba;220;"nota\nAzúcar;65;')).toThrow(InputError);
});

test('separators inside quotes do not count', () => {
  expect(readRows('Nombre,Precio,"Nota; interna; proveedor; lote"\nYerba,220,x')[0]).toMatchObject({ name: 'Yerba', price: '220' });
});

test('reports the line of the file, blank lines included', () => {
  expect(readRows('Nombre;Precio\n\nYerba;mal')[0].line).toBe(3);
});
