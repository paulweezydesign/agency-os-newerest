"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { auth } from "@/auth";
import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import {
  handleCreateArtifact,
  handleSendSow,
  handleUpdateBrief,
} from "@/lib/project-artifacts/artifacts-api";
import {
  fieldErrorSummary,
  invalidRequestBody,
  refusedState,
  type FieldErrors,
} from "@/lib/forms/field-errors";
import { getBriefIntakeService } from "@/lib/project-artifacts/get-brief-intake-service";
import { getArtifactService } from "@/lib/project-artifacts/get-artifact-service";
import { briefLines, type ArtifactKind } from "@/lib/project-artifacts/schemas";
import {
  handleBindGithubRepo,
  handleRecordProjectSpend,
} from "@/lib/projects/projects-api";
import { ProjectNotFoundError } from "@/lib/projects/project-service";
import { getProjectService } from "@/lib/projects/get-project-service";
import {
  handleCreateTask,
  handleUpdateTask,
} from "@/lib/tasks/tasks-api";
import { getTaskService } from "@/lib/tasks/get-task-service";
import { handleStartDeposit } from "@/lib/stripe/deposits-api";
import { getDepositService } from "@/lib/stripe/get-deposit-service";
import { STRIPE_MAX_AMOUNT_CENTS } from "@/lib/stripe/stripe-client";
import { formatUsd } from "./deposit-display";

export type TaskActionState = {
  error?: string;
  /** What is wrong with each refused field, shown next to it. */
  fieldErrors?: FieldErrors;
};

export type SpendActionState = {
  error?: string;
  /** What is wrong with each refused field, shown next to it. */
  fieldErrors?: FieldErrors;
  /** The submitted value was refused, as opposed to a failure that is not the field's. */
  invalid?: true;
};

export type DepositActionState = {
  error?: string;
  /** The submitted value was refused, as opposed to a failure that is not the field's. */
  invalid?: true;
  success?: string;
};

export type GithubBindActionState = {
  error?: string;
  /** What is wrong with each refused field, shown next to it. */
  fieldErrors?: FieldErrors;
  /** The submitted value was refused, as opposed to a failure that is not the field's. */
  invalid?: true;
};

export type ArtifactActionState = {
  error?: string;
  /** What is wrong with each refused field, shown next to it. */
  fieldErrors?: FieldErrors;
};

export type StructuredBriefActionState = ArtifactActionState & {
  success?: string;
};

export type SowSendActionState = {
  error?: string;
  success?: string;
};

export const createTaskAction = async (
  projectId: string,
  _prev: TaskActionState,
  formData: FormData,
): Promise<TaskActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getTaskService();
  const headers = new Headers({
    "x-correlation-id": randomUUID(),
  });
  const assigneeRaw = String(formData.get("assignee") ?? "").trim();
  const result = await handleCreateTask({
    session,
    service,
    projectId,
    body: {
      title: String(formData.get("title") ?? ""),
      description: String(formData.get("description") ?? ""),
      assignee: assigneeRaw.length > 0 ? assigneeRaw : null,
    },
    headers,
  });

  if (result.status === 201) {
    revalidatePath(`/dashboard/projects/${projectId}`);
    return {};
  }

  // Saved without its audit entry: the board shows the Task beside the message.
  if (result.status === 503) revalidatePath(`/dashboard/projects/${projectId}`);
  return refusedState(result.body, "Unable to create task");
};

export const updateTaskStatusAction = async (
  projectId: string,
  taskId: string,
  status: "todo" | "in_progress" | "done",
): Promise<TaskActionState | undefined> => {
  const session = toAuthSession(await auth());
  if (getApiSessionAccessError(session)) return;
  const service = await getTaskService();
  const headers = new Headers({
    "x-correlation-id": randomUUID(),
  });

  const result = await handleUpdateTask({
    session,
    service,
    taskId,
    body: { status },
    headers,
  });

  revalidatePath(`/dashboard/projects/${projectId}`);
  // A refused move leaves the Task where it was. A move saved without its audit
  // entry (503) shows on the board beside the message.
  if (result.status !== 200) return refusedState(result.body, "Unable to move task");
};

export const recordProjectSpendAction = async (
  projectId: string,
  _prev: SpendActionState,
  formData: FormData,
): Promise<SpendActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getProjectService();
  const result = await handleRecordProjectSpend({
    session,
    service,
    projectId,
    body: {
      amount: formData.get("amount"),
    },
    headers: new Headers({ "x-correlation-id": randomUUID() }),
  });

  if (result.status === 200) {
    revalidatePath(`/dashboard/projects/${projectId}`);
    return {};
  }

  return {
    ...refusedState(result.body, "Unable to record spend"),
    ...(result.status === 400 ? { invalid: true } : {}),
  };
};

// Every amount the Deposit route refuses: not above 0, a fraction of a cent, or more than Stripe can charge.
const AMOUNT_REFUSED = `Enter an amount in dollars and cents, from $0.01 to ${formatUsd(STRIPE_MAX_AMOUNT_CENTS / 100)}.`;

/**
 * Asks for a Deposit: opens an `invoice_or_deposit` policy gate for the amount.
 * Nothing goes to Stripe until an operator approves the gate.
 */
export const requestDepositAction = async (
  projectId: string,
  _prev: DepositActionState,
  formData: FormData,
): Promise<DepositActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const result = await handleStartDeposit({
    session,
    deposits: await getDepositService(),
    projectId,
    body: { amount: formData.get("amount"), requestKey: formData.get("requestKey") ?? undefined },
  });

  if (result.status === 201) {
    revalidatePath(`/dashboard/projects/${projectId}`);
    revalidatePath("/dashboard/policy-gates");
    return { success: "Deposit requested. Approve it in the approval queue to create the Checkout link." };
  }

  return {
    error:
      result.status === 400
        ? AMOUNT_REFUSED
        : "error" in result.body
          ? result.body.error
          : "Unable to request a Deposit",
    ...(result.status === 400 ? { invalid: true } : {}),
  };
};

export const bindGithubRepoAction = async (
  projectId: string,
  _prev: GithubBindActionState,
  formData: FormData,
): Promise<GithubBindActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getProjectService();
  const result = await handleBindGithubRepo({
    session,
    service,
    projectId,
    body: {
      githubRepo: String(formData.get("githubRepo") ?? ""),
    },
    headers: new Headers({ "x-correlation-id": randomUUID() }),
  });

  if (result.status === 200) {
    revalidatePath(`/dashboard/projects/${projectId}`);
    return {};
  }

  return {
    ...refusedState(result.body, "Unable to bind GitHub repo"),
    ...(result.status === 400 ? { invalid: true } : {}),
  };
};

const parseArtifactKind = (value: FormDataEntryValue | null): ArtifactKind | null => {
  switch (value) {
    case "brief":
    case "sow":
    case "mvp_scaffold":
      return value;
    default:
      return null;
  }
};

export const createArtifactAction = async (
  projectId: string,
  _prev: ArtifactActionState,
  formData: FormData,
): Promise<ArtifactActionState> => {
  const kind = parseArtifactKind(formData.get("kind"));
  if (!kind) {
    const fieldErrors = { kind: "Choose one of the listed kinds." };
    return { error: fieldErrorSummary(fieldErrors), fieldErrors };
  }

  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getArtifactService();
  const result = await handleCreateArtifact({
    session,
    service,
    projectId,
    kind,
    body: {
      title: String(formData.get("title") ?? ""),
      body: String(formData.get("body") ?? ""),
    },
    headers: new Headers({ "x-correlation-id": randomUUID() }),
  });

  if (result.status === 201) {
    revalidatePath(`/dashboard/projects/${projectId}`);
    return {};
  }

  return refusedState(result.body, "Unable to create artifact");
};

export const generateStructuredBriefAction = async (
  projectId: string,
  _prev: StructuredBriefActionState,
  formData: FormData,
): Promise<StructuredBriefActionState> => {
  const session = toAuthSession(await auth());
  const access = resolveOperatorApiAccess(session);
  if (access.status === "unauthenticated") return { error: "Unauthorized" };
  if (access.status === "forbidden") return { error: "Forbidden" };

  try {
    const service = await getBriefIntakeService();
    await service.generate({
      tenantId: access.context.tenantId,
      projectId,
      source: String(formData.get("source") ?? ""),
      correlationId: randomUUID(),
      actorName: access.context.role,
    });
    revalidatePath("/dashboard/projects/" + projectId);
    return { success: "Structured brief generated. Review and edit it below." };
  } catch (error) {
    if (error instanceof ZodError && error.issues.some(issue => issue.path[0] === "source")) {
      return refusedState(invalidRequestBody(error), "Unable to generate structured brief");
    }
    if (error instanceof ProjectNotFoundError) return { error: "Project not found" };
    console.error(
      "[project-artifacts] structured brief generation failed: " +
        (error instanceof Error ? error.name : "unknown error"),
    );
    return {
      error: "The brief could not be generated. Your source text is still here. Try again.",
    };
  }
};

export const updateStructuredBriefAction = async (
  projectId: string,
  artifactId: string,
  _prev: StructuredBriefActionState,
  formData: FormData,
): Promise<StructuredBriefActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getArtifactService();
  const result = await handleUpdateBrief({
    session,
    service,
    projectId,
    body: {
      artifactId,
      title: String(formData.get("title") ?? ""),
      structuredBrief: {
        objectives: briefLines(formData.get("objectives")),
        deliverables: briefLines(formData.get("deliverables")),
        constraints: briefLines(formData.get("constraints")),
        assumptions: briefLines(formData.get("assumptions")),
        risks: briefLines(formData.get("risks")),
        unansweredQuestions: briefLines(formData.get("unansweredQuestions")),
      },
    },
    headers: new Headers({ "x-correlation-id": randomUUID() }),
  });

  if (result.status === 200) {
    revalidatePath("/dashboard/projects/" + projectId);
    return { success: "Brief saved." };
  }

  return refusedState(result.body, "Unable to save structured brief");
};

export const sendSowAction = async (
  projectId: string,
  artifactId: string,
): Promise<SowSendActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getArtifactService();
  const result = await handleSendSow({
    session,
    service,
    projectId,
    body: { artifactId },
    headers: new Headers({ "x-correlation-id": randomUUID() }),
  });

  if (result.status === 200) {
    revalidatePath(`/dashboard/projects/${projectId}`);
    revalidatePath("/dashboard/policy-gates");
    return { success: "SOW queued for approval. Nothing is sent until it is approved." };
  }

  return {
    error: "error" in result.body ? result.body.error : "Unable to queue the SOW.",
  };
};
