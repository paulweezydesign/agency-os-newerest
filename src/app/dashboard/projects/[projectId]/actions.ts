"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import {
  handleCreateArtifact,
  handleSendSow,
} from "@/lib/project-artifacts/artifacts-api";
import { getArtifactService } from "@/lib/project-artifacts/get-artifact-service";
import type { ArtifactKind } from "@/lib/project-artifacts/schemas";
import {
  handleBindGithubRepo,
  handleRecordProjectSpend,
} from "@/lib/projects/projects-api";
import { getProjectService } from "@/lib/projects/get-project-service";
import {
  handleCreateTask,
  handleUpdateTask,
} from "@/lib/tasks/tasks-api";
import { getTaskService } from "@/lib/tasks/get-task-service";

export type TaskActionState = {
  error?: string;
};

export type SpendActionState = {
  error?: string;
  /** The submitted value was refused, as opposed to a failure that is not the field's. */
  invalid?: true;
};

export type GithubBindActionState = {
  error?: string;
  /** The submitted value was refused, as opposed to a failure that is not the field's. */
  invalid?: true;
};

export type ArtifactActionState = {
  error?: string;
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
  // Refuse before opening storage, as the API routes do; the handler checks again.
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

  return {
    error: "error" in result.body ? result.body.error : "Unable to create task",
  };
};

export const updateTaskStatusAction = async (
  projectId: string,
  taskId: string,
  status: "todo" | "in_progress" | "done",
): Promise<void> => {
  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
  if (getApiSessionAccessError(session)) return;
  const service = await getTaskService();
  const headers = new Headers({
    "x-correlation-id": randomUUID(),
  });

  await handleUpdateTask({
    session,
    service,
    taskId,
    body: { status },
    headers,
  });

  revalidatePath(`/dashboard/projects/${projectId}`);
};

export const recordProjectSpendAction = async (
  projectId: string,
  _prev: SpendActionState,
  formData: FormData,
): Promise<SpendActionState> => {
  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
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
    error:
      "error" in result.body ? result.body.error : "Unable to record spend",
    ...(result.status === 400 ? { invalid: true } : {}),
  };
};

export const bindGithubRepoAction = async (
  projectId: string,
  _prev: GithubBindActionState,
  formData: FormData,
): Promise<GithubBindActionState> => {
  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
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
    error:
      "error" in result.body
        ? result.body.error
        : "Unable to bind GitHub repo",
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
    return { error: "Invalid artifact kind" };
  }

  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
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

  return {
    error:
      "error" in result.body ? result.body.error : "Unable to create artifact",
  };
};

export const sendSowAction = async (
  projectId: string,
  artifactId: string,
): Promise<SowSendActionState> => {
  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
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
