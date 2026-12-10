import { describeDepositRequest } from "@/app/dashboard/projects/[projectId]/deposit-display";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";

/** Where Stripe Checkout sent the Client back to: `?deposit=paid` or `?deposit=cancelled`. */
export type CheckoutReturn = "paid" | "cancelled" | undefined;

export const readCheckoutReturn = (value: string | string[] | undefined): CheckoutReturn =>
  value === "paid" || value === "cancelled" ? value : undefined;

type PortalDepositsProps = {
  requests: DepositRequest[];
  now: Date;
  returned: CheckoutReturn;
};

// Reaching the success page is not a payment record; only the webhook marks a Deposit paid.
const RETURN_NOTICE: Record<Exclude<CheckoutReturn, undefined>, string> = {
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
          {RETURN_NOTICE[returned]}
        </p>
      ) : null}
      {requests.length > 0 ? (
        <ul className="mt-4 divide-y divide-slate-100">
          {requests.map((request) => {
            const deposit = describeDepositRequest(request, now);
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
                ) : deposit.checkoutUrl && returned !== "paid" ? (
                  <>
                    <p>
                      <span className="font-medium text-slate-900">{deposit.amount}</span>{" "}
                      Deposit requested. The payment link works until{" "}
                      {deposit.linkExpiresAt.toLocaleString()}.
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
