import { describe, expect, test } from 'bun:test';
import { bestOfKind, bestValue, formatSize, guessKind, kindOf, nameSimilarity, nameWords, parseSize, sameSize, storeSizeFor, unitPrice } from '../src/lib/sizes';
import { formatUnitPrice } from '../src/lib/money';

const size = (n: string) => {
  const s = parseSize(n);
  return s && formatSize(s);
};

describe('parseSize', () => {
  test('real store names', () => {
    expect(size('Arroz Chef 1 kg')).toBe('1 kg');
    expect(size('ARROZ COOPAR GREEN CHEF 1 KG. (GC1)')).toBe('1 kg');
    expect(size('YERBA CANARIAS 75 ANIVERSARIO 1/2 KG. (1102105)')).toBe('500 g');
    expect(size('arroz-patna-green-chef-1-kg/521120')).toBe('1 kg');
    expect(size('arroz-patna-green-chef-500g/472230')).toBe('500 g');
    expect(size('Aceite girasol ÓPTIMO 900 ml')).toBe('900 ml');
    expect(size('Cerveza 1000cc')).toBe('1 L');
    expect(size('Leche 1,5 L')).toBe('1,5 L');
  });
  test('three digits after a separator: thousands in g/ml, decimals in kg/L', () => {
    expect(size('Pulpa de tomate CONAPROLE 1.030 kg')).toBe('1,03 kg');
    expect(size('PULPA DE TOMATE CONAPROLE 1,030 GRS. (5540)')).toBe('1,03 kg');
    expect(size('Queso 0,250 kg')).toBe('250 g');
    expect(size('Agua 2.250 L')).toBe('2,25 L');
    expect(size('JABON DOVE 90 GRS. X 3 UN. ORIGINAL (64312840)')).toBe('270 g');
  });
  test('packs multiply; last size wins; none → null', () => {
    expect(size('Agua 6 x 1,5 L')).toBe('9 L');
    expect(size('Agua 1,5 L x 6')).toBe('9 L');
    expect(size('Refresco 1 1/2 L')).toBe('1,5 L');
    expect(size('Agua 1.000 cc')).toBe('1 L'); // thousands separator
    expect(size('Aceite 1.5 L')).toBe('1,5 L'); // decimal point
    expect(size('ARROZ 1 KG + 100 G GRATIS')).toBe('1 kg'); // the bonus isn't the package
    expect(size('ATUN AL NATURAL 170 G PESO ESCURRIDO 120 G')).toBe('170 g'); // nor the drained weight
    expect(size('Atún 170 g P. Esc. 120 g')).toBe('170 g');
    expect(size('Fideos 3 minutos 500 g')).toBe('500 g');
    expect(size('ATUN A/NATURAL RIO DE LA PLATA 170/120 GRS. (CELESTE)')).toBe('170 g'); // net/drained
    expect(size('ARVEJAS C. DORADA 380/400 GRS. C/ABRE FACIL (011)')).toBe('380 g');
    expect(size('Manteca 3/4 kg')).toBe('750 g'); // a real fraction stays one
    expect(size('JABON DE TOCADOR KENIA 90 GRS. 3 UN. VARIEDAD (171)')).toBe('270 g');
    expect(size('Pack x3 jabón de tocador PALMOLIVE almendra y lano 90 g')).toBe('270 g');
    expect(size('pack-x-6-jabon-de-tocador-rexona-sensible-120-g')).toBe('720 g');
    expect(size('GALLETITA DUKITA AL AGUA PACK 345 GRS. (3 X 115 GRS.) (GA1)')).toBe('345 g');
    expect(size('GALLETITA M. CUBANO CRACKER AL AGUA 330 GRS. (PACK X 3)')).toBe('330 g');
    expect(size('PAPEL HIGIENICO NOBLE 4 UN. 30 M. (951/1160)')).toBe('4 u');
    expect(parseSize('Galletitas')).toBeNull();
    expect(parseSize('TE 20 SOBRES/1,5 GRS.')).toBeNull(); // per-sachet weight: don't guess
  });
});

describe('storeSizeFor', () => {
  const at = (store: string, product: string) => formatSize(storeSizeFor(store, parseSize(product))!);
  test('a pack count after the size: per unit or the whole pack, whichever is the product', () => {
    expect(at('Jabon Palmolive Naturals Almendra Y Lanolina 90gr Pack X3', 'Jabón Palmolive 90 g x 3')).toBe('270 g');
    expect(at('GALLETITA M. CUBANO CRACKER AL AGUA 330 GRS. (PACK X 3)', 'Galletitas al agua Maestro Cubano 330 g')).toBe('330 g');
    expect(at('Jabon Dove Karite 90gr Pack X6', 'Jabón Dove original 90 g x 3')).toBe('90 g'); // neither matches: plain
    expect(storeSizeFor('Arroz 1 kg', null)).toEqual({ amount: 1000, unit: 'g' });
  });
});

describe('sameSize', () => {
  test('equivalent units match, different sizes do not, unknown is null', () => {
    expect(sameSize(parseSize('1 kg'), parseSize('1000g'))).toBe(true);
    expect(sameSize(parseSize('1 L'), parseSize('1000 cc'))).toBe(true);
    expect(sameSize(parseSize('500 g'), parseSize('1 kg'))).toBe(false);
    expect(sameSize(parseSize('1 kg'), parseSize('1 L'))).toBe(true); // "Yogur 1 kg" = "Yogur Sachet 1Lt"
    expect(sameSize(parseSize('Yogur natural 1,2 kg'), parseSize('Yogur Sachet 1.2Lt'))).toBe(true);
    expect(sameSize(parseSize('500 g'), parseSize('1 L'))).toBe(false);
    expect(sameSize(parseSize('1 kg'), parseSize('6 u'))).toBe(false);
    expect(sameSize(null, parseSize('1 kg'))).toBeNull();
  });
});

describe('names', () => {
  test('words ignore accents, sizes, codes and filler', () => {
    expect(nameWords('Dulce de Leche CONAPROLE 500 g (DL5)')).toEqual(['dulce', 'leche', 'conaprole']);
  });
  test('similarity', () => {
    expect(nameSimilarity('ARROZ GREEN CHEF 1 KG', 'Arroz Chef 1 kg')).toBeCloseTo(0.8);
    expect(nameSimilarity('Leche Conaprole 1 L', 'Leche descremada Conaprole 1 L')).toBeLessThan(1); // extra words count
    expect(nameSimilarity('Leche Conaprole 1 L', 'Leche Conaprole 1 L')).toBe(1);
    expect(nameSimilarity('Arroz Chef 1 kg', 'Yerba Canarias 1 kg')).toBe(0);
  });
});

describe('price per kg / L / unit', () => {
  test('unitPrice', () => {
    expect(unitPrice(4700, parseSize('Pure De Papa Puritas 125Gr'))).toEqual({ cents: 37600, per: 'kg' });
    expect(unitPrice(11000, parseSize('Aceite 900 ml'))).toEqual({ cents: 12222, per: 'L' });
    expect(unitPrice(30000, parseSize('Agua 6 x 1,5 L'))).toEqual({ cents: 3333, per: 'L' });
    expect(unitPrice(1300, parseSize('Huevos 12 u'))).toEqual({ cents: 108, per: 'u' });
    expect(unitPrice(5000, null)).toBeNull();
    expect(formatUnitPrice({ cents: 37600, per: 'kg' })).toBe('$ 376/kg');
  });
  test('bestValue: cheapest per kg among presentations of the same product', () => {
    const u = (name: string, cents: number) => unitPrice(cents, parseSize(name));
    const items = [
      { id: 1, name: 'Arroz Blue Patna 1 kg', unit: u('1 kg', 6000) }, // $ 60/kg
      { id: 2, name: 'Arroz Blue Patna 5 kg', unit: u('5 kg', 27500) }, // $ 55/kg
      { id: 3, name: 'Arroz Blue Patna 500 g', unit: u('500 g', 3500) }, // $ 70/kg
      { id: 4, name: 'Arroz Chef 1 kg', unit: u('1 kg', 5000) }, // another product: its own group, alone
      { id: 5, name: 'Yerba Canarias 1 kg', unit: u('1 kg', 20000) },
      { id: 6, name: 'Yerba Canarias 500 g', unit: u('500 g', 10000) }, // tie: no recommendation
    ];
    expect([...bestValue(items)]).toEqual([2]);
  });
  test('bestValue: only the size leaves the name; other numbers and the currency split groups', () => {
    const u = (n: string, cents: number) => unitPrice(cents, parseSize(n));
    // "500g" stuck to the number still groups with "1 kg".
    expect([...bestValue([{ id: 1, name: 'Arroz Blue Patna 1 kg', unit: u('1 kg', 6000) }, { id: 2, name: 'Arroz Blue Patna 500g', unit: u('500g', 3500) }])]).toEqual([1]);
    // 8 and 12 years are different products, not presentations.
    expect(bestValue([{ id: 1, name: 'Whisky Old Par 8 años 1 L', unit: u('1 L', 90000) }, { id: 2, name: 'Whisky Old Par 12 años 1 L', unit: u('1 L', 120000) }]).size).toBe(0);
    // Same name, pesos vs dollars: never compared.
    expect(bestValue([{ id: 1, name: 'Arroz X 1 kg', unit: u('1 kg', 6000), currency: 'UYU' }, { id: 2, name: 'Arroz X 5 kg', unit: u('5 kg', 1500), currency: 'USD' }]).size).toBe(0);
    expect(nameWords('Whisky Old Par 12 años 1 L')).toEqual(['whisky', 'old', 'par', '12', 'anos']);
  });
});

describe('type (kind): compare across brands', () => {
  test('guess from the first word; the one set in the admin wins', () => {
    expect(guessKind('Fideos Las Acacias sémola spaghetti 500 g')).toBe('Fideos');
    expect(guessKind('Café Chaná molido 250 g')).toBe('Café');
    expect(guessKind('ARROZ COOPAR GREEN CHEF 1 KG.')).toBe('Arroz');
    expect(guessKind('500 g')).toBe('');
    expect(guessKind('Pulpa de tomate Conaprole 1030 g')).toBe('Pulpa de tomate');
    expect(guessKind('PURE DE PAPAS PURITAS 125 GRS.')).toBe('Pure de papas'); // as written
    expect(guessKind('Galletitas al agua Famosa 140 g')).toBe('Galletitas al agua');
    expect(guessKind('Papel higiénico Higienol texturado 4 un.')).toBe('Papel higiénico');
    expect(guessKind('Dulce de membrillo Los Nietitos 400 g')).toBe('Dulce de membrillo');
    expect(guessKind('Atún en trozos al natural Coqueiro 170 g')).toBe('Atún'); // not "Atún en trozos": one group with the lomitos
    expect(kindOf({ name: 'Mermelada Los Nietitos 500 g', kind: null })).toBe('Mermelada');
    expect(kindOf({ name: 'Dulce de leche Conaprole 500 g', kind: ' Dulces ' })).toBe('Dulces');
  });
  test('cheapest per kg among all the fideos, any brand; type matched without case/accents', () => {
    const u = (n: string, cents: number) => unitPrice(cents, parseSize(n));
    const best = bestOfKind([
      { id: 1, name: 'Fideos Las Acacias spaghetti 500 g', unit: u('500 g', 8500) }, // $ 170/kg
      { id: 2, name: 'Fideos Puritas tirabuzón 1 kg', unit: u('1 kg', 12000) }, // $ 120/kg
      { id: 3, name: 'Tallarines Adria 500 g', kind: 'FIDEOS', unit: u('500 g', 7000) }, // $ 140/kg, typed by hand
      { id: 4, name: 'Arroz Chef 1 kg', unit: u('1 kg', 5400) }, // alone in its type
      { id: 5, name: 'Fideos caseros', unit: null }, // no size: left out
    ]);
    expect([...best]).toEqual([[2, 3]]);
  });
});
