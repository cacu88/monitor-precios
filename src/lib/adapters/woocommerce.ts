import { z } from 'zod';
import { minorUnitsToCents, toCurrency } from '../money';
import { ParseError, type Extracted } from '../types';

const Prices = z.object({ price: z.string(), regular_price: z.unknown().optional(), currency_code: z.string(), currency_minor_unit: z.number() });
const Product = z.object({ id: z.number(), name: z.string(), prices: Prices, is_in_stock: z.boolean(), permalink: z.string().nullish() });

export function wooProductUrl(origin: string, id: number): string {
  return `${origin}/wp-json/wc/store/v1/products/${id}`;
}

export function wooSearchUrl(origin: string, term: string, perPage = 10): string {
  return `${origin}/wp-json/wc/store/v1/products?search=${encodeURIComponent(term)}&per_page=${perPage}`;
}

/** Accepts the single-product response or a list (search); picks the product by id. */
export function parseWooProduct(json: unknown, id: number): Extracted {
  const list = Array.isArray(json) ? json : [json];
  const raw = list.find((p) => p && typeof p === 'object' && (p as { id?: unknown }).id === id);
  if (!raw) throw new ParseError(`product ${id} not in response`);
  const p = Product.safeParse(raw);
  if (!p.success) throw new ParseError('unexpected WooCommerce response shape');
  const priceCents = minorUnitsToCents(p.data.prices.price, p.data.prices.currency_minor_unit);
  let regular: number | null = null; // a bad regular price never costs the real one
  try {
    const raw = p.data.prices.regular_price;
    if ((typeof raw === 'string' && raw) || typeof raw === 'number') regular = minorUnitsToCents(raw, p.data.prices.currency_minor_unit);
  } catch {}
  return {
    priceCents,
    regularCents: regular != null && regular > priceCents ? regular : null, // on sale: regular_price above price
    currency: toCurrency(p.data.prices.currency_code),
    stock: p.data.is_in_stock ? 'in' : 'out',
    name: p.data.name,
    gtin: null, // El Revoltijo exposes no barcode
    url: p.data.permalink ?? undefined,
  };
}
