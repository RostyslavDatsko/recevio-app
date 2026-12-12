import type { ReceiptV1 } from './receipt-v1.ts';

// The schema checks the shape. Here I check the math, because the AI can read
// every number and still get the sums wrong. No problems means the receipt adds up.
export type ReceiptProblem = {
  rule: 'no-items' | 'no-total' | 'item-total' | 'subtotal' | 'total';
  message: string;
};

// How I read the numbers at the bottom of a receipt:
//   items added up − receipt discount = subtotal
//   subtotal + taxes = total
export function validateReceipt(receipt: ReceiptV1): ReceiptProblem[] {
  const problems: ReceiptProblem[] = [];

  if (receipt.items.length === 0) {
    problems.push({ rule: 'no-items', message: 'No items were read' });
  }
  if (receipt.totalCents === null) {
    problems.push({ rule: 'no-total', message: 'The total was not read' });
  }

  receipt.items.forEach((item, index) => {
    const expected = item.quantity * item.unitPriceCents - item.discountCents;
    // Weighed items (0.732 kg × $4.99) come out to a fraction of a cent and the
    // store rounds it, so I allow less than 1 cent off. Whole quantities must match.
    if (Math.abs(expected - item.totalCents) >= 1) {
      problems.push({
        rule: 'item-total',
        message:
          `Line ${index + 1} "${item.name}": ${item.quantity} × ${money(item.unitPriceCents)}` +
          ` − ${money(item.discountCents)} = ${money(expected)},` +
          ` but the receipt says ${money(item.totalCents)}`,
      });
    }
  });

  const itemsSum = sum(receipt.items.map((item) => item.totalCents));
  const afterDiscount = itemsSum - receipt.discountCents;
  if (receipt.subtotalCents !== null && receipt.subtotalCents !== afterDiscount) {
    problems.push({
      rule: 'subtotal',
      message:
        `Items add up to ${money(itemsSum)} − discount ${money(receipt.discountCents)}` +
        ` = ${money(afterDiscount)}, but the subtotal says ${money(receipt.subtotalCents)}`,
    });
  }

  // If the subtotal was read, I build the total from it. If not, from the items.
  const base = receipt.subtotalCents ?? afterDiscount;
  const taxes = sum(receipt.taxes.map((tax) => tax.amountCents));
  if (receipt.totalCents !== null && base + taxes !== receipt.totalCents) {
    problems.push({
      rule: 'total',
      message:
        `${money(base)} + taxes ${money(taxes)} = ${money(base + taxes)},` +
        ` but the total says ${money(receipt.totalCents)}`,
    });
  }

  return problems;
}

function sum(cents: number[]): number {
  return cents.reduce((total, value) => total + value, 0);
}

// 1898 → "18.98". Only for messages: the math above stays in cents.
function money(cents: number): string {
  return (cents / 100).toFixed(2);
}