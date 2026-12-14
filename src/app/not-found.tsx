import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found" };

const NotFoundPage = () => (
  <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 px-6">
    <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
      AgencyOS
    </p>
    <h1 className="text-3xl font-semibold text-slate-900">Page not found</h1>
    <p className="text-slate-700">This page could not be found.</p>
    <div>
      <Link
        href="/"
        className="inline-flex rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700"
      >
        Go to the home page
      </Link>
    </div>
  </main>
);

export default NotFoundPage;
