import { describe, expect, test } from 'bun:test';
import { bestPromo, dayOptions, discountCents, promosOn, withPercent, formatDays, parseDays, parsePromoForm, PromoError, promoText, shoppingDay, weekday, type Promo } from '../src/lib/promos';

const itau: Promo = { id: 1, store: 'revoltijo', percent: 10, days: [1, 2, 3], payment: 'Itaú débito', capCents: null, until: null };

describe('days', () => {
  test('parse and say them the way people do', () => {
    expect(parseDays('3,1,2,9,x')).toEqual([1, 2, 3]);
    expect(parseDays('')).toEqual([]); // not Sunday
    expect(formatDays([1, 2, 3])).toBe('lun a mié');
    expect(formatDays([1, 3, 5])).toBe('lun, mié y vie');
    expect(formatDays([5, 6, 0])).toBe('vie a dom');
    expect(formatDays([1, 2])).toBe('lun y mar');
    expect(formatDays([0, 1, 2, 3, 4, 5, 6])).toBe('todos los días');
  });
  test('the shopping day: the next one with that weekday, today included', () => {
    expect(weekday('2026-12-17')).toBe(4); // a Thursday
    expect(shoppingDay('2026-12-17', null)).toBe('2026-12-17');
    expect(shoppingDay('2026-12-17', 4)).toBe('2026-12-17');
    expect(shoppingDay('2026-12-17', 1)).toBe('2026-12-21'); // next Monday
    expect(shoppingDay('2026-12-31', 5)).toBe('2027-01-01'); // across the year
  });
});

describe('which promo and how much', () => {
  test('only on its days, its store and until its last day (inclusive)', () => {
    expect(promosOn([itau], 'revoltijo', '2026-12-21')).toEqual([itau]); // Monday
    expect(promosOn([itau], 'revoltijo', '2026-12-17')).toEqual([]); // Thursday
    expect(promosOn([itau], 'disco', '2026-12-21')).toEqual([]);
    const sundays = { ...itau, days: [0], until: '2026-12-20' };
    expect(promosOn([sundays], 'revoltijo', '2026-12-20')).toEqual([sundays]); // its last day
    expect(promosOn([sundays], 'revoltijo', '2026-12-27')).toEqual([]);
    expect(promosOn([itau], 'revoltijo', shoppingDay('2026-12-31', 1))).toEqual([itau]); // Monday 2027-01-04
  });
  test('the one that takes the most off this purchase', () => {
    const capped20 = { ...itau, id: 2, percent: 20, capCents: 20000 };
    const open15 = { ...itau, id: 3, percent: 15 };
    expect(bestPromo([capped20, open15], 300000)).toBe(open15); // $ 450 > $ 200
    expect(bestPromo([capped20, open15], 50000)).toBe(capped20); // $ 100 > $ 75
    expect(bestPromo([capped20, open15])).toBe(capped20); // no amount: the percent
    expect(bestPromo([], 1000)).toBeNull();
  });
  test('the discount never goes over the cap', () => {
    expect(discountCents(187300, itau)).toBe(18730);
    expect(discountCents(187300, { ...itau, capCents: 10000 })).toBe(10000);
    expect(discountCents(0, itau)).toBe(0);
    expect(discountCents(5000, null)).toBe(0);
  });
  test('price with the percent; the week of days to choose from', () => {
    expect(withPercent(9900, itau)).toBe(8910);
    expect(withPercent(4999, itau)).toBe(4499); // 44,991 → rounded
    expect(withPercent(9900, null)).toBe(9900);
    const week = dayOptions('2026-12-17');
    expect(week.map((d) => d.value)).toEqual(['', '5', '6', '0', '1', '2', '3']);
    expect(week[0].label).toBe('hoy, jueves 17');
    expect(week[4]).toMatchObject({ iso: '2026-12-21', label: 'lunes 21' });
  });
  test('text', () => {
    expect(promoText(itau)).toBe('−10 % con Itaú débito (lun a mié)');
    expect(promoText({ ...itau, capCents: 50000 }, false)).toBe('−10 % con Itaú débito (tope $ 500)');
  });
});

describe('parsePromoForm', () => {
  const form = (o: Record<string, string | string[]>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x);
    return f;
  };
  const ok = { store: 'revoltijo', percent: '10', day: ['1', '2', '3'], payment: ' Itaú  débito ', cap: '1.500', until: '' };
  test('a valid promo', () => {
    expect(parsePromoForm(form(ok), '2026-12-17')).toEqual({ store: 'revoltijo', percent: 10, days: [1, 2, 3], payment: 'Itaú débito', capCents: 150000, until: null });
  });
  test('says what is wrong', () => {
    const bad = (o: Record<string, string | string[]>) => () => parsePromoForm(form({ ...ok, ...o }), '2026-12-17');
    expect(bad({ store: 'amazon' })).toThrow(PromoError);
    expect(bad({ percent: '0' })).toThrow('entre 1 y 90');
    expect(bad({ percent: '12.5' })).toThrow('entre 1 y 90');
    expect(bad({ day: [] })).toThrow('al menos un día');
    expect(bad({ payment: '' })).toThrow('con qué se paga');
    expect(bad({ cap: 'mucho' })).toThrow('tope');
    expect(bad({ until: '2026-12-01' })).toThrow('ya pasó');
    expect(bad({ until: '2027-02-31' })).toThrow('no es válida');
    expect(bad({ percent: '1e1' })).toThrow('entre 1 y 90');
    expect(bad({ cap: '10.50' })).toThrow('tope');
    expect(parsePromoForm(form({ ...ok, cap: '$ 1.500,50' }), '2026-12-17').capCents).toBe(150050);
    expect(parsePromoForm(form({ ...ok, cap: '500' }), '2026-12-17').capCents).toBe(50000);
  });
});
