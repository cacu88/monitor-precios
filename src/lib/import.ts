import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { products } from '../db/schema';
import { InputError, parseOwnPrice } from './admin';
import { normalizeGtin } from './gtin';
import { guessKind } from './sizes';

// The shop's own catalog from a CSV: sets "my price" on the products already followed and,
// only if asked, creates the missing ones (without stores). Never erases anything.

export const MAX_ROWS = 500;
export const MAX_BYTES = 200_000;

/** Excel saves CSV as UTF-8 or, on Windows, as Windows-1252. */
export function decodeCsv(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The separator the first non-blank record uses most, not counting what is inside quotes. */
function separatorOf(t: string): string {
  const count: Record<string, number> = { ';': 0, '\t': 0, ',': 0 };
  let quoted = false;
  let text = false;
  for (const c of t) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) {
      if (text) break;
    } else if (!quoted && c in count) count[c]++;
    text ||= c.trim() !== '';
  }
  return Object.keys(count).reduce((best, s) => (count[s] > count[best] ? s : best));
}

/** Records with the line of the file each one starts on. Quoted fields and doubled quotes. */
function parseRecords(text: string): { line: number; cells: string[] }[] {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const sep = separatorOf(t);
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (t[i + 1] === '"') cell += t[++i];
      else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      cells.push(cell);
      cell = '';
    } else if (c === '\n') {
      rows.push({ line: start, cells: [...cells, cell] });
      cells = [];
      cell = '';
      start = line;
    } else cell += c;
  }
  // Without this, everything after a stray quote would silently become one cell.
  if (quoted) throw new InputError(`Hay unas comillas sin cerrar (desde la fila ${start})`);
  if (cell || cells.length) rows.push({ line: start, cells: [...cells, cell] });
  return rows.filter((r) => r.cells.some((v) => v.trim()));
}

export const parseCsv = (text: string): string[][] => parseRecords(text).map((r) => r.cells);

const HEADERS = { name: ['nombre', 'producto'], ean: ['codigo', 'codigo de barras', 'ean'], price: ['mi precio', 'precio'] };
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Undoes what our own export adds: ="0012…" for barcodes, ' before a text that looks like a formula. */
const unwrap = (v: string) => v.trim().replace(/^="(.*)"$/, '$1').replace(/^'(?=[=+\-@])/, '');

export type ImportRow = { line: number; name: string; ean: string; price: string };

export function readRows(text: string): ImportRow[] {
  if (text.replaceAll('\r\n', '\n').length > MAX_BYTES) throw new InputError('El archivo es demasiado grande');
  const [first, ...body] = parseRecords(text);
  const header = first?.cells;
  if (!header) throw new InputError('El archivo está vacío');
  const names = header.map(fold);
  const col = (k: keyof typeof HEADERS) => names.findIndex((n) => HEADERS[k].includes(n));
  const [n, e, p] = [col('name'), col('ean'), col('price')];
  if (n < 0 || p < 0) throw new InputError('La primera fila tiene que nombrar las columnas: Nombre (o Producto), Código (opcional) y Precio (o Mi precio)');
  if (!body.length) throw new InputError('El archivo no tiene productos');
  if (body.length > MAX_ROWS) throw new InputError(`Como máximo ${MAX_ROWS} productos por vez`);
  return body.map(({ line, cells: r }) => ({ line, name: unwrap(r[n] ?? ''), ean: unwrap(r[e] ?? ''), price: (r[p] ?? '').trim() }));
}

type Existing = { id: number; name: string; ean: string | null; myPriceCents: number | null; currency: string };

export type Action =
  | { type: 'update'; line: number; id: number; name: string; from: number | null; to: number; ean: string | null }
  | { type: 'create'; line: number; name: string; ean: string | null; to: number | null }
  | { type: 'skip'; line: number; name: string; reason: string };

/** What each row would do. Pure. A barcode decides; without a match, the exact name (case and accents aside). */
export function planImport(rows: ImportRow[], existing: Existing[]): Action[] {
  const byEan = new Map(existing.filter((p) => p.ean).map((p) => [p.ean!, p]));
  const byName = new Map<string, Existing[]>();
  for (const p of existing) byName.set(fold(p.name), [...(byName.get(fold(p.name)) ?? []), p]);
  const seen = new Set<string>(); // products, barcodes and names already taken by an earlier row
  return rows.map((r): Action => {
    const skip = (reason: string): Action => ({ type: 'skip', line: r.line, name: r.name, reason });
    const ean = r.ean ? normalizeGtin(r.ean) : null;
    if (r.ean && !ean) return skip('código de barras inválido (revisá que la planilla no lo haya convertido en 7,7E+12)');
    let to: number | null;
    try {
      to = parseOwnPrice(r.price);
    } catch (e) {
      return skip((e as Error).message);
    }
    let found = ean ? byEan.get(ean) : undefined;
    if (!found) {
      const same = byName.get(fold(r.name)) ?? [];
      if (same.length > 1) return skip('hay más de un producto con ese nombre: agregá el código de barras');
      found = same[0];
      if (found?.ean && ean && found.ean !== ean) return skip('ese nombre ya existe con otro código de barras');
    }
    const keys = [...(found ? [`id ${found.id}`] : [`name ${fold(r.name)}`]), ...(ean ? [`ean ${ean}`] : [])];
    const take = (a: Action): Action => {
      if (keys.some((k) => seen.has(k))) return skip('repetido en el archivo');
      keys.forEach((k) => seen.add(k));
      return a;
    };
    if (!found) {
      if (r.name.length < 2 || r.name.length > 120) return skip('nombre vacío, muy corto o muy largo');
      return take({ type: 'create', line: r.line, name: r.name, ean, to });
    }
    if (to == null) return skip('sin precio: no se cambia');
    if (found.currency !== 'UYU') return skip('ese producto está en dólares');
    const fill = !found.ean && ean ? ean : null;
    if (to === found.myPriceCents && !fill) return skip('ya tiene ese precio');
    return take({ type: 'update', line: r.line, id: found.id, name: found.name, from: found.myPriceCents, to, ean: fill });
  });
}

export async function loadPlan(db: Db, text: string): Promise<Action[]> {
  return planImport(readRows(text), await db.select().from(products));
}

export const planHash = (plan: Action[]) => createHash('sha256').update(JSON.stringify(plan)).digest('hex');

/**
 * The plan is computed again from the file (nothing decided in the browser is trusted) and saved only
 * if it is still the one that was shown (`shown`); null = something changed, nothing was written.
 * All or nothing.
 */
export async function applyImport(db: Db, text: string, createMissing: boolean, shown: string): Promise<{ updated: number; created: number } | null> {
  const rows = readRows(text);
  return db.transaction(async (tx) => {
    const plan = planImport(rows, await tx.select().from(products));
    if (planHash(plan) !== shown) return null;
    let updated = 0;
    let created = 0;
    for (const a of plan) {
      if (a.type === 'update') {
        await tx.update(products).set({ myPriceCents: a.to, ...(a.ean && { ean: a.ean }) }).where(eq(products.id, a.id));
        updated++;
      } else if (a.type === 'create' && createMissing) {
        await tx.insert(products).values({ name: a.name, ean: a.ean, myPriceCents: a.to, kind: guessKind(a.name) || null });
        created++;
      }
    }
    return { updated, created };
  });
}
