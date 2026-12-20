import type { IntegrationErrorDetails } from "@/lib/integrations/errors";
import {
  integrationRequest,
  readString,
  sanitizeProviderText,
  type IntegrationFetch,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import {
  LinearClientError,
  LinearIssueNotFoundError,
  type LinearClient,
  type LinearIssue,
} from "./linear-client";
import { readLinearTimestamp } from "./linear-timestamp";
import type { LinearIssueStatus, LinearOutboundIssue } from "./map-task";

export type LinearHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type LinearConfig = IntegrationValues<"linear">;

type Data = Record<string, unknown>;

type Operation = {
  name: string;
  kind: "query" | "mutation";
  document: string;
  variables: Record<string, unknown>;
  /** The root field of a lookup whose "invalid input" error means the entity is not there. */
  lookup?: string;
};

type GraphQLFailure = {
  explanation?: string;
  code?: string;
  type?: string;
  field?: string;
};

type LinearUser = {
  id: string;
  name: string;
  displayName: string;
  email: string;
};

type TeamStates = {
  id: string;
  key: string;
  stateIds: Partial<Record<LinearIssueStatus, string>>;
};

// https://linear.app/developers/graphql#endpoint
const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

// issueUpdate takes an issue's UUID or its identifier, such as ENG-123.
const ISSUE_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

// Linear's error codes are upper-case words, such as RATELIMITED.
const ERROR_CODE = /^[A-Z0-9_]{1,64}$/;

// WorkflowState.type is one of a fixed set of lower-case words, such as backlog.
const STATE_TYPE = /^[a-z_]{1,32}$/;

const MIRRORED_STATUSES: readonly LinearIssueStatus[] = [
  "unstarted",
  "started",
  "completed",
];

// `first` takes "Between 1 and 250" on every connection in the schema.
const STATES_PAGE_SIZE = 250;

// Two results are enough to tell one match from an ambiguous name.
const USER_MATCH_LIMIT = 2;

const ISSUE_FIELDS = `
      id
      identifier
      title
      description
      trashed
      state { type }
      assignee { id name displayName email }`;

// IssuePayload.issue is "The issue returned by the mutation, with its
// resulting values", and Issue.updatedAt is "When the resource was last
// meaningfully updated, in UTC": the version a push keeps, so Linear's
// webhook can tell its report of the push. Only the mutations select it.
// https://github.com/linear/linear/blob/b797096f0d5a3a53c88e6203da9b657542e9d776/packages/sdk/src/schema.graphql
const ANSWERED_ISSUE_FIELDS = `${ISSUE_FIELDS}
      updatedAt`;

const TEAM_STATES_QUERY = `query TeamWorkflowStates($teamId: String!, $first: Int!) {
  team(id: $teamId) {
    id
    key
    states(first: $first) {
      nodes { id type position }
      pageInfo { hasNextPage }
    }
  }
}`;

const USERS_BY_NAME_QUERY = `query UsersByName($name: String!, $first: Int!) {
  users(
    first: $first
    filter: {
      or: [
        { name: { eqIgnoreCase: $name } }
        { displayName: { eqIgnoreCase: $name } }
        { email: { eqIgnoreCase: $name } }
      ]
    }
  ) {
    nodes { id name displayName email }
  }
}`;

const ISSUE_QUERY = `query Issue($id: String!) {
  issue(id: $id) {${ISSUE_FIELDS}
  }
}`;

const ISSUE_CREATE_MUTATION = `mutation IssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
    issue {${ANSWERED_ISSUE_FIELDS}
    }
  }
}`;

const ISSUE_UPDATE_MUTATION = `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) {
    success
    issue {${ANSWERED_ISSUE_FIELDS}
    }
  }
}`;

const VIEWER_QUERY = `query Viewer($teamId: String!) {
  viewer { id name email }
  team(id: $teamId) { id key name }
}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Provider text may already end a sentence, or end in the ellipsis of a cut-off explanation.
const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

/**
 * Linear's errors follow the GraphQL format: an `errors` array whose items
 * carry `message`, `path` and `extensions`. The SDK prefers
 * `extensions.userPresentableMessage` and reads the kind from `extensions.type`:
 * https://linear.app/developers/graphql#error-handling
 * https://github.com/linear/linear/blob/master/packages/sdk/src/error.ts
 */
const firstFailure = (json: unknown): GraphQLFailure | undefined => {
  if (!isRecord(json) || !Array.isArray(json.errors)) return undefined;
  const [first] = json.errors as unknown[];
  if (first === undefined) return undefined;
  const code = readString(first, "extensions", "code");
  const path = isRecord(first) && Array.isArray(first.path) ? first.path : [];
  return {
    explanation:
      readString(first, "extensions", "userPresentableMessage")?.trim() ||
      readString(first, "message")?.trim() ||
      undefined,
    code: code !== undefined && ERROR_CODE.test(code) ? code : undefined,
    type: readString(first, "extensions", "type"),
    field: typeof path[0] === "string" ? path[0] : undefined,
  };
};

const hintFor = (
  failure: GraphQLFailure | undefined,
  status: number | undefined,
): string | undefined => {
  if (status === 401 || failure?.type === "authentication error") {
    return "Check that LINEAR_API_KEY is a current Linear personal API key.";
  }
  if (status === 403 || failure?.type === "forbidden") {
    return "Check that the API key's user can reach the team in LINEAR_TEAM_ID.";
  }
  if (failure?.field === "team") {
    return "Check LINEAR_TEAM_ID.";
  }
  return undefined;
};

const withHint = (message: string, hint: string | undefined): string =>
  hint === undefined ? message : `${sentence(message)} ${hint}`;

/**
 * Query.issue "fails if the issue does not exist or you cannot access it"
 * (schema.graphql), with the standard GraphQL error whose `path` names the
 * field. Linear does not document the error's code, so the lookup's own
 * field failing as "invalid input" (the SDK's InvalidInput type) is read as
 * the entity being gone; its only input is the id.
 */
const isMissingEntity = (
  operation: Operation,
  failure: GraphQLFailure | undefined,
): boolean =>
  operation.lookup !== undefined &&
  failure?.field === operation.lookup &&
  failure.type === "invalid input";

const missingEntityError = (
  operation: Operation,
  failure: GraphQLFailure | undefined,
  status: number,
  apiKey: string,
): LinearIssueNotFoundError =>
  new LinearIssueNotFoundError(
    sanitizeProviderText(
      `Linear has no ${operation.lookup} with that id: ${failure?.explanation ?? "no explanation given"}`,
      [apiKey],
    ),
    { status, code: failure?.code },
  );

const readApiKey = (config: LinearConfig): string => {
  const apiKey = config.LINEAR_API_KEY;
  if (!HEADER_VALUE.test(apiKey)) {
    throw new LinearClientError(
      "LINEAR_API_KEY contains a line break or another character that cannot be sent in a request header. Paste the key again.",
    );
  }
  return apiKey;
};

/**
 * Sends one GraphQL operation and returns its `data`. A query only reads, so
 * it is retried and never reported as something Linear may have done; a
 * mutation is sent once. Linear answers a failed field with HTTP 200 and an
 * `errors` array, so a 2xx is a success only when it has no errors.
 */
const linearRequest = async (
  config: LinearConfig,
  deps: LinearHttpClientDeps,
  operation: Operation,
): Promise<Data> => {
  const apiKey = readApiKey(config);
  const isQuery = operation.kind === "query";
  // describeFailure runs just before createError for every HTTP failure, so
  // this holds the GraphQL error of the attempt being reported.
  let failed: GraphQLFailure | undefined;

  const response = await integrationRequest({
    service: "linear",
    method: "POST",
    url: LINEAR_GRAPHQL_URL,
    // A personal API key travels in Authorization without a Bearer prefix:
    // https://linear.app/developers/graphql#personal-api-keys
    headers: { authorization: apiKey, "content-type": "application/json" },
    body: JSON.stringify({
      query: operation.document,
      variables: operation.variables,
    }),
    retry: isQuery ? "safe" : "never",
    secrets: [apiKey],
    describeFailure: (failure) => {
      failed = firstFailure(failure.json);
      return failed?.explanation;
    },
    createError: (message: string, details: IntegrationErrorDetails) => {
      const failure = details.status === undefined ? undefined : failed;
      if (details.status !== undefined && details.status < 500 && isMissingEntity(operation, failure)) {
        return missingEntityError(operation, failure, details.status, apiKey);
      }
      // https://linear.app/developers/rate-limiting#handling-rate-limit-errors
      const waited =
        details.status === 429 && details.retryAfterSeconds !== undefined
          ? `${sentence(message)} Linear asks to wait ${details.retryAfterSeconds} seconds before trying again.`
          : message;
      return new LinearClientError(
        withHint(waited, hintFor(failure, details.status)),
        {
          ...details,
          code: failure?.code,
          outcome: isQuery ? "not_performed" : details.outcome,
        },
      );
    },
    fetch: deps.fetch,
    sleep: deps.sleep,
  });

  const failure = firstFailure(response.json);
  const data =
    isRecord(response.json) && isRecord(response.json.data)
      ? response.json.data
      : undefined;

  // A failure inside an entity that did come back is not a missing entity.
  if (isMissingEntity(operation, failure) && data?.[operation.lookup ?? ""] == null) {
    throw missingEntityError(operation, failure, response.status, apiKey);
  }

  if (failure !== undefined) {
    // "GraphQL queries can partially succeed with a 200 HTTP status, returning
    // some data while including errors for failed fields", so a mutation that
    // still returned its payload may have been carried out.
    const reached =
      !isQuery &&
      data !== undefined &&
      Object.values(data).some((value) => value !== null);
    throw new LinearClientError(
      withHint(
        sanitizeProviderText(
          `Linear refused ${operation.name}: ${failure.explanation ?? "no explanation given"}`,
          [apiKey],
        ),
        hintFor(failure, undefined),
      ),
      {
        status: response.status,
        code: failure.code,
        outcome: reached ? "unknown" : "not_performed",
        retryable: failure.code === "RATELIMITED",
      },
    );
  }

  if (data === undefined) {
    throw new LinearClientError(
      isQuery
        ? `Linear answered ${operation.name} without a result.`
        : `Linear accepted ${operation.name} but its answer could not be read. Check the issue in Linear before saving again.`,
      {
        status: response.status,
        outcome: isQuery ? "not_performed" : "unknown",
      },
    );
  }
  return data;
};

const readUser = (value: unknown): LinearUser | undefined => {
  const id = readString(value, "id");
  const name = readString(value, "name");
  const displayName = readString(value, "displayName");
  const email = readString(value, "email");
  return id && name !== undefined && displayName !== undefined && email !== undefined
    ? { id, name, displayName, email }
    : undefined;
};

const matchesName = (user: LinearUser, name: string): boolean => {
  const wanted = name.toLowerCase();
  return [user.name, user.displayName, user.email].some(
    (candidate) => candidate.toLowerCase() === wanted,
  );
};

const unreadable = (operation: string, what: string): LinearClientError =>
  new LinearClientError(`Linear answered ${operation} without ${what}.`);

/** Linear has no AgencyOS name, so the returned assignee is the Linear user's email. */
const assigneeOf = (
  user: LinearUser | null,
  requested: string | null | undefined,
): string | null => {
  if (user === null) return null;
  if (typeof requested === "string" && matchesName(user, requested.trim())) {
    return requested;
  }
  return user.email || user.displayName || user.name;
};

type IssueAnswer = {
  requestedAssignee: string | null | undefined;
  /** Linear has carried out a mutation. */
  acted: boolean;
  /** The call asked for a status; otherwise a state AgencyOS does not map is answered as null. */
  statusSent: boolean;
};

/**
 * Maps an issue Linear returned to the port. After a mutation Linear has
 * already acted, so anything missing is reported as `unknown`, never as a
 * refusal. A state AgencyOS does not map is an error only when the call asked
 * for a status: then Linear holds another one than AgencyOS sent.
 */
const toLinearIssue = (
  value: unknown,
  operation: string,
  { requestedAssignee, acted, statusSent }: IssueAnswer,
): LinearIssue => {
  const outcome = acted ? "unknown" : "not_performed";
  const fail = (what: string) =>
    new LinearClientError(
      acted
        ? `Linear carried out ${operation} but answered without ${what}. Check the issue in Linear before saving again.`
        : `Linear answered ${operation} without ${what}.`,
      { outcome },
    );

  if (!isRecord(value)) throw fail("the issue");
  const id = readString(value, "id");
  const title = readString(value, "title");
  const description =
    value.description === null ? "" : readString(value, "description");
  const stateType = readString(value, "state", "type");
  if (!id) throw fail("the issue id");
  if (title === undefined) throw fail("the issue title");
  if (description === undefined) throw fail("the issue description");
  if (stateType === undefined) throw fail("the issue status");

  const status = MIRRORED_STATUSES.find((candidate) => candidate === stateType) ?? null;
  if (status === null && statusSent) {
    const label = sanitizeProviderText(readString(value, "identifier") ?? id);
    const kind = STATE_TYPE.test(stateType)
      ? `of type "${stateType}", which AgencyOS does not mirror`
      : "of a type AgencyOS cannot read";
    throw new LinearClientError(
      acted
        ? `Linear saved issue ${label}, but its status is ${kind}.`
        : `Linear issue ${label} has a status ${kind}.`,
      { outcome },
    );
  }

  let assignee: LinearUser | null = null;
  if (value.assignee !== null) {
    const user = readUser(value.assignee);
    if (user === undefined) throw fail("a readable assignee");
    assignee = user;
  }

  // A version that cannot be read is not an error: the push keeps none.
  const updatedAt = acted ? readLinearTimestamp(value.updatedAt) : undefined;
  return {
    id,
    title,
    description,
    status,
    assignee: assigneeOf(assignee, requestedAssignee),
    assigneeId: assignee?.id ?? null,
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
};

const readTeamStates = async (
  config: LinearConfig,
  deps: LinearHttpClientDeps,
): Promise<TeamStates> => {
  const operation = "TeamWorkflowStates";
  // Team.states lists the team's statuses; WorkflowState.type is "One of
  // triage, backlog, unstarted, started, completed, canceled, duplicate":
  // https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql
  const data = await linearRequest(config, deps, {
    name: operation,
    kind: "query",
    document: TEAM_STATES_QUERY,
    variables: { teamId: config.LINEAR_TEAM_ID, first: STATES_PAGE_SIZE },
  });

  const team = data.team;
  const id = readString(team, "id");
  const rawKey = readString(team, "key");
  const key = rawKey === undefined ? undefined : sanitizeProviderText(rawKey);
  if (!isRecord(team) || !id || !key) {
    throw unreadable(operation, "the team in LINEAR_TEAM_ID");
  }
  const states = team.states;
  const nodes = isRecord(states) ? states.nodes : undefined;
  if (!isRecord(states) || !Array.isArray(nodes)) {
    throw unreadable(operation, "the team's statuses");
  }
  const hasNextPage = isRecord(states.pageInfo)
    ? states.pageInfo.hasNextPage
    : undefined;
  if (typeof hasNextPage !== "boolean") {
    throw unreadable(operation, "the team's statuses");
  }
  if (hasNextPage) {
    throw new LinearClientError(
      `Linear team ${key} has more than ${STATES_PAGE_SIZE} statuses, so AgencyOS cannot tell which one to use.`,
    );
  }

  // A team can have several statuses of one type; the first in the workflow wins.
  const chosen: Partial<Record<LinearIssueStatus, { id: string; position: number }>> = {};
  for (const node of nodes) {
    const stateId = readString(node, "id");
    const type = readString(node, "type");
    const position = isRecord(node) ? node.position : undefined;
    if (!stateId || type === undefined || typeof position !== "number") {
      throw unreadable(operation, "a readable status");
    }
    const status = MIRRORED_STATUSES.find((candidate) => candidate === type);
    if (status === undefined) continue;
    const current = chosen[status];
    if (current === undefined || position < current.position) {
      chosen[status] = { id: stateId, position };
    }
  }

  return {
    id,
    key,
    stateIds: Object.fromEntries(
      Object.entries(chosen).map(([status, state]) => [status, state.id]),
    ),
  };
};

/** The one active Linear user whose name, display name or email is `name`, ignoring case. */
const findUserId = async (
  config: LinearConfig,
  deps: LinearHttpClientDeps,
  name: string,
): Promise<string | null> => {
  const operation = "UsersByName";
  // Query.users excludes disabled accounts unless includeDisabled is true; eqIgnoreCase
  // "Matches the full string, ignoring case": https://linear.app/developers/filtering
  const data = await linearRequest(config, deps, {
    name: operation,
    kind: "query",
    document: USERS_BY_NAME_QUERY,
    variables: { name, first: USER_MATCH_LIMIT },
  });

  const nodes = isRecord(data.users) ? data.users.nodes : undefined;
  if (!Array.isArray(nodes)) throw unreadable(operation, "a list of users");
  const users = nodes.map(readUser);
  if (users.some((user) => user === undefined)) {
    throw unreadable(operation, "a readable user");
  }
  const [only] = users;
  return users.length === 1 && only !== undefined && matchesName(only, name)
    ? only.id
    : null;
};

/** IssuePayload is `{ success, issue }`; success false means Linear did not act. */
const toPayloadIssue = (
  payload: unknown,
  operation: string,
  answer: Omit<IssueAnswer, "acted">,
): LinearIssue => {
  if (!isRecord(payload) || typeof payload.success !== "boolean") {
    throw new LinearClientError(
      `Linear accepted ${operation} but its answer could not be read. Check the issue in Linear before saving again.`,
      { outcome: "unknown" },
    );
  }
  if (!payload.success) {
    throw new LinearClientError(`Linear did not carry out ${operation}.`);
  }
  return toLinearIssue(payload.issue, operation, { ...answer, acted: true });
};

const requireTitle = (title: string): string => {
  if (title.trim().length === 0) {
    throw new LinearClientError("A Linear issue needs a title.");
  }
  return title;
};

export const createLinearHttpClient = (
  config: LinearConfig,
  deps: LinearHttpClientDeps = {},
): LinearClient => {
  let teamStates: Promise<TeamStates> | undefined;

  const loadTeamStates = (): Promise<TeamStates> => {
    teamStates ??= readTeamStates(config, deps).catch((error: unknown) => {
      teamStates = undefined;
      throw error;
    });
    return teamStates;
  };

  const stateIdFor = async (status: LinearIssueStatus): Promise<string> => {
    const team = await loadTeamStates();
    const stateId = team.stateIds[status];
    if (stateId === undefined) {
      throw new LinearClientError(
        `Linear team ${team.key} has no status of type "${status}". Add one to the team's workflow or check LINEAR_TEAM_ID.`,
      );
    }
    return stateId;
  };

  const readIssue = async (id: string): Promise<Data> => {
    // https://linear.app/developers/graphql#queries-and-mutations
    const data = await linearRequest(config, deps, {
      name: "issue",
      kind: "query",
      document: ISSUE_QUERY,
      variables: { id },
      lookup: "issue",
    });
    if (!isRecord(data.issue)) throw unreadable("issue", "the issue");
    // Deleting an issue in Linear moves it to the trash for 30 days, where
    // the query still finds it: "true for a trashed issue, null otherwise".
    if (data.issue.trashed === true) {
      const label = sanitizeProviderText(readString(data.issue, "identifier") ?? id);
      throw new LinearIssueNotFoundError(`Linear issue ${label} is in the trash.`);
    }
    return data.issue;
  };

  /**
   * The `assigneeId` to send: the matching user, null to unassign, or nothing
   * when the name matches no Linear user or more than one.
   */
  const assigneeInput = async (
    assignee: string | null,
  ): Promise<{ assigneeId?: string | null }> => {
    if (assignee === null) return { assigneeId: null };
    const name = assignee.trim();
    if (name.length === 0) return {};
    const userId = await findUserId(config, deps, name);
    return userId === null ? {} : { assigneeId: userId };
  };

  /** Adds the user a requested name matched, read from the input already sent: no request. */
  const withMatch = (
    issue: LinearIssue,
    requested: string | null | undefined,
    input: { assigneeId?: string | null },
  ): LinearIssue =>
    typeof requested === "string" ? { ...issue, matchedAssigneeId: input.assigneeId ?? null } : issue;

  return {
    findUserId: async (name) => {
      const wanted = name.trim();
      return wanted.length === 0 ? null : findUserId(config, deps, wanted);
    },

    createIssue: async (input: LinearOutboundIssue) => {
      const title = requireTitle(input.title);
      const team = await loadTeamStates();
      const stateId = await stateIdFor(input.status);
      const assignee = await assigneeInput(input.assignee);

      // Not idempotent, so integrationRequest sends it once.
      // https://linear.app/developers/graphql#creating-and-editing-issues
      const data = await linearRequest(config, deps, {
        name: "issueCreate",
        kind: "mutation",
        document: ISSUE_CREATE_MUTATION,
        variables: {
          input: {
            teamId: team.id,
            title,
            description: input.description,
            stateId,
            ...assignee,
          },
        },
      });
      const issue = toPayloadIssue(data.issueCreate, "issueCreate", {
        requestedAssignee: input.assignee,
        statusSent: true,
      });
      return withMatch(issue, input.assignee, assignee);
    },

    updateIssue: async (id, input) => {
      if (!ISSUE_ID.test(id)) {
        throw new LinearClientError(
          "That is not a Linear issue id. Use the issue's UUID or its identifier, such as ENG-123.",
        );
      }

      const changes: Record<string, unknown> = {};
      if (input.title !== undefined) changes.title = requireTitle(input.title);
      if (input.description !== undefined) changes.description = input.description;
      const answer = { requestedAssignee: input.assignee, statusSent: input.status !== undefined };

      // Read first, whatever is given: issueUpdate also acts on an archived
      // issue (IssueUpdateInput.trashed in schema.graphql), so only this read
      // tells an issue in the trash, or deleted, from one to write to.
      const current = await readIssue(id);
      // Moving an issue to the first status of the type it already has would
      // undo a step taken in Linear, such as In Review back to In Progress.
      if (input.status !== undefined && readString(current, "state", "type") !== input.status) {
        changes.stateId = await stateIdFor(input.status);
      }
      const assignee = input.assignee === undefined ? {} : await assigneeInput(input.assignee);
      Object.assign(changes, assignee);

      if (Object.keys(changes).length === 0) {
        // Nothing to change, so answer with the issue instead of sending an empty update.
        const issue = toLinearIssue(current, "issue", { ...answer, acted: false });
        return withMatch(issue, input.assignee, assignee);
      }

      // Omitted fields keep their values. Not idempotent, so integrationRequest sends it once.
      // https://linear.app/developers/graphql#creating-and-editing-issues
      const data = await linearRequest(config, deps, {
        name: "issueUpdate",
        kind: "mutation",
        document: ISSUE_UPDATE_MUTATION,
        variables: { id, input: changes },
      });
      const issue = toPayloadIssue(data.issueUpdate, "issueUpdate", answer);
      return withMatch(issue, input.assignee, assignee);
    },
  };
};

/**
 * Reads who the API key belongs to and the team it will write to. Creates,
 * changes and bills nothing.
 */
export const verifyLinearConnection = async (
  config: LinearConfig,
  deps: LinearHttpClientDeps = {},
): Promise<{ account: string }> => {
  const operation = "Viewer";
  // https://linear.app/developers/graphql#queries-and-mutations
  const data = await linearRequest(config, deps, {
    name: operation,
    kind: "query",
    document: VIEWER_QUERY,
    variables: { teamId: config.LINEAR_TEAM_ID },
  });

  const user =
    readString(data.viewer, "email")?.trim() ||
    readString(data.viewer, "name")?.trim();
  const team = readString(data.team, "key")?.trim();
  if (!user) throw unreadable(operation, "the account of LINEAR_API_KEY");
  if (!team) throw unreadable(operation, "the team in LINEAR_TEAM_ID");
  return {
    account: sanitizeProviderText(`${user} in team ${team}`, [
      config.LINEAR_API_KEY,
    ]),
  };
};
