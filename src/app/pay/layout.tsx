import type { Metadata } from "next";

// Where Stripe Checkout sends a Client back to. They need no sign-in and are
// kept out of search indexes:
// https://nextjs.org/docs/15/app/api-reference/functions/generate-metadata#robots
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const PayLayout = ({ children }: Readonly<{ children: React.ReactNode }>) => (
  <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 px-6">
    <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
      AgencyOS
    </p>
    {children}
  </main>
);

export default PayLayout;
