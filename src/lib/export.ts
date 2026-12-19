import { errorText, storeName, type CheckRow, type ListingRow, type ProductRow, type ProductSummary } from './dashboard';
import { categoryOf } from './categories';
import { kindOf } from './sizes';
import { STORES, type StoreId } from './stores';

// Pure: the CSV files a business takes to its spreadsheet or automation (Excel, Sheets, n8n).

/** "local": what Excel opens directly in Uruguay (";" and decimal comma). "intl": "," and decimal dot. */
export type CsvFormat = 'local' | 'intl';
/** A barcode: digits that a spreadsheet must keep as text. */
type Code = { code: string };
export type Cell = string | number | Code | null;
const code = (ean: string | null): Cell => (ean == null ? null : { code: ean });

/** A number with at most two decimals (money in units, or a percentage). */
const num = (n: number, format: CsvFormat) => {
  const s = String(Math.round(n * 100) / 100);
  return format === 'local' ? s.replace('.', ',') : s;
};

export function toCsv(rows: Cell[][], format: CsvFormat): string {
  const sep = format === 'local' ? ';' : ',';
  const cell = (v: Cell): string => {
    if (v == null) return '';
    if (typeof v === 'number') {
      const s = num(v, format);
      return s.includes(sep) ? `"${s}"` : s;
    }
    if (v != null && typeof v === 'object') {
      // Opened directly, Excel turns a long number into 7,73E+12 and drops leading zeros: ="…" keeps
      // it as text. Only for digits, so nothing else becomes a formula; "intl" stays plain for scripts.
      if (format === 'local' && /^\d+$/.test(v.code)) return `"=""${v.code}"""`;
      return cell(v.code);
    }
    // Names come from the stores' sites: a spreadsheet must never run one as a formula.
    const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[";,\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  // The BOM makes Excel read the accents.
  return '\uFEFF' + rows.map((r) => r.map(cell).join(sep) + '\r\n').join('');
}

const units = (cents: number | null | undefined) => (cents == null ? null : cents / 100);

/** One row per product: my price against the market, then each store. Only comparable prices. */
export function comparisonRows(summaries: ProductSummary[]): Cell[][] {
  const used = new Set(summaries.flatMap((s) => s.listings.map((l) => l.listing.store)));
  const stores = (Object.keys(STORES) as StoreId[]).filter((s) => used.has(s));
  const header = ['Producto', 'Código', 'Tipo', 'Pasillo', 'Moneda', 'Mi precio', 'Mínimo', 'Tienda más barata', 'Promedio', 'Máximo', 'Diferencia vs. mínimo', 'Diferencia %', 'Tiendas comparadas', ...stores.map((s) => STORES[s].name)];
  return [
    header,
    ...summaries.map((s) => {
      const p = s.product;
      const prices = s.mine.map((l) => l.lastOk!.priceCents!);
      const min = s.cheapest?.lastOk!.priceCents ?? null;
      const avg = prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : null;
      const diff = p.myPriceCents != null && min != null ? p.myPriceCents - min : null;
      const kind = kindOf(p);
      return [
        p.name, code(p.ean), kind, categoryOf(kind, p.name), p.currency,
        units(p.myPriceCents), units(min), s.cheapest?.storeName ?? null, units(avg), prices.length ? Math.max(...prices) / 100 : null,
        units(diff), diff == null ? null : (diff / min!) * 100, prices.length,
        ...stores.map((store) => units(s.mine.find((l) => l.listing.store === store)?.lastOk!.priceCents)),
      ];
    }),
  ];
}

/** One row per product, store and day (long format: ready for a pivot table). Newest first. */
export function historyRows(products: ProductRow[], listings: ListingRow[], checks: CheckRow[]): Cell[][] {
  const product = new Map(products.map((p) => [p.id, p]));
  const listing = new Map(listings.map((l) => [l.id, l]));
  const rows = checks
    .flatMap((c) => {
      const l = listing.get(c.listingId);
      const p = l && product.get(l.productId);
      return l && p ? [{ c, p, store: storeName(l.store) }] : [];
    })
    .sort((a, b) => b.c.checkedOn.localeCompare(a.c.checkedOn) || a.p.name.localeCompare(b.p.name, 'es') || a.store.localeCompare(b.store, 'es'));
  return [
    ['Fecha', 'Producto', 'Código', 'Tienda', 'Precio', 'Moneda', 'Precio normal', 'Stock', 'Error'],
    ...rows.map(({ c, p, store }) => [
      c.checkedOn, p.name, code(p.ean), store,
      c.ok ? units(c.priceCents) : null, c.ok ? c.currency : null, c.ok ? units(c.regularCents) : null,
      c.ok ? ({ in: 'en stock', out: 'sin stock', unknown: null } as const)[c.stock ?? 'unknown'] : null,
      c.ok ? null : errorText(c.error),
    ]),
  ];
}

export function csvResponse(rows: Cell[][], url: URL, filename: string): Response {
  const format: CsvFormat = url.searchParams.get('formato') === 'intl' ? 'intl' : 'local';
  return new Response(toCsv(rows, format), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
