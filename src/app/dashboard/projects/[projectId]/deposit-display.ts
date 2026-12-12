import { httpsUrl } from "@/app/dashboard/policy-gates/gate-display";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";

// For requests stored before AgencyOS kept Stripe's expires_at. The adapter
// sets none, and "By default, this value is 24 hours from creation":
// https://docs.stripe.com/api/checkout/sessions/create
// The request is stored after the session is created, so this is never early.
const CHECKOUT_LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const formatUsd = (amount: number): string => usd.format(amount);

// Rendered on the server, which does not know the reader's time zone, so the zone is named.
const dateTime = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

export const formatDateTime = (date: Date): string => dateTime.format(date);

export type DepositView = {
  id: string;
  gateId: string;
  amount: string;
  /**
   * `awaiting_payment` and `link_expired` are both unpaid as far as AgencyOS
   * has heard from Stripe. `processing`: the Client finished Checkout and a
   * delayed payment is on its way; `failed`: that payment did not go through.
   */
  state: "awaiting_payment" | "link_expired" | "processing" | "failed" | "paid";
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
  const linkExpiresAt = request.expiresAt
    ? new Date(request.expiresAt)
    : new Date(requestedAt.getTime() + CHECKOUT_LINK_LIFETIME_MS);
  const base = {
    id: request.id,
    gateId: request.gateId,
    amount: formatUsd(request.amount),
    requestedAt,
    linkExpiresAt,
  };
  // A completed Checkout Session's link no longer takes a payment, so neither offers it.
  if (request.status !== "open") return { ...base, state: request.status };
  if (now.getTime() >= linkExpiresAt.getTime()) return { ...base, state: "link_expired" };
  return { ...base, state: "awaiting_payment", checkoutUrl: httpsUrl(request.url) };
};
