import {
  describeDepositRequest,
  formatDateTime,
} from "@/app/dashboard/projects/[projectId]/deposit-display";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";

type SearchParam = string | string[] | undefined;

/**
 * Where Stripe Checkout sent the Client back to: `?deposit=paid&session_id=…`
 * or `?deposit=cancelled`. A paid return from a session created before the
 * Checkout Session id was added to the return link names no session.
 */
export type CheckoutReturn =
  | { outcome: "paid"; sessionId?: string }
  | { outcome: "cancelled" }
  | undefined;

export const readCheckoutReturn = (
  deposit: SearchParam,
  sessionId?: SearchParam,
): CheckoutReturn => {
  if (deposit === "cancelled") return { outcome: "cancelled" };
  if (deposit !== "paid") return undefined;
  return typeof sessionId === "string" && sessionId.length > 0
    ? { outcome: "paid", sessionId }
    : { outcome: "paid" };
};

type PortalDepositsProps = {
  requests: DepositRequest[];
  now: Date;
  returned: CheckoutReturn;
};

// Reaching the success page is not a payment record; only the webhook marks a Deposit paid.
const RETURN_NOTICE: Record<Exclude<CheckoutReturn, undefined>["outcome"], string> = {
  paid: "Thank you. Stripe is confirming your payment; it shows here as received once confirmed.",
  cancelled: "You left Stripe Checkout before paying.",
};

export const PortalDeposits = ({ requests, now, returned }: PortalDepositsProps) => {
  if (requests.length === 0 && !returned) return null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6">
      <h2 className="text-lg font-medium text-slate-900">Deposit</h2>
      {returned ? (
        <p
          role="status"
          className="mt-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700"
        >
          {RETURN_NOTICE[returned.outcome]}
        </p>
      ) : null}
      {requests.length > 0 ? (
        <ul className="mt-4 divide-y divide-slate-100">
          {requests.map((request) => {
            const deposit = describeDepositRequest(request, now);
            // Stripe sent the Client back from paying this session, so its link is not offered again.
            const justPaid =
              returned?.outcome === "paid" && returned.sessionId === request.sessionId;
            return (
              <li key={deposit.id} className="py-3 text-sm text-slate-700">
                {deposit.state === "paid" ? (
                  <p>
                    <span className="font-medium text-slate-900">{deposit.amount}</span>{" "}
                    Deposit received. Thank you.
                  </p>
                ) : deposit.state === "link_expired" ? (
                  <p>
                    <span className="font-medium text-slate-900">{deposit.amount}</span>{" "}
                    Deposit requested. Its payment link has expired; ask your
                    agency for a new one.
                  </p>
                ) : deposit.checkoutUrl && !justPaid ? (
                  <>
                    <p>
                      <span className="font-medium text-slate-900">{deposit.amount}</span>{" "}
                      Deposit requested. The payment link works until{" "}
                      {formatDateTime(deposit.linkExpiresAt)}.
                    </p>
                    <a
                      href={deposit.checkoutUrl}
                      className="mt-2 inline-block rounded-md bg-teal-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-700"
                    >
                      Pay {deposit.amount} with Stripe
                    </a>
                  </>
                ) : (
                  <p>
                    <span className="font-medium text-slate-900">{deposit.amount}</span>{" "}
                    Deposit requested. No payment has been recorded yet.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
};
