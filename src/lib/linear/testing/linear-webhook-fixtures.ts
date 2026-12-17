import { createHmac } from "node:crypto";

/**
 * Test-only. Linear Issue webhook deliveries shaped like the documented
 * payload, signed the way Linear signs them:
 * https://linear.app/developers/webhooks#data-change-events-payload
 * https://linear.app/developers/webhooks#securing-webhooks
 */

export const WEBHOOK_SECRET = "test-linear-webhook-secret";
export const NOW = Date.parse("2026-12-10T12:00:00.000Z");

export const LINEAR_ISSUE_ID = "2174add1-f7c8-44e3-bbf3-2d60b5ea8bc9";

export const LINEAR_STATES = {
  todo: { id: "50000000-0000-4000-8000-000000000002", name: "Todo", color: "#e2e2e2", type: "unstarted" },
  inProgress: { id: "50000000-0000-4000-8000-000000000004", name: "In Progress", color: "#f2c94c", type: "started" },
  done: { id: "50000000-0000-4000-8000-000000000006", name: "Done", color: "#5e6ad2", type: "completed" },
  canceled: { id: "50000000-0000-4000-8000-000000000007", name: "Canceled", color: "#95a2b3", type: "canceled" },
} as const;

export const LINEAR_USERS = {
  alice: { id: "a1a1a1a1-0000-4000-8000-000000000001", name: "Alice Doe", email: "alice@agency.test", url: "https://linear.app/example/profiles/alice", avatarUrl: null },
  bob: { id: "b2b2b2b2-0000-4000-8000-000000000002", name: "Bob Roe", email: "bob@agency.test", url: "https://linear.app/example/profiles/bob", avatarUrl: null },
} as const;

type State = (typeof LINEAR_STATES)[keyof typeof LINEAR_STATES];
type User = (typeof LINEAR_USERS)[keyof typeof LINEAR_USERS];

export type IssueUpdateOptions = {
  issueId?: string;
  title?: string;
  description?: string | null;
  state?: State;
  assignee?: User | null;
  updatedFrom?: Record<string, unknown>;
  createdAt?: string;
  /** The issue's version, `data.updatedAt`; `createdAt` when not given. */
  updatedAt?: string;
  webhookTimestamp?: number;
};

export const issueUpdatePayload = ({
  issueId = LINEAR_ISSUE_ID,
  title = "Draft homepage",
  description = "Agency scope",
  state = LINEAR_STATES.inProgress,
  assignee = LINEAR_USERS.alice,
  updatedFrom = { updatedAt: "2026-12-10T11:59:00.000Z", stateId: LINEAR_STATES.todo.id },
  createdAt = "2026-12-10T11:59:59.000Z",
  updatedAt = createdAt,
  webhookTimestamp = NOW,
}: IssueUpdateOptions = {}) => ({
  action: "update",
  actor: { id: LINEAR_USERS.bob.id, type: "user", name: LINEAR_USERS.bob.name, email: LINEAR_USERS.bob.email, url: LINEAR_USERS.bob.url },
  createdAt,
  data: {
    id: issueId,
    identifier: "ENG-123",
    number: 123,
    title,
    description,
    priority: 0,
    priorityLabel: "No priority",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt,
    teamId: "9cfb482a-81e3-4154-b5b9-2c805e70a02d",
    stateId: state.id,
    state,
    assigneeId: assignee?.id ?? null,
    assignee,
    labelIds: [],
    labels: [],
    subscriberIds: [],
    url: "https://linear.app/example/issue/ENG-123/draft-homepage",
  },
  type: "Issue",
  url: "https://linear.app/example/issue/ENG-123/draft-homepage",
  updatedFrom,
  organizationId: "dc844923-f9a4-40a3-825c-dea7747e57d6",
  webhookTimestamp,
  webhookId: "000042e3-d123-4980-b49f-8e140eef9329",
});

export const signLinearBody = (body: string, secret = WEBHOOK_SECRET) => ({
  rawBody: new TextEncoder().encode(body),
  signature: createHmac("sha256", secret).update(body).digest("hex"),
});

export const signedDelivery = (payload: unknown, secret = WEBHOOK_SECRET) =>
  signLinearBody(JSON.stringify(payload), secret);

