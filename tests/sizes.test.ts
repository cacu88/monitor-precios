import { describe, expect, test } from 'bun:test';
import { formatSize, nameSimilarity, nameWords, parseSize, sameSize } from '../src/lib/sizes';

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
  test('packs multiply; last size wins; none → null', () => {
    expect(size('Agua 6 x 1,5 L')).toBe('9 L');
    expect(size('Agua 1,5 L x 6')).toBe('9 L');
    expect(size('Refresco 1 1/2 L')).toBe('1,5 L');
    expect(size('Agua 1.000 cc')).toBe('1 L'); // thousands separator
    expect(size('Aceite 1.5 L')).toBe('1,5 L'); // decimal point
    expect(size('Fideos 3 minutos 500 g')).toBe('500 g');
    expect(parseSize('Galletitas')).toBeNull();
    expect(parseSize('TE 20 SOBRES/1,5 GRS.')).toBeNull(); // per-sachet weight: don't guess
  });
});

describe('sameSize', () => {
  test('equivalent units match, different sizes do not, unknown is null', () => {
    expect(sameSize(parseSize('1 kg'), parseSize('1000g'))).toBe(true);
    expect(sameSize(parseSize('1 L'), parseSize('1000 cc'))).toBe(true);
    expect(sameSize(parseSize('500 g'), parseSize('1 kg'))).toBe(false);
    expect(sameSize(parseSize('1 kg'), parseSize('1 L'))).toBe(false);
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
