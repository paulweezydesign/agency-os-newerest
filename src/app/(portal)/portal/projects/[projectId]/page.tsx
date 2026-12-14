import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { findSeedClientIdForUser } from "@/lib/auth/seed-users";
import { resolvePortalAccess } from "@/lib/auth/portal-access";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { getClientService } from "@/lib/clients/get-client-service";
import { getDesignReviewService } from "@/lib/design-reviews/get-design-review-service";
import { getArtifactService } from "@/lib/project-artifacts/get-artifact-service";
import { handleGetPortalProject } from "@/lib/portal/portal-api";
import { getProjectService } from "@/lib/projects/get-project-service";
import { createMongooseDepositRequestRepository } from "@/lib/stripe/deposit-request-mongoose-repository";
import { DesignReviewActions } from "./design-review-actions";
import { PortalDeposits } from "./portal-deposits";

export const dynamic = "force-dynamic";

type PortalProjectPageProps = {
  params: Promise<{ projectId: string }>;
};

const PortalProjectPage = async ({ params }: PortalProjectPageProps) => {
  const { projectId } = await params;
  const session = toAuthSession(await auth());
  const access = resolvePortalAccess(session, findSeedClientIdForUser);

  if (access.status === "redirect") {
    redirect(access.to);
  }

  const result = await handleGetPortalProject({
    session,
    clients: await getClientService(),
    projects: await getProjectService(),
    artifacts: await getArtifactService(),
    projectId,
  });

  if (result.status === 404) {
    notFound();
  }

  if (result.status !== 200) {
    redirect("/signin");
  }

  const { project, artifacts } = result.body;
  const designReviews = await (
    await getDesignReviewService()
  ).listByProject(access.context.tenantId, projectId);
  // Only after handleGetPortalProject found the Project for this Client.
  const depositRequests = await createMongooseDepositRequestRepository().listByProject(
    access.context.tenantId,
    project.id,
  );

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-8 px-6 py-10">
      <div>
        <Link href="/portal" className="inline-block py-1 text-sm text-teal-800 hover:underline">
          <span aria-hidden="true">←</span> All projects
        </Link>
        <h1 className="mt-2 text-3xl font-semibold text-slate-900 wrap-anywhere">
          {project.name}
        </h1>
        <p className="mt-2 text-slate-600">
          Project status and delivery artifacts (no agency operator chrome).
        </p>
      </div>

      <dl className="grid gap-4 rounded-xl border border-slate-200 bg-white p-6 md:grid-cols-3">
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">
            Timeline
          </dt>
          <dd className="mt-1 font-medium">
            {project.timelineStart} <span aria-hidden="true">→</span>
            <span className="sr-only">to</span> {project.timelineEnd}
          </dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">
            Budget
          </dt>
          <dd className="mt-1 font-medium">{project.budget}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">Spend</dt>
          <dd className="mt-1 font-medium">{project.spend}</dd>
        </div>
      </dl>

      <PortalDeposits requests={depositRequests} now={new Date()} />

      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-medium text-slate-900">Design reviews</h2>
        {designReviews.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">No design reviews yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100">
            {designReviews.map((review) => (
              <li key={review.id} className="py-3">
                <h3
                  id={`design-review-${review.id}`}
                  tabIndex={-1}
                  className="font-medium text-slate-900 wrap-anywhere"
                >
                  {review.title}{" "}
                  <span className="text-xs uppercase text-slate-500">
                    {review.status}
                  </span>
                </h3>
                <a
                  href={review.assetUrl}
                  className="inline-block py-1 text-sm text-teal-800 hover:underline"
                  target="_blank"
                  rel="noreferrer"
                >
                  Open asset
                  <span className="sr-only">: {review.title} (opens in a new tab)</span>
                </a>
                {review.figmaUrl ? (
                  <p className="mt-1 text-sm wrap-anywhere">
                    Figma:{" "}
                    <a
                      href={review.figmaUrl}
                      className="text-teal-800 hover:underline"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {review.figmaFileName ?? "Open in Figma"}
                      <span className="sr-only">: {review.title} (opens in a new tab)</span>
                    </a>
                  </p>
                ) : null}
                {review.annotation ? (
                  <p className="mt-1 text-sm text-slate-600 wrap-anywhere">
                    Annotation: {review.annotation}
                  </p>
                ) : null}
                {review.status === "pending" || review.status === "annotated" ? (
                  <DesignReviewActions
                    projectId={projectId}
                    reviewId={review.id}
                    reviewTitle={review.title}
                    afterDecisionFocusId={`design-review-${review.id}`}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-medium text-slate-900">
          Delivery artifacts
        </h2>
        {artifacts.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">No artifacts yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100">
            {artifacts.map((artifact) => (
              <li key={artifact.id} className="py-3">
                <h3 className="font-medium text-slate-900 wrap-anywhere">
                  {artifact.title}{" "}
                  <span className="text-xs uppercase text-slate-500">
                    {artifact.kind}
                  </span>
                </h3>
                <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600 wrap-anywhere">
                  {artifact.body}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
};

export default PortalProjectPage;
