import { describe, expect, it } from 'vitest';
import { ReceiptV1 } from './receipt-v1';

const valid = {
  merchant: { name: 'Loblaws', address: null },
  purchasedOn: '2026-11-28',
  dateAmbiguous: false,
  paymentMethod: 'VISA',
  currency: 'CAD',
  items: [
    {
      name: 'Milk 2L',
      quantity: 1,
      unitPriceCents: 499,
      originalUnitPriceCents: null,
      discountCents: 0,
      totalCents: 499,
    },
  ],
  taxes: [{ name: 'HST', amountCents: 65 }],
  subtotalCents: 499,
  discountCents: 0,
  totalCents: 564,
};

describe('ReceiptV1', () => {
  it('accepts a valid receipt', () => {
    expect(ReceiptV1.safeParse(valid).success).toBe(true);
  });

  it('accepts null for unknown values', () => {
    const result = ReceiptV1.safeParse({ ...valid, purchasedOn: null, totalCents: null });
    expect(result.success).toBe(true);
  });

  it('rejects fractional cents', () => {
    expect(ReceiptV1.safeParse({ ...valid, totalCents: 5.64 }).success).toBe(false);
  });

  it('rejects a negative total', () => {
    expect(ReceiptV1.safeParse({ ...valid, totalCents: -1 }).success).toBe(false);
  });

  it('rejects a date not in YYYY-MM-DD format', () => {
    expect(ReceiptV1.safeParse({ ...valid, purchasedOn: '03/04/2026' }).success).toBe(false);
  });
});