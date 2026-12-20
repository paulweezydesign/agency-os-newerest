import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { expect } from "vitest";
import { getAgentActionLogModel } from "@/lib/agent-action-logs/agent-action-log-model";
import { getAgentRunModel } from "@/lib/agent-runs/agent-run-model";
import { getSpawnedAgentModel } from "@/lib/agents/spawned-agent-model";
import { getChangeRequestModel } from "@/lib/change-requests/change-request-model";
import { getClientPipelineRunModel } from "@/lib/client-pipeline/workflow-model";
import * as pipeline from "@/lib/client-pipeline/workflow-service";
import { getClientModel } from "@/lib/clients/client-model";
import { getClientService } from "@/lib/clients/get-client-service";
import { getDesignReviewModel } from "@/lib/design-reviews/design-review-model";
import { getSyncLogModel as getLinearSyncLogModel } from "@/lib/linear/sync-log-model";
import { getSyncLogModel as getMondaySyncLogModel } from "@/lib/monday-sync/sync-log-model";
import { getPolicyGateModel } from "@/lib/policy-gates/policy-gate-model";
import { getProjectArtifactModel } from "@/lib/project-artifacts/artifact-model";
import { getBudgetAlertModel } from "@/lib/projects/budget-alert-model";
import { getProjectModel } from "@/lib/projects/project-model";
import { getKnowledgeDocumentModel } from "@/lib/rag/knowledge-document-model";
import { getDepositRequestModel } from "@/lib/stripe/deposit-request-model";
import { getTaskModel } from "@/lib/tasks/task-model";
import { getUatChecklistModel } from "@/lib/uat/uat-checklist-model";
import { getWebhookEventModel } from "@/lib/webhooks/webhook-event-model";

const { ObjectId } = mongoose.mongo.BSON;

/** The client pipeline run that seedAppRecords leaves suspended at its pending gate. */
export type SuspendedPipelineRun = { clientId: string; runId: string; correlationId: string; gateId: string; mastraRunId: string };

/** Every model the app defines, one per collection it writes. */
export const appModels = () => [
  getAgentActionLogModel(), getAgentRunModel(), getSpawnedAgentModel(), getChangeRequestModel(),
  getClientPipelineRunModel(), getClientModel(), getDesignReviewModel(), getLinearSyncLogModel(),
  getMondaySyncLogModel(), getPolicyGateModel(), getProjectArtifactModel(), getBudgetAlertModel(),
  getProjectModel(), getKnowledgeDocumentModel(), getDepositRequestModel(), getTaskModel(),
  getUatChecklistModel(), getWebhookEventModel(),
];

/**
 * One of every kind of record the app stores, written through its own services, models and stores,
 * into the database Mongoose is connected to. The client pipeline also opens the Mastra store from MONGODB_URI.
 */
export const seedAppRecords = async (tenantId: string): Promise<SuspendedPipelineRun> => {
  await Promise.all(appModels().map((model) => model.init()));

  // The real lead workflow: a Client, its pipeline run, a pending policy gate,
  // audit entries, and the Mastra store's collections with a suspended snapshot.
  const client = await (await getClientService()).create({ tenantId, name: "Sonoran Outdoor Co.", contactEmail: "sonoran@example.test" });
  const input = { tenantId, clientId: client.id, operatorId: "test-operator", runId: randomUUID(), correlationId: randomUUID(), leadScore: 70 };
  const started = await pipeline.executeClientPipelineWorkflow(input);
  expect(started.engineState).toBe("suspended");
  const suspended = { clientId: client.id, runId: input.runId, correlationId: input.correlationId, gateId: started.gates[0]!.id, mastraRunId: started.mastraRunId };
  const cold = await (await getClientService()).create({ tenantId, name: "Cold Lead Ltd.", contactEmail: "cold@example.test" });
  await pipeline.executeClientPipelineWorkflow({ tenantId, clientId: cold.id, operatorId: "test-operator", runId: randomUUID(), correlationId: randomUUID(), leadScore: 39 });

  const project = await getProjectModel().create({ tenantId, clientId: client.id, name: "Storefront rebuild", budget: 12000, spend: 9600.5, depositTotal: 1500, creditedDepositSessionIds: ["session-placeholder-1"], timelineStart: "2026-01-05", timelineEnd: "2026-03-31", githubRepo: "example-org/example-repo" });
  const projectId = project._id.toString();
  await getBudgetAlertModel().create({ tenantId, projectId, threshold: 80, spend: 9600.5, budget: 12000 });
  const task = await getTaskModel().create({
    tenantId, projectId, title: "Draft the sitemap", description: "", status: "in_progress", assignee: "Ada Example",
    mondayItemId: "9000001", linearIssueId: "linear-issue-placeholder",
    mondayLinkClaim: { token: randomUUID(), at: new Date("2026-12-01T10:00:00.000Z"), pending: true },
    linearAssignee: { name: "Ada Example", userId: "linear-user-placeholder", at: new Date("2026-12-01T09:58:00.000Z") },
    statusRevision: 3, mondayStatusRevision: 2, linearStatusRevision: 3, linearSeenAt: new Date("2026-12-01T09:59:00.000Z"),
    linearStatusSeenAt: new Date("2026-12-01T09:59:30.000Z"), linearAssigneeSeenAt: new Date("2026-12-01T09:58:00.000Z"),
  });
  const taskId = task._id.toString();
  const gate = await getPolicyGateModel().create({
    tenantId, actionType: "invoice_or_deposit", status: "approved", projectId, requestedBy: "test-operator", decidedBy: "test-operator",
    correlationId: randomUUID(), requestKey: "deposit-request-1", effectRan: true, effectStatus: "succeeded",
    payload: { amount: 1500, note: "Kick-off deposit", nested: { list: [1, 2.5, "three"], when: new Date("2026-12-02T00:00:00.000Z") } },
    effectReference: { provider: "stripe", id: "session-placeholder-1", url: "https://checkout.example.test/session-placeholder-1" },
    decidedAt: new Date("2026-12-02T09:30:00.000Z"),
  });
  // Two gates without a request key: the unique index is partial and must still allow them.
  for (const subject of ["Hello", "Hello again"]) {
    await getPolicyGateModel().create({ tenantId, actionType: "client_email", payload: { to: "sonoran@example.test", subject }, requestedBy: "test-operator", correlationId: randomUUID() });
  }
  await getDepositRequestModel().create({ tenantId, projectId, gateId: gate._id.toString(), sessionId: "session-placeholder-1", url: "https://checkout.example.test/session-placeholder-1", amount: 1500, currency: "usd", expiresAt: new Date("2026-12-03T09:30:00.000Z"), status: "paid" });
  await getWebhookEventModel().create({ provider: "stripe", eventId: "event-placeholder-1", status: "finished", claimId: randomUUID(), attempts: 1, startedAt: new Date("2026-12-02T09:31:00.000Z"), finishedAt: new Date("2026-12-02T09:31:01.000Z") });
  // Whole numbers and fractions together: Mongoose stores the first as int32 and the second as double.
  await getKnowledgeDocumentModel().create({ tenantId, sourceId: "handbook/onboarding", title: "Onboarding handbook", text: "Welcome the Client within one day.", excerpt: "Welcome the Client", url: "https://docs.example.test/onboarding", embedding: Array.from({ length: 64 }, (_, index) => (index % 8 === 0 ? index : Math.sin(index))), embeddingModel: "text-embedding-3-small" });
  await new (getAgentActionLogModel())({ tenantId, agentName: "Project Manager", toolName: "create_task", input: { title: "Draft the sitemap", options: { priority: 2 } }, output: { taskId, ok: true }, status: "success", correlationId: randomUUID(), projectId, taskId }).save();
  await getAgentRunModel().create({ tenantId, projectId, runId: randomUUID(), actorId: "test-operator", fixtureId: "synthetic-brief-v1", modelId: "injected-test-model", state: "completed", taskId, taskTitle: "Draft the sitemap", taskDescription: "Fictional", artifactId: new ObjectId().toString() });
  await getSpawnedAgentModel().create({ tenantId, projectId, specialization: "Accessibility reviewer", justification: "The Client asked for an audit", createdBy: "Project Manager" });
  await getChangeRequestModel().create({ tenantId, projectId, title: "Add a blog", scopeImpact: "Two templates", timelineImpact: "One week", budgetImpact: 1800, status: "approved", createdBy: "test-operator", createdByRole: "agency", agencyApprovedBy: "test-operator", clientApprovedBy: "client-user", decidedAt: new Date("2026-12-04T12:00:00.000Z") });
  await getDesignReviewModel().create({ tenantId, projectId, title: "Home page", assetUrl: "https://assets.example.test/home.png", figmaUrl: "https://www.figma.com/design/placeholderKey/Home", figmaFileKey: "placeholderKey", figmaFileName: "Home", notes: "First pass", annotation: "Move the call to action up", status: "annotated", decidedBy: "client-user", decidedAt: new Date("2026-12-05T12:00:00.000Z") });
  await getLinearSyncLogModel().create({ tenantId, taskId, linearIssueId: "linear-issue-placeholder", direction: "inbound", outcome: "conflict", message: "Linear state has no AgencyOS equivalent", rejectedFields: ["title"], details: { state: "canceled", attempts: 2 } });
  await getMondaySyncLogModel().create({ tenantId, taskId, mondayItemId: "9000001", direction: "outbound", outcome: "success", message: "Status mirrored", details: { column: "status" } });
  await getProjectArtifactModel().create({ tenantId, projectId, kind: "sow", title: "Statement of work", body: "Scope, timeline and budget." });
  await getUatChecklistModel().create({ tenantId, projectId, items: [{ label: "Checkout works", completed: true, completedBy: "client-user", completedAt: new Date("2026-12-06T08:00:00.000Z") }, { label: "Copy approved", completed: false }], signedOffAt: new Date("2026-12-06T09:00:00.000Z"), signedOffBy: "client-user" });
  return suspended;
};
