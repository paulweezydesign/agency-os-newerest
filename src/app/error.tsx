"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";

export type ErrorPageProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

const LINK_CLASS =
  "rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50";

const WAYS_ON = [
  { href: "/dashboard", label: "Go to the dashboard" },
  { href: "/", label: "Go to the home page" },
];

/**
 * What both error pages show. The error's message and stack are never shown:
 * a server error can carry a connection string. `fullReload` uses plain links,
 * which load the page afresh past a root layout that failed.
 */
export const ErrorContent = ({
  digest,
  retry,
  fullReload = false,
}: {
  digest?: string;
  retry: () => void;
  fullReload?: boolean;
}) => {
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The page changed under the person: move focus so a keyboard or screen reader user knows.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 px-6">
      <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
        AgencyOS
      </p>
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="text-3xl font-semibold text-slate-900"
      >
        This page could not be shown
      </h1>
      <p className="text-slate-700">
        Something went wrong while AgencyOS was showing this page. Nothing you
        typed elsewhere was changed by this message.
      </p>
      {digest ? (
        <p className="text-sm text-slate-700">
          Reference to quote if you report this:{" "}
          <code className="text-slate-900">{digest}</code>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={retry}
          className="rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700"
        >
          Try again
        </button>
        {WAYS_ON.map(({ href, label }) =>
          fullReload ? (
            <a key={href} href={href} className={LINK_CLASS}>
              {label}
            </a>
          ) : (
            <Link key={href} href={href} className={LINK_CLASS}>
              {label}
            </Link>
          ),
        )}
      </div>
    </main>
  );
};

export const ERROR_PAGE_TITLE = "Page could not be shown";

const ErrorPage = ({ error, reset }: ErrorPageProps) => {
  const router = useRouter();
  // reset() alone renders again what the server already sent, error included: ask the server first.
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });

  return (
    <>
      <title>{ERROR_PAGE_TITLE}</title>
      <ErrorContent digest={error.digest} retry={retry} />
    </>
  );
};

export default ErrorPage;
