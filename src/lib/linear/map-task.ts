import { sanitizeProviderText } from "@/lib/integrations/http";
import {
  isAcceptedTrackerAssignee,
  type Task,
  type TaskStatus,
} from "@/lib/tasks/schemas";
import type {
  LinearIssueUpdateEvent,
  LinearWebhookUser,
} from "./linear-webhook-schemas";

export type LinearIssueStatus = "unstarted" | "started" | "completed";

export type LinearOutboundIssue = {
  title: string;
  description: string;
  status: LinearIssueStatus;
  assignee: string | null;
};

export type LinearInboundPatch = {
  status?: TaskStatus;
  assignee?: string | null;
};

export type LinearInboundChange = {
  /** Only the mirrored fields that changed in Linear and differ from the Task. */
  patch: LinearInboundPatch;
  /** AgencyOS-owned fields that were edited in Linear and are not applied. */
  rejectedFields: Array<"title" | "description">;
  /** Changes in Linear that have no AgencyOS equivalent and are not applied. */
  conflicts: string[];
};

const agencyStatusToLinear = (status: TaskStatus): LinearIssueStatus => {
  switch (status) {
    case "todo":
      return "unstarted";
    case "in_progress":
      return "started";
    case "done":
      return "completed";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
};

/** Linear's backlog, triage, canceled and duplicate states have no AgencyOS status. */
const linearStateTypeToAgency = (type: string): TaskStatus | undefined => {
  switch (type) {
    case "unstarted":
      return "todo";
    case "started":
      return "in_progress";
    case "completed":
      return "done";
    default:
      return undefined;
  }
};

/**
 * Matches a Linear user to the Task's assignee the way the Linear adapter does
 * outbound: the AgencyOS name is kept when it is the user's name or email,
 * ignoring case; otherwise the user is named by email. The webhook carries no
 * display name.
 */
const linearUserToAssignee = (
  user: LinearWebhookUser,
  current: string | null,
): string => {
  const wanted = current?.trim().toLowerCase();
  const matches =
    wanted !== undefined &&
    [user.name, user.email].some((candidate) => candidate.toLowerCase() === wanted);
  return matches && current !== null ? current : user.email || user.name;
};

const changed = (event: LinearIssueUpdateEvent, ...properties: string[]): boolean =>
  properties.some((property) => Object.hasOwn(event.updatedFrom, property));

export const mapAgencyTaskToLinear = (task: Task): LinearOutboundIssue => ({
  title: task.title,
  description: task.description,
  status: agencyStatusToLinear(task.status),
  assignee: task.assignee,
});

/**
 * What a Linear issue update means for its Task. Only properties listed in
 * `updatedFrom` changed in Linear, so a status change never touches the
 * assignee, and a value AgencyOS already holds is left out of the patch.
 */
export const mapLinearIssueUpdate = (
  event: LinearIssueUpdateEvent,
  task: Pick<Task, "title" | "description" | "status" | "assignee">,
): LinearInboundChange => {
  const issue = event.data;
  const patch: LinearInboundPatch = {};
  const rejectedFields: LinearInboundChange["rejectedFields"] = [];
  const conflicts: string[] = [];

  if (changed(event, "stateId")) {
    const status = linearStateTypeToAgency(issue.state.type);
    if (status === undefined) {
      conflicts.push(
        `Linear status "${sanitizeProviderText(issue.state.name)}" has no AgencyOS equivalent, so the Task status was left as it is`,
      );
    } else if (status !== task.status) {
      patch.status = status;
    }
  }

  if (changed(event, "assigneeId")) {
    if (issue.assignee) {
      const assignee = linearUserToAssignee(issue.assignee, task.assignee);
      if (assignee !== task.assignee && isAcceptedTrackerAssignee(assignee)) {
        patch.assignee = assignee;
      } else if (assignee !== task.assignee) {
        conflicts.push(
          "The Linear assignee is not a single-line name or email of at most 254 characters, so the Task assignee was left as it is",
        );
      }
    } else if (issue.assigneeId) {
      conflicts.push(
        "Linear did not name the new assignee, so the Task assignee was left as it is",
      );
    } else if (task.assignee !== null) {
      patch.assignee = null;
    }
  }

  if (changed(event, "title") && issue.title !== task.title) {
    rejectedFields.push("title");
  }
  if (
    changed(event, "description", "descriptionData") &&
    (issue.description ?? "") !== task.description
  ) {
    rejectedFields.push("description");
  }

  return { patch, rejectedFields, conflicts };
};
