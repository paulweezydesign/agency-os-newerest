import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { resolveDashboardAccess } from "@/lib/auth/dashboard-access";
import { getSessionContext } from "@/lib/auth/session-context";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { handleListArtifacts } from "@/lib/project-artifacts/artifacts-api";
import { getArtifactService } from "@/lib/project-artifacts/get-artifact-service";
import {
  handleGetProject,
  handleListBudgetAlerts,
} from "@/lib/projects/projects-api";
import { getProjectService } from "@/lib/projects/get-project-service";
import { handleListTasksForProject } from "@/lib/tasks/tasks-api";
import { getTaskService } from "@/lib/tasks/get-task-service";
import { getDesignReviewService } from "@/lib/design-reviews/get-design-review-service";
import { describeIntegration } from "@/lib/integrations/registry";
import { createMongooseDepositRequestRepository } from "@/lib/stripe/deposit-request-mongoose-repository";
import { jobKickoffEnabled } from "@/lib/jobs/config";
import { getKickoffService } from "@/lib/jobs/get-kickoff-service";
import { handleListJobs } from "@/lib/jobs/jobs-api";
import { BindGithubForm } from "./bind-github-form";
import { CreateArtifactForm } from "./create-artifact-form";
import { CreateDesignReviewForm } from "./create-design-review-form";
import { CreateTaskForm } from "./create-task-form";
import { DepositRequests } from "./deposit-requests";
import { JobKickoff } from "./job-kickoff";
import { RecordSpendForm } from "./record-spend-form";
import { RequestDepositForm } from "./request-deposit-form";
import { SendSowButton } from "./send-sow-button";
import { StructuredBriefEditor } from "./structured-brief-editor";
import { StructuredIntakeForm } from "./structured-intake-form";
import { TaskBoard } from "./task-board";

export const dynamic = "force-dynamic";

type ProjectDetailPageProps = {
  params: Promise<{ projectId: string }>;
};

const ProjectDetailPage = async ({ params }: ProjectDetailPageProps) => {
  const { projectId } = await params;
  const authSession = toAuthSession(await auth());
  const context = getSessionContext(authSession);
  const access = resolveDashboardAccess(context);

  if (access.status === "redirect") {
    redirect(access.to);
  }

  const projectService = await getProjectService();
  const taskService = await getTaskService();
  const designReviews = await (
    await getDesignReviewService()
  ).listByProject(context!.tenantId, projectId);
  const artifactService = await getArtifactService();
  const result = await handleGetProject({
    session: authSession,
    service: projectService,
    projectId,
  });

  if (result.status === 404) {
    notFound();
  }

  if (result.status !== 200) {
    redirect("/signin");
  }

  const listed = await handleListTasksForProject({
    session: authSession,
    service: taskService,
    projectId,
  });
  const tasks = listed.status === 200 ? listed.body : [];
  const project = result.body;
  const alertsResult = await handleListBudgetAlerts({
    session: authSession,
    service: projectService,
    projectId,
  });
  const alerts = alertsResult.status === 200 ? alertsResult.body : [];
  const artifactsResult = await handleListArtifacts({
    session: authSession,
    service: artifactService,
    projectId,
  });
  const artifacts = artifactsResult.status === 200 ? artifactsResult.body : [];
  const depositRequests = await createMongooseDepositRequestRepository().listByProject(
    context!.tenantId,
    project.id,
  );
  const jobsResult = jobKickoffEnabled()
    ? await handleListJobs({
        session: authSession,
        service: await getKickoffService(),
        projectId: project.id,
      })
    : null;
  const burnPercent =
    project.budget > 0
      ? Math.round((project.spend / project.budget) * 100)
      : project.spend > 0
        ? Number.POSITIVE_INFINITY
        : 0;

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 px-6 py-10">
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
            AgencyOS
          </p>
          <h1 className="mt-2 text-3xl font-semibold text-slate-900 wrap-anywhere">
            {project.name}
          </h1>
          <p className="mt-2 text-slate-600">
            Project board for tenant {context!.tenantId}.
          </p>
        </div>
        <Link
          href={`/dashboard/clients/${project.clientId}`}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
        >
          Back to client
        </Link>
      </header>

      {jobsResult ? (
        <JobKickoff
          projectId={project.id}
          initialJobs={jobsResult.status === 200 ? jobsResult.body : []}
        />
      ) : null}

      <section className="grid gap-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm md:grid-cols-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500">
            Budget
          </p>
          <p className="mt-1 font-medium text-slate-900">{project.budget}</p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500">
            Spend / burn
          </p>
          <p className="mt-1 font-medium text-slate-900">
            {project.spend}
            {Number.isFinite(burnPercent) ? ` (${burnPercent}%)` : " (over)"}
          </p>
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500">
            Timeline
          </p>
          <p className="mt-1 font-medium text-slate-900">
            {project.timelineStart} → {project.timelineEnd}
          </p>
        </div>
        <div className="md:col-span-3">
          <RecordSpendForm projectId={projectId} />
        </div>
      </section>

      <DepositRequests
        requests={depositRequests}
        depositTotal={project.depositTotal}
        now={new Date()}
        webhookMissing={describeIntegration("stripeWebhook").missing}
        requestForm={<RequestDepositForm projectId={projectId} />}
      />

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-medium text-slate-900">Budget alerts</h2>
        {alerts.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">
            No budget guardrail alerts yet.
          </p>
        ) : (
          <ul className="mt-4 grid gap-2">
            {alerts.map((alert) => (
              <li
                key={alert.id}
                className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950"
              >
                {alert.threshold}% of budget crossed — spend {alert.spend} /{" "}
                {alert.budget} at {new Date(alert.createdAt).toLocaleString()}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-medium text-slate-900">
          Delivery artifacts
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Generate an editable project brief from intake, or create a brief,
          SOW, or MVP scaffold manually. Sending a SOW to the Client opens a
          pending policy gate; approving it on the policy gates page emails
          the SOW to the Client&apos;s contact email through Resend.
        </p>
        <div className="mt-4">
          <StructuredIntakeForm projectId={projectId} />
        </div>
        <div className="mt-6 border-t border-slate-200 pt-5">
          <h3 className="mb-3 font-medium text-slate-900">Manual artifact</h3>
          <CreateArtifactForm projectId={projectId} />
        </div>
        {artifacts.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">No artifacts yet.</p>
        ) : (
          <ul className="mt-4 grid gap-3">
            {artifacts.map((artifact) => (
              <li
                key={artifact.id}
                className="rounded-md border border-slate-200 px-4 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs uppercase tracking-wide text-slate-500">
                      {artifact.kind}
                    </p>
                    {artifact.kind === "brief" && artifact.structuredBrief ? (
                      <div className="mt-3">
                        <StructuredBriefEditor
                          projectId={projectId}
                          artifactId={artifact.id}
                          title={artifact.title}
                          brief={artifact.structuredBrief}
                        />
                      </div>
                    ) : (
                      <div>
                        <p className="mt-1 font-medium text-slate-900 wrap-anywhere">
                          {artifact.title}
                        </p>
                        <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700 wrap-anywhere">
                          {artifact.body}
                        </p>
                      </div>
                    )}
                    <p className="mt-2 text-xs text-slate-500">
                      {new Date(artifact.createdAt).toLocaleString()}
                    </p>
                  </div>
                  {artifact.kind === "sow" ? (
                    <SendSowButton
                      projectId={projectId}
                      artifactId={artifact.id}
                      artifactTitle={artifact.title}
                    />
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-medium text-slate-900">Design reviews</h2>
        <p className="mt-2 text-sm text-slate-600">
          Attach an asset URL and/or Figma deep-link for Client annotate/approve
          in the portal.
        </p>
        <div className="mt-4">
          <CreateDesignReviewForm projectId={projectId} />
        </div>
        {designReviews.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">No design reviews yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100">
            {designReviews.map((review) => (
              <li key={review.id} className="py-3 text-sm">
                <p className="font-medium text-slate-900 wrap-anywhere">
                  {review.title}{" "}
                  <span className="text-xs uppercase text-slate-500">
                    {review.status}
                  </span>
                </p>
                <a
                  href={review.assetUrl}
                  className="inline-block py-1 text-teal-800 wrap-anywhere hover:underline"
                  target="_blank"
                  rel="noreferrer"
                >
                  {review.assetUrl}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
                {review.figmaUrl ? (
                  <p className="mt-1 wrap-anywhere">
                    Figma:{" "}
                    <a
                      href={review.figmaUrl}
                      className="text-teal-800 hover:underline"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {review.figmaFileName ?? review.figmaFileKey ?? "Open file"}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-medium text-slate-900">GitHub binding</h2>
        <p className="mt-2 text-sm text-slate-600">
          Link a client repo (`owner/name`). Agents may open branches and PRs;
          merging stays human-owned.
        </p>
        <p className="mt-2 text-sm font-medium text-slate-900 wrap-anywhere">
          Bound repo: {project.githubRepo ?? "none"}
        </p>
        <div className="mt-4">
          <BindGithubForm
            projectId={projectId}
            githubRepo={project.githubRepo}
          />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-medium text-slate-900">New task</h2>
        <div className="mt-4">
          <CreateTaskForm projectId={projectId} />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="mb-4 text-lg font-medium text-slate-900">Task board</h2>
        <TaskBoard projectId={projectId} tasks={tasks} />
      </section>
    </main>
  );
};

export default ProjectDetailPage;
