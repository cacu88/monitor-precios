import { describe, expect, test } from 'bun:test';
import { categoryOf, categoryRank, OTHER } from '../src/lib/categories';

describe('categoryOf', () => {
  test('types to aisles, without case or accents', () => {
    expect(categoryOf('Arroz')).toBe('Almacén');
    expect(categoryOf('Atún')).toBe('Almacén');
    expect(categoryOf('Pure de papas')).toBe('Almacén');
    expect(categoryOf('Galletitas al agua')).toBe('Almacén');
    expect(categoryOf('Avena')).toBe('Almacén');
    expect(categoryOf('Leche')).toBe('Lácteos');
    expect(categoryOf('Papel higiénico')).toBe('Limpieza e higiene');
    expect(categoryOf('Carne picada')).toBe('Carnes');
    expect(categoryOf('Churrasco de cuadril')).toBe('Carnes');
    expect(categoryOf('Pan')).toBe('Panadería');
    expect(categoryOf('Jamón')).toBe('Fiambrería');
  });
  test('cheese by weight is deli; the rest of cheese is dairy', () => {
    expect(categoryOf('Queso', 'Queso sándwich Lover (por kg)')).toBe('Fiambrería');
    expect(categoryOf('Queso', 'Queso Magretto Alpa 230 g')).toBe('Lácteos');
  });
  test('a word that only starts the same is not a match; unknown types go last', () => {
    expect(categoryOf('Salsa')).toBe(OTHER); // not "sal"
    expect(categoryOf('Panqueques')).toBe(OTHER); // not "pan"
    expect(categoryRank(OTHER)).toBeGreaterThan(categoryRank('Limpieza e higiene'));
  });
});
