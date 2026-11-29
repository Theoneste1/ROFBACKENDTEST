import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import '../prisma/decimal-json.js';
import { isMarksNumber, roundMarks, sameMarks, sumMarks, toMarks } from './marks.js';
import { scaleMarks } from './test-corrections.service.js';

describe('marks with two decimals (owner 2026-11-29)', () => {
  it('reads Decimal, string and number; null stays null', () => {
    expect(toMarks(new Prisma.Decimal('7.25'))).toBe(7.25);
    expect(toMarks('2.50')).toBe(2.5);
    expect(toMarks(3)).toBe(3);
    expect(toMarks(null)).toBeNull();
  });
  it('a Decimal is a JSON number (API responses, audit metadata)', () => {
    expect(JSON.stringify({ m: new Prisma.Decimal('7.25'), z: new Prisma.Decimal('10.00') })).toBe('{"m":7.25,"z":10}');
  });
  it('sums exactly to two decimals', () => {
    expect(sumMarks([0.1, 0.2])).toBe(0.3);
    expect(sumMarks([new Prisma.Decimal('2.25'), 3.1, null, '0.05'])).toBe(5.4);
    expect(sumMarks(Array.from({ length: 100 }, () => 0.01))).toBe(1);
  });
  it('rounds half up to two decimals', () => {
    expect(roundMarks(2.345)).toBe(2.35);
    expect(roundMarks(2.344)).toBe(2.34);
    expect(roundMarks(7.375)).toBe(7.38);
    expect(roundMarks(1.005)).toBe(1.01);
  });
  it('compares Decimal with number by value', () => {
    expect(sameMarks(new Prisma.Decimal('7.50'), 7.5)).toBe(true);
    expect(sameMarks(new Prisma.Decimal('7.50'), 7.51)).toBe(false);
    expect(sameMarks(null, 0)).toBe(false);
    expect(sameMarks(null, null)).toBe(true);
  });
  it('accepts 0 or more with at most two decimals', () => {
    for (const ok of [0, 1, 7.25, 0.01, 19.99, 100]) expect(isMarksNumber(ok)).toBe(true);
    for (const bad of [-0.01, 2.125, NaN, Infinity, '3', null]) expect(isMarksNumber(bad)).toBe(false);
  });
  it('rescales proportionally, rounded half up to two decimals, never above the new maximum', () => {
    expect(scaleMarks(7, 10, 20)).toBe(14);
    expect(scaleMarks(3, 7, 10)).toBe(4.29);         // 4.2857…
    expect(scaleMarks(1, 8, 1)).toBe(0.13);          // 0.125 → half up
    expect(scaleMarks(new Prisma.Decimal('7.25'), 10, 20)).toBe(14.5);
    expect(scaleMarks(10, 10, 7)).toBe(7);
    expect(scaleMarks(5, 0, 7)).toBe(0);
  });
});
