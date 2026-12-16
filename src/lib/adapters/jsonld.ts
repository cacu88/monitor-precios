import * as cheerio from 'cheerio';
import { decimalToCents, toCurrency } from '../money';
import { normalizeGtin } from '../gtin';
import { ParseError, type Extracted, type Stock } from '../types';

export type JsonLdOptions = {
  /** Disco/Devoto/Geant say OutOfStock for everything (branch-dependent): ignore it. */
  trustAvailability: boolean;
};

type Json = Record<string, unknown>;

function* walk(node: unknown): Generator<Json> {
  if (Array.isArray(node)) for (const n of node) yield* walk(n);
  else if (node && typeof node === 'object') {
    const obj = node as Json;
    yield obj;
    if (obj['@graph']) yield* walk(obj['@graph']);
  }
}

function isType(obj: Json, type: string): boolean {
  const t = obj['@type'];
  return t === type || (Array.isArray(t) && t.includes(type));
}

export function availabilityToStock(value: unknown): Stock {
  const v = String(value ?? '');
  if (/InStock$|LimitedAvailability$|OnlineOnly$/i.test(v)) return 'in';
  if (/OutOfStock$|SoldOut$|Discontinued$/i.test(v)) return 'out';
  return 'unknown';
}

/** A price worth trying: present and not zero/negative ("0", 0 and "0.00" mean "no price"). */
function positive(v: unknown): boolean {
  if (typeof v === 'number') return v > 0;
  if (typeof v === 'string') return /[1-9]/.test(v) && !v.trim().startsWith('-');
  return false;
}

/** First usable offer: Offer object, array of offers, or AggregateOffer (lowPrice, else price, else its offers). */
function pickOffer(offers: unknown): { price: unknown; currency: unknown; availability: unknown } | null {
  for (const o of walk(offers)) {
    if (isType(o, 'AggregateOffer')) {
      const price = [o.lowPrice, o.price].find(positive);
      if (price != null) return { price, currency: o.priceCurrency, availability: o.availability };
      const inner = pickOffer(o.offers);
      if (inner) return inner;
    } else if (positive(o.price)) {
      return { price: o.price, currency: o.priceCurrency, availability: o.availability };
    }
  }
  return null;
}

export function parseJsonLdProduct(html: string, opts: JsonLdOptions): Extracted {
  const $ = cheerio.load(html);
  // cheerio decodes attributes, so Disco's type="application/ld&#x2B;json" matches too.
  const scripts = $('script[type="application/ld+json"]').toArray();
  let firstError: ParseError | null = null;
  for (const el of scripts) {
    let data: unknown;
    try {
      data = JSON.parse($(el).text());
    } catch {
      continue; // one broken block must not hide the others
    }
    for (const obj of walk(data)) {
      if (!isType(obj, 'Product')) continue;
      const offer = pickOffer(obj.offers);
      if (!offer) continue;
      try {
        return {
          priceCents: decimalToCents(offer.price as number | string),
          currency: toCurrency(offer.currency),
          stock: opts.trustAvailability ? availabilityToStock(offer.availability) : 'unknown',
          name: typeof obj.name === 'string' ? obj.name : undefined,
          gtin: normalizeGtin(obj.gtin13 ?? obj.gtin ?? obj.gtin14 ?? obj.gtin12),
        };
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        firstError ??= e; // keep looking: another block may be usable
      }
    }
  }
  throw firstError ?? new ParseError('no Product JSON-LD with a price');
}
