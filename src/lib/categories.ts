// Aisles of the supermarket, to group the types ("Arroz", "Leche") one level up. A type that
// isn't listed goes to "Otros". Types are matched without case or accents, by their first words.
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

export const CATEGORIES: { name: string; kinds: string[] }[] = [
  { name: 'Almacén', kinds: ['arroz', 'fideos', 'arvejas', 'atun', 'choclo', 'pulpa de tomate', 'pure de papas', 'galletitas', 'dulce de membrillo', 'dulce de leche', 'yerba', 'cafe', 'aceite', 'azucar', 'harina', 'avena', 'sal'] },
  { name: 'Lácteos', kinds: ['leche', 'yogur', 'queso', 'manteca', 'crema'] },
  { name: 'Fiambrería', kinds: ['jamon', 'salame', 'mortadela', 'panceta'] },
  { name: 'Carnes', kinds: ['carne', 'cuadril', 'churrasco', 'asado', 'pollo', 'milanesa', 'bife', 'lomo', 'vacio', 'nalga', 'peceto', 'colita', 'matambre', 'entrana', 'costilla', 'tapa', 'paleta', 'pulpa', 'cerdo', 'bondiola', 'chorizo'] },
  { name: 'Panadería', kinds: ['pan'] },
  { name: 'Limpieza e higiene', kinds: ['papel higienico', 'jabon', 'detergente', 'shampoo', 'pasta dental'] },
];
export const OTHER = 'Otros';

/** "Leche" → "Lácteos"; a cheese sold by weight ("… (por kg)") is from the deli counter. */
export function categoryOf(kind: string, name = ''): string {
  const k = fold(kind);
  if (k.startsWith('queso') && /\(por kg\)/i.test(name)) return 'Fiambrería';
  const hit = CATEGORIES.find((c) => c.kinds.some((x) => k === x || k.startsWith(`${x} `)));
  return hit?.name ?? OTHER;
}

/** Fixed order of the aisles, "Otros" last. */
export function categoryRank(name: string): number {
  const i = CATEGORIES.findIndex((c) => c.name === name);
  return i < 0 ? CATEGORIES.length : i;
}
