import { z } from 'zod';
import { decimalToCents } from '../money';
import { normalizeGtin } from '../gtin';
import { ParseError, type Extracted } from '../types';

const Offer = z.object({ Price: z.number(), AvailableQuantity: z.number() });
const Seller = z.object({ sellerId: z.string(), sellerDefault: z.boolean().optional(), commertialOffer: Offer });
const Item = z.object({ itemId: z.string(), ean: z.string().nullish(), sellers: z.array(Seller) });
const Product = z.object({ productName: z.string(), link: z.string().nullish(), items: z.array(Item) });
const SearchResponse = z.array(Product);

/** Public catalog search URL for one barcode (encodes spaces as %20: '+' gives HTTP 400). */
export function vtexEanUrl(origin: string, ean: string): string {
  return `${origin}/api/catalog_system/pub/products/search?fq=${encodeURIComponent('alternateIds_Ean:' + ean)}`;
}

/**
 * Picks the SKU whose EAN matches (never blindly items[0]) and, inside it, a seller with stock
 * and a positive price. No seller with stock → stock 'out' with the default seller's price
 * if positive, else a parse error (VTEX reports Price 0 for unavailable SKUs).
 */
export function parseVtexSearch(json: unknown, ean: string): Extracted {
  const parsed = SearchResponse.safeParse(json);
  if (!parsed.success) throw new ParseError('unexpected VTEX response shape');
  const target = normalizeGtin(ean);
  if (!target) throw new ParseError(`invalid EAN: ${ean}`); // else null === null would match SKUs without EAN
  let outOfStock: Extracted | null = null;
  let foundUnpriced = false;
  for (const product of parsed.data) {
    for (const item of product.items) {
      if (normalizeGtin(item.ean) !== target) continue;
      const base = { currency: 'UYU' as const, name: product.productName, gtin: target, url: product.link ?? undefined };
      const sellers = [...item.sellers].sort((a, b) => Number(Boolean(b.sellerDefault)) - Number(Boolean(a.sellerDefault)));
      const selling = sellers.find((s) => s.commertialOffer.AvailableQuantity > 0 && s.commertialOffer.Price > 0);
      if (selling) return { ...base, priceCents: decimalToCents(selling.commertialOffer.Price), stock: 'in' };
      const priced = sellers.find((s) => s.commertialOffer.Price > 0);
      if (priced) outOfStock ??= { ...base, priceCents: decimalToCents(priced.commertialOffer.Price), stock: 'out' };
      else foundUnpriced = true;
    }
  }
  if (outOfStock) return outOfStock;
  if (foundUnpriced) throw new ParseError('SKU found but unavailable and without price');
  throw new ParseError(`EAN ${ean} not in response`);
}

/** Public catalog search by name (robots.txt only disallows /busca/*, not /api). */
export function vtexTextSearchUrl(origin: string, term: string): string {
  return `${origin}/api/catalog_system/pub/products/search?ft=${encodeURIComponent(term)}&_from=0&_to=14`;
}

export type VtexHit = { ean: string; name: string; priceCents: number | null; inStock: boolean };

/** One hit per SKU with a valid barcode (the barcode is the listing ref for VTEX stores). */
export function parseVtexHits(json: unknown): VtexHit[] {
  const parsed = SearchResponse.safeParse(json);
  if (!parsed.success) throw new ParseError('unexpected VTEX response shape');
  const hits: VtexHit[] = [];
  const seen = new Set<string>();
  for (const product of parsed.data) {
    for (const item of product.items) {
      const ean = normalizeGtin(item.ean);
      if (!ean || seen.has(ean)) continue;
      seen.add(ean);
      const sellers = [...item.sellers].sort((a, b) => Number(Boolean(b.sellerDefault)) - Number(Boolean(a.sellerDefault)));
      const priced = sellers.find((s) => s.commertialOffer.Price > 0);
      let priceCents: number | null = null;
      try {
        priceCents = priced ? decimalToCents(priced.commertialOffer.Price) : null;
      } catch {
        /* listed without a usable price */
      }
      const inStock = sellers.some((s) => s.commertialOffer.AvailableQuantity > 0 && s.commertialOffer.Price > 0);
      hits.push({ ean, name: product.productName.slice(0, 120), priceCents, inStock });
    }
  }
  return hits;
}
