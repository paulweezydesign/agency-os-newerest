import type { Metadata } from "next";

export const metadata: Metadata = { title: "Payment not completed" };

const CancelledPage = () => (
  <>
    <h1 className="text-3xl font-semibold text-slate-900">Payment not completed</h1>
    <p className="text-slate-700">
      You left Stripe Checkout before paying, so nothing was charged.
    </p>
    <p className="text-slate-700">
      The payment link from your agency still works until it expires. Open it
      again when you are ready to pay.
    </p>
  </>
);

export default CancelledPage;
