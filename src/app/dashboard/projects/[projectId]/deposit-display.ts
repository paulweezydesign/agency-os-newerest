import { httpsUrl } from "@/app/dashboard/policy-gates/gate-display";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";

// The Stripe adapter does not set expires_at, and "By default, this value is
// 24 hours from creation": https://docs.stripe.com/api/checkout/sessions/create
// The request is stored after the session is created, so this is never early.
const CHECKOUT_LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const formatUsd = (amount: number): string => usd.format(amount);

export type DepositView = {
  id: string;
  gateId: string;
  amount: string;
  /** `awaiting_payment` and `link_expired` are both unpaid as far as AgencyOS has heard from Stripe. */
  state: "awaiting_payment" | "link_expired" | "paid";
  /** Only while the link can still be used, and only an https URL. */
  checkoutUrl?: string;
  requestedAt: Date;
  linkExpiresAt: Date;
};

export const describeDepositRequest = (
  request: DepositRequest,
  now: Date,
): DepositView => {
  const requestedAt = new Date(request.createdAt);
  const linkExpiresAt = new Date(requestedAt.getTime() + CHECKOUT_LINK_LIFETIME_MS);
  const base = {
    id: request.id,
    gateId: request.gateId,
    amount: formatUsd(request.amount),
    requestedAt,
    linkExpiresAt,
  };
  if (request.status === "paid") return { ...base, state: "paid" };
  if (now.getTime() >= linkExpiresAt.getTime()) return { ...base, state: "link_expired" };
  return { ...base, state: "awaiting_payment", checkoutUrl: httpsUrl(request.url) };
};
