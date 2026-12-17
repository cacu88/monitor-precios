import type { QueuedAlert } from './alert-run';

/** Made-up alerts: the landing's example message and `bun run telegram:test` use the same ones. */
export function sampleAlerts(today: string): QueuedAlert[] {
  const base = { productId: 1, productName: 'Arroz Blue Patna 1 kg', myPriceCents: 6500, myCurrency: 'UYU' as const, checkedOn: today };
  return [
    { ...base, id: 1, listingId: 1, store: 'revoltijo', type: 'below_my_price', priceCents: 5200, previousCents: 6800 },
    { ...base, id: 2, listingId: 2, store: 'devoto', type: 'price_drop', priceCents: 5900, previousCents: 6600, dropPct: 10.6 },
    { ...base, productId: 2, productName: 'Café Chaná molido 250 g', myPriceCents: 40000, id: 3, listingId: 3, store: 'eldorado', type: 'out_of_stock' },
  ];
}
