import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { resolveDashboardAccess } from "@/lib/auth/dashboard-access";
import { getSessionContext } from "@/lib/auth/session-context";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { hasConnectionTest } from "@/lib/integrations/connection-checks";
import {
  listIntegrations,
  type IntegrationId,
} from "@/lib/integrations/registry";
import { ConnectionTestButton } from "./connection-test-button";

export const dynamic = "force-dynamic";

const NO_TEST_REASONS: Partial<Record<IntegrationId, string>> = {
  exa: "No connection test: Exa has no free call that checks a key, and every search is billed.",
  stripeWebhook:
    "No connection test: a signing secret can only be checked against an event Stripe sends.",
  linearWebhook:
    "No connection test: a signing secret can only be checked against an event Linear sends.",
  mondayWebhook:
    "No connection test: a signing secret can only be checked against an event Monday.com sends.",
};

const VariableNames = ({ names }: { names: string[] }) =>
  names.map((name, index) => (
    <span key={name}>
      {index > 0 ? ", " : null}
      <code className="wrap-anywhere rounded bg-slate-100 px-1 text-slate-800">{name}</code>
    </span>
  ));

const ConnectionsPage = async () => {
  const context = getSessionContext(toAuthSession(await auth()));
  const access = resolveDashboardAccess(context);

  if (access.status === "redirect") {
    redirect(access.to);
  }

  const services = listIntegrations();
  const connected = services.filter((service) => service.configured).length;

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 px-6 py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
            AgencyOS
          </p>
          <h1 className="mt-2 text-3xl font-semibold text-slate-900">
            Connections
          </h1>
          <p className="mt-2 text-slate-600">
            The outside services AgencyOS can use. A service does nothing until
            its server environment variables are set. {connected} of{" "}
            {services.length} connected.
          </p>
        </div>
        <Link
          href="/dashboard"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
        >
          Dashboard
        </Link>
      </header>

      <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        A changed environment variable takes effect after the server restarts
        or redeploys. Until then the Project Manager and teammate agents keep
        the clients they were built with.
      </p>

      <ul className="grid gap-4" aria-label="Services">
        {services.map((service) => (
          <li
            key={service.id}
            className="min-w-0 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-medium text-slate-900">
                  {service.label}
                </h2>
                <p className="mt-1 text-sm text-slate-600">{service.purpose}</p>
              </div>
              {service.configured ? (
                <span className="rounded-md border border-teal-800 bg-teal-50 px-2 py-0.5 text-sm font-medium text-teal-900">
                  Connected
                </span>
              ) : (
                <span className="rounded-md border border-slate-300 bg-slate-100 px-2 py-0.5 text-sm font-medium text-slate-700">
                  Not connected
                </span>
              )}
            </div>

            <dl className="mt-4 grid gap-1 text-sm text-slate-700">
              {service.missing.length > 0 ? (
                <div>
                  <dt className="inline font-medium">Still to set: </dt>
                  <dd className="inline">
                    <VariableNames names={service.missing} />
                  </dd>
                </div>
              ) : null}
              <div>
                <dt className="inline font-medium">Required: </dt>
                <dd className="inline">
                  <VariableNames names={service.variables.required} />
                </dd>
              </div>
              {service.variables.optional.length > 0 ? (
                <div>
                  <dt className="inline font-medium">Optional: </dt>
                  <dd className="inline">
                    <VariableNames names={service.variables.optional} />
                  </dd>
                </div>
              ) : null}
            </dl>

            <div className="mt-4">
              {!hasConnectionTest(service.id) ? (
                <p className="text-sm text-slate-600">
                  {NO_TEST_REASONS[service.id]}
                </p>
              ) : service.configured ? (
                <ConnectionTestButton
                  integrationId={service.id}
                  label={service.label}
                />
              ) : (
                <p className="text-sm text-slate-600">
                  Set the variables above to test this connection.
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
};

export default ConnectionsPage;
