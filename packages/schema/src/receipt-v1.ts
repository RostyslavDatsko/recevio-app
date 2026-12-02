import { z } from "zod";

const Cents = z.number().int();
const NonNegativeCents = Cents.nonnegative();

export const ReceiptV1 = z.object({
  merchant: z.object({
    name: z.string().min(1).nullable(),
    address: z.string().min(1).nullable(),
  }),
  purchasedOn: z.iso.date().nullable(),
  dateAmbiguous: z.boolean(),
  paymentMethod: z.string().min(1).nullable(),
  currency: z.enum(['CAD', 'USD']).nullable(),
  items: z
    .array(
      z.object({
        name: z.string().min(1),
        quantity: z.number().positive(),
        unitPriceCents: Cents,
        originalUnitPriceCents: Cents.nullable(),
        discountCents: NonNegativeCents,
        totalCents: Cents,
      }),
    )
    .max(500),
  taxes: z
    .array(
      z.object({
        name: z.string().min(1),
        amountCents: NonNegativeCents,
      }),
    )
    .max(20),
  subtotalCents: NonNegativeCents.nullable(),
  discountCents: NonNegativeCents,
  totalCents: NonNegativeCents.nullable(),
});

export type ReceiptV1 = z.infer<typeof ReceiptV1>;