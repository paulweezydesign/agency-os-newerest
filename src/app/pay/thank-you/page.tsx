import type { Metadata } from "next";

export const metadata: Metadata = { title: "Thank you" };

// Reaching this page is not a payment record; only Stripe's webhook credits a Deposit.
const ThankYouPage = () => (
  <>
    <h1 className="text-3xl font-semibold text-slate-900">Thank you</h1>
    <p className="text-slate-700">
      Stripe is confirming your payment. Your agency sees the Deposit as
      received once Stripe has confirmed it; some payment methods take a few
      days.
    </p>
    <p className="text-slate-700">You can close this page.</p>
  </>
);

export default ThankYouPage;
