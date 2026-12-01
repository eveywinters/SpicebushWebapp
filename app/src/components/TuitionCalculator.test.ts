import { describe, expect, it } from 'vitest';
import { applySiblingDiscount } from './TuitionCalculator';

describe('applySiblingDiscount', () => {
  it('charges full tuition for a single child with no discount applied', () => {
    expect(applySiblingDiscount(10000, 1, 0.1)).toEqual({
      total: 10000,
      discountApplied: false
    });
  });

  it('charges full tuition for first child and discounted rate for each additional child', () => {
    // 2 children with 10% sibling discount: $10,000 + $9,000 = $19,000
    expect(applySiblingDiscount(10000, 2, 0.1)).toEqual({
      total: 19000,
      discountApplied: true
    });

    // 3 children with 10% sibling discount: $10,000 + 2 * $9,000 = $28,000
    expect(applySiblingDiscount(10000, 3, 0.1)).toEqual({
      total: 28000,
      discountApplied: true
    });

    // 4 children with 10% sibling discount: $10,000 + 3 * $9,000 = $37,000
    expect(applySiblingDiscount(10000, 4, 0.1)).toEqual({
      total: 37000,
      discountApplied: true
    });
  });

  it('multiplies rate by children count when discount rate is 0', () => {
    expect(applySiblingDiscount(10000, 3, 0)).toEqual({
      total: 30000,
      discountApplied: false
    });
  });

  it('clamps out-of-range rates cleanly', () => {
    expect(applySiblingDiscount(10000, 2, -0.5)).toEqual({
      total: 20000,
      discountApplied: false
    });
    expect(applySiblingDiscount(10000, 2, 1.5)).toEqual({
      total: 10000,
      discountApplied: true
    });
  });
});
