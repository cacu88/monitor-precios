export type Currency = 'UYU' | 'USD';
export type Stock = 'in' | 'out' | 'unknown';
export type AdapterId = 'jsonld' | 'vtex' | 'woocommerce';

/** What an adapter reads from one product response. Money is always integer cents. */
export type Extracted = {
  priceCents: number;
  currency: Currency;
  stock: Stock;
  name?: string;
  gtin?: string | null;
  url?: string; // product page for people, when the response has one (unvalidated: see safePageUrl)
  regularCents?: number | null; // the usual price, when the store says this one is an offer (higher than priceCents)
};

export type ErrorKind =
  | 'blocked' // 403/429/challenge page: the store refused us
  | 'robots' // robots.txt disallows the URL
  | 'not_found' // 404, or the product is not in the API response
  | 'http' // other non-2xx
  | 'timeout'
  | 'network'
  | 'unsafe_url' // SSRF guard rejected it
  | 'parse'; // response had no usable price

export type CheckResult =
  | ({ ok: true; adapter: AdapterId } & Extracted)
  | { ok: false; adapter: AdapterId; error: ErrorKind; detail?: string };

/** Thrown by adapters when a response has no usable price. */
export class ParseError extends Error {}
