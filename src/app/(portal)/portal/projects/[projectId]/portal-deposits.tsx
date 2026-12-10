import {
  describeDepositRequest,
  formatDateTime,
} from "@/app/dashboard/projects/[projectId]/deposit-display";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";

type PortalDepositsProps = {
  requests: DepositRequest[];
  now: Date;
};

export const PortalDeposits = ({ requests, now }: PortalDepositsProps) => {
  if (requests.length === 0) return null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6">
      <h2 className="text-lg font-medium text-slate-900">Deposit</h2>
      <ul className="mt-4 divide-y divide-slate-100">
        {requests.map((request) => {
          const deposit = describeDepositRequest(request, now);
          const amount = <span className="font-medium text-slate-900">{deposit.amount}</span>;
          return (
            <li key={deposit.id} className="py-3 text-sm text-slate-700">
              {deposit.state === "paid" ? (
                <p>{amount} Deposit received. Thank you.</p>
              ) : deposit.state === "processing" ? (
                <p>
                  {amount} Deposit: payment processing. Stripe is confirming
                  your payment; it shows here as received once confirmed.
                </p>
              ) : deposit.state === "failed" ? (
                <p>
                  {amount} Deposit: the payment did not go through. Ask your
                  agency for a new payment link.
                </p>
              ) : deposit.state === "link_expired" ? (
                <p>
                  {amount} Deposit requested. Its payment link has expired; ask
                  your agency for a new one.
                </p>
              ) : deposit.checkoutUrl ? (
                <>
                  <p>
                    {amount} Deposit requested. The payment link works until{" "}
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
                <p>{amount} Deposit requested. No payment has been recorded yet.</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
