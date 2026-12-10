import Link from "next/link";
import { VariableNames } from "@/app/dashboard/policy-gates/gate-outcome";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";
import { describeDepositRequest, formatDateTime, formatUsd } from "./deposit-display";

type DepositRequestsProps = {
  requests: DepositRequest[];
  depositTotal: number;
  now: Date;
  /** Variable names the Stripe webhook still needs; empty when it is connected. */
  webhookMissing: string[];
};

export const DepositRequests = ({
  requests,
  depositTotal,
  now,
  webhookMissing,
}: DepositRequestsProps) => (
  <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
    <h2 className="text-lg font-medium text-slate-900">Deposits</h2>
    <p className="mt-2 text-sm text-slate-600">
      Approving a Deposit policy gate creates a Stripe Checkout link for the
      Client. A Deposit is credited here only when Stripe confirms the payment.
    </p>
    {webhookMissing.length > 0 ? (
      <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        The Stripe payment webhook is not connected, so payments made through
        these links are not recorded here. Still to set:{" "}
        <VariableNames names={webhookMissing} />.
      </p>
    ) : null}
    <p className="mt-2 text-sm font-medium text-slate-900">
      Credited to this Project: {formatUsd(depositTotal)}
    </p>
    {requests.length === 0 ? (
      <p className="mt-4 text-sm text-slate-600">No Deposit requested yet.</p>
    ) : (
      <ul className="mt-4 grid gap-3">
        {requests.map((request) => {
          const deposit = describeDepositRequest(request, now);
          return (
            <li
              key={deposit.id}
              className="rounded-md border border-slate-200 px-4 py-3 text-sm text-slate-700"
            >
              <p className="font-medium text-slate-900">
                {deposit.amount}
                {" · "}
                {deposit.state === "paid"
                  ? "Paid, confirmed by Stripe"
                  : deposit.state === "link_expired"
                    ? "No payment recorded, Checkout link expired"
                    : "Open, no payment recorded yet"}
              </p>
              <p className="mt-1">
                Requested {formatDateTime(deposit.requestedAt)}
                {deposit.state === "awaiting_payment"
                  ? ` · link expires ${formatDateTime(deposit.linkExpiresAt)}`
                  : ""}
              </p>
              {deposit.state === "link_expired" ? (
                <p className="mt-1">
                  The link no longer works. Check Stripe before requesting a
                  new Deposit, in case a payment was made but not recorded.
                </p>
              ) : null}
              <p className="mt-1">
                {deposit.checkoutUrl ? (
                  <>
                    <a
                      href={deposit.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-teal-800 underline"
                    >
                      Checkout link
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                    {" · "}
                  </>
                ) : null}
                <Link
                  href={`/dashboard/policy-gates?gateId=${encodeURIComponent(deposit.gateId)}#gate-${deposit.gateId}`}
                  className="text-teal-800 underline"
                >
                  Policy gate
                </Link>
              </p>
            </li>
          );
        })}
      </ul>
    )}
  </section>
);
