import { STRIPE_SECRET, CURRENCY } from "./config.ts";

export function charge(amountCents: number): string {
  const amount = amountCents / 100;
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("invalid amount");
  return `charged ${amount.toFixed(2)} ${CURRENCY} with ${STRIPE_SECRET.slice(0, 8)}`;
}

export async function refund(chargeId: string): Promise<void> {
  const response = await fetch("https://api.stripe.com/v1/refunds", {
    method: "POST",
    headers: { Authorization: `Bearer ${STRIPE_SECRET}` },
    body: new URLSearchParams({ charge: chargeId }),
  });
  if (!response.ok) throw new Error("refund failed");
}

