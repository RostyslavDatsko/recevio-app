import { describe, expect, it } from 'vitest';
import type { ReceiptV1 } from './receipt-v1.ts';
import { validateReceipt } from './validate-receipt.ts';

// Three items: a plain one, one on sale, one with a coupon.
// 4.99 + 7.00 + 6.99 = 18.98, HST 2.47, total 21.45.
const receipt: ReceiptV1 = {
  merchant: { name: 'Loblaws', address: null },
  purchasedOn: '2026-11-28',
  dateAmbiguous: false,
  paymentMethod: 'VISA',
  currency: 'CAD',
  items: [
    { name: 'Milk 2L', quantity: 1, unitPriceCents: 499, originalUnitPriceCents: null, discountCents: 0, totalCents: 499 },
    { name: 'Bread', quantity: 2, unitPriceCents: 350, originalUnitPriceCents: 399, discountCents: 0, totalCents: 700 },
    { name: 'Cheese', quantity: 1, unitPriceCents: 899, originalUnitPriceCents: null, discountCents: 200, totalCents: 699 },
  ],
  taxes: [{ name: 'HST', amountCents: 247 }],
  subtotalCents: 1898,
  discountCents: 0,
  totalCents: 2145,
};

function rules(changed: ReceiptV1) {
  return validateReceipt(changed).map((problem) => problem.rule);
}

describe('validateReceipt', () => {
  it('finds no problems on a receipt that adds up', () => {
    expect(validateReceipt(receipt)).toEqual([]);
  });

  it('accepts a weighed item rounded to the cent', () => {
    // 0.732 kg × $4.99 = $3.65268, the receipt prints $3.65
    const apples = { name: 'Apples', quantity: 0.732, unitPriceCents: 499, originalUnitPriceCents: null, discountCents: 0, totalCents: 365 };
    expect(rules({ ...receipt, items: [apples], subtotalCents: 365, totalCents: 612 })).toEqual([]);
  });

  it('accepts a discount on the whole receipt', () => {
    expect(rules({ ...receipt, discountCents: 100, subtotalCents: 1798, totalCents: 2045 })).toEqual([]);
  });

  it('adds up the items when the subtotal was not read', () => {
    expect(rules({ ...receipt, subtotalCents: null })).toEqual([]);
  });

  it('flags an item that is not quantity × price − discount', () => {
    const [milk, bread, cheese] = receipt.items;
    const wrongBread = { ...bread!, totalCents: 701 };
    expect(rules({ ...receipt, items: [milk!, wrongBread, cheese!] })).toContain('item-total');
  });

  it('flags a subtotal that is not the items added up', () => {
    expect(rules({ ...receipt, subtotalCents: 1998, totalCents: 2245 })).toEqual(['subtotal']);
  });

  it('flags a total that is not subtotal + taxes', () => {
    expect(rules({ ...receipt, totalCents: 2154 })).toEqual(['total']);
  });

  it('flags a receipt with no items', () => {
    expect(rules({ ...receipt, items: [] })).toContain('no-items');
  });

  it('flags a receipt without a total', () => {
    expect(rules({ ...receipt, totalCents: null })).toEqual(['no-total']);
  });

  it('explains the problem in dollars', () => {
    const [problem] = validateReceipt({ ...receipt, totalCents: 2154 });
    expect(problem?.message).toBe('18.98 + taxes 2.47 = 21.45, but the total says 21.54');
  });
});