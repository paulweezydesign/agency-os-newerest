import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { getConnectedLinearClient, getLinearClient } from "./get-linear-client";
import { LinearClientError, LinearIssueNotFoundError } from "./linear-client";
import {
  createLinearHttpClient,
  verifyLinearConnection,
} from "./linear-http-client";

const API_KEY = "test-token";
// The team id of the getting-started examples.
const TEAM_ID = "9cfb482a-81e3-4154-b5b9-2c805e70a02d";
const config = { LINEAR_API_KEY: API_KEY, LINEAR_TEAM_ID: TEAM_ID };

const ISSUE_ID = "2f6e3c4a-7b1d-4e5f-9a8b-0c1d2e3f4a5b";
const ALICE_ID = "a1a1a1a1-0000-4000-8000-000000000001";
const BOB_ID = "b2b2b2b2-0000-4000-8000-000000000002";
const STATE = {
  backlog: "50000000-0000-4000-8000-000000000001",
  todo: "50000000-0000-4000-8000-000000000002",
  ready: "50000000-0000-4000-8000-000000000003",
  inProgress: "50000000-0000-4000-8000-000000000004",
  inReview: "50000000-0000-4000-8000-000000000005",
  done: "50000000-0000-4000-8000-000000000006",
  canceled: "50000000-0000-4000-8000-000000000007",
};

const alice = {
  id: ALICE_ID,
  name: "Alice Doe",
  displayName: "alice",
  email: "alice@agency.test",
};
const bob = {
  id: BOB_ID,
  name: "Bob Roe",
  displayName: "bob",
  email: "bob@agency.test",
};

const statesBody = (hasNextPage = false) => ({
  data: {
    team: {
      id: TEAM_ID,
      key: "ENG",
      states: {
        nodes: [
          { id: STATE.inReview, type: "started", position: 2 },
          { id: STATE.backlog, type: "backlog", position: 0 },
          { id: STATE.ready, type: "unstarted", position: 1 },
          { id: STATE.todo, type: "unstarted", position: 0 },
          { id: STATE.inProgress, type: "started", position: 1 },
          { id: STATE.done, type: "completed", position: 0 },
          { id: STATE.canceled, type: "canceled", position: 0 },
        ],
        pageInfo: { hasNextPage },
      },
    },
  },
});

const usersBody = (...nodes: unknown[]) => ({ data: { users: { nodes } } });

const issue = (overrides: Record<string, unknown> = {}) => ({
  id: ISSUE_ID,
  identifier: "ENG-123",
  title: "Draft homepage",
  description: "Scope",
  trashed: null,
  state: { type: "unstarted" },
  assignee: alice,
  ...overrides,
});

// The issueCreate example answers `{ success, issue { id title } }` inside the GraphQL `data`.
const created = (overrides: Record<string, unknown> = {}) => ({
  data: { issueCreate: { success: true, issue: issue(overrides) } },
});

const updated = (overrides: Record<string, unknown> = {}) => ({
  data: { issueUpdate: { success: true, issue: issue(overrides) } },
});

// The read every update makes before it writes.
const read = (overrides: Record<string, unknown> = {}): ScriptedStep => ({
  json: { data: { issue: issue(overrides) } },
});

const draft = {
  title: "Draft homepage",
  description: "Scope",
  status: "unstarted" as const,
  assignee: "alice@agency.test",
};

const setup = (steps: ScriptedStep[]) => {
  const scripted = createScriptedFetch(steps);
  const waits: number[] = [];
  const deps = {
    fetch: scripted.fetch,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
  return { scripted, waits, deps, linear: createLinearHttpClient(config, deps) };
};

const capture = async (promise: Promise<unknown>): Promise<LinearClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LinearClientError) return error;
    throw error;
  }
  throw new Error("Expected the Linear call to fail");
};

const operationOf = (json: unknown): string | undefined =>
  /^(?:query|mutation) (\w+)/.exec(
    (json as { query?: string } | undefined)?.query ?? "",
  )?.[1];

const graphqlError = (message: string, extensions: Record<string, unknown> = {}) => ({
  errors: [{ message, path: ["issueCreate"], extensions }],
  data: null,
});

describe("Linear HTTP client createIssue", () => {
  it("reads the team's statuses, finds the assignee, then creates the issue", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(alice) },
      { json: created() },
    ]);

    await linear.createIssue(draft);

    expect(scripted.requests).toHaveLength(3);
    for (const request of scripted.requests) {
      expect(request).toMatchObject({
        url: "https://api.linear.app/graphql",
        method: "POST",
        headers: { authorization: API_KEY, "content-type": "application/json" },
      });
      expect(Object.keys(request.json as object)).toEqual(["query", "variables"]);
    }
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "TeamWorkflowStates",
      "UsersByName",
      "IssueCreate",
    ]);
    expect(scripted.requests[0]?.json).toMatchObject({
      variables: { teamId: TEAM_ID, first: 250 },
    });
    expect(scripted.requests[1]?.json).toMatchObject({
      variables: { name: "alice@agency.test", first: 2 },
    });
    expect((scripted.requests[1]?.json as { query: string }).query).toContain(
      "or: [\n        { name: { eqIgnoreCase: $name } }\n        { displayName: { eqIgnoreCase: $name } }\n        { email: { eqIgnoreCase: $name } }\n      ]",
    );
    expect(scripted.requests[2]?.json).toMatchObject({
      variables: {
        input: {
          teamId: TEAM_ID,
          title: "Draft homepage",
          description: "Scope",
          stateId: STATE.todo,
          assigneeId: ALICE_ID,
        },
      },
    });
    expect((scripted.requests[2]?.json as { query: string }).query).toContain(
      "issueCreate(input: $input)",
    );
  });

  it("sends the API key without a Bearer prefix", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(alice) },
      { json: created() },
    ]);

    await linear.createIssue(draft);

    expect(scripted.requests[2]?.headers).toEqual({
      authorization: "test-token",
      "content-type": "application/json",
    });
  });

  it("returns the created issue with the AgencyOS assignee name and the user it matched", async () => {
    const { linear } = setup([
      { json: statesBody() },
      { json: usersBody(alice) },
      { json: created() },
    ]);

    await expect(linear.createIssue(draft)).resolves.toEqual({
      id: ISSUE_ID,
      title: "Draft homepage",
      description: "Scope",
      status: "unstarted",
      assignee: "alice@agency.test",
      assigneeId: ALICE_ID,
      matchedAssigneeId: ALICE_ID,
    });
  });

  it("matches the assignee by display name, ignoring case", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(alice) },
      { json: created() },
    ]);

    await expect(
      linear.createIssue({ ...draft, assignee: "ALICE" }),
    ).resolves.toMatchObject({ assignee: "ALICE" });
    expect(scripted.requests[2]?.json).toMatchObject({
      variables: { input: { assigneeId: ALICE_ID } },
    });
  });

  it.each([
    ["no Linear user", []],
    ["two Linear users", [alice, { ...bob, name: "alice" }]],
  ])("leaves the assignee unset when the name matches %s", async (_label, nodes) => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(...nodes) },
      { json: created({ assignee: null }) },
    ]);

    await expect(linear.createIssue({ ...draft, assignee: "alice" })).resolves.toMatchObject({
      assignee: null,
    });
    const input = (scripted.requests[2]?.json as { variables: { input: object } })
      .variables.input;
    expect(input).not.toHaveProperty("assigneeId");
  });

  it("does not trust a user Linear returned for a name that is not theirs", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(bob) },
      { json: created({ assignee: null }) },
    ]);

    await linear.createIssue({ ...draft, assignee: "alice" });

    expect(
      (scripted.requests[2]?.json as { variables: { input: object } }).variables.input,
    ).not.toHaveProperty("assigneeId");
  });

  it("creates an unassigned issue for a null assignee without looking anyone up", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: created({ assignee: null }) },
    ]);

    await expect(linear.createIssue({ ...draft, assignee: null })).resolves.toMatchObject({
      assignee: null,
    });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "TeamWorkflowStates",
      "IssueCreate",
    ]);
    expect(scripted.requests[1]?.json).toMatchObject({
      variables: { input: { assigneeId: null } },
    });
  });

  it("uses the first status of each type in the team's workflow", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: created({ assignee: null, state: { type: "started" } }) },
      { json: created({ assignee: null, state: { type: "completed" } }) },
    ]);

    await linear.createIssue({ ...draft, assignee: null, status: "started" });
    await linear.createIssue({ ...draft, assignee: null, status: "completed" });

    expect(scripted.requests[1]?.json).toMatchObject({
      variables: { input: { stateId: STATE.inProgress } },
    });
    expect(scripted.requests[2]?.json).toMatchObject({
      variables: { input: { stateId: STATE.done } },
    });
  });

  it("looks the statuses up once per client", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: created({ assignee: null }) },
      { json: created({ assignee: null }) },
    ]);

    await linear.createIssue({ ...draft, assignee: null });
    await linear.createIssue({ ...draft, assignee: null });

    expect(
      scripted.requests.filter(
        (request) => operationOf(request.json) === "TeamWorkflowStates",
      ),
    ).toHaveLength(1);
  });

  it("looks the statuses up again after a failed lookup", async () => {
    const { scripted, linear } = setup([
      { status: 400, json: { errors: [{ message: "Entity not found", path: ["team"] }] } },
      { json: statesBody() },
      { json: created({ assignee: null }) },
    ]);

    await expect(linear.createIssue({ ...draft, assignee: null })).rejects.toThrow(
      "Tracker mirror (Linear) request failed (400): Entity not found. Check LINEAR_TEAM_ID.",
    );
    await expect(
      linear.createIssue({ ...draft, assignee: null }),
    ).resolves.toMatchObject({ id: ISSUE_ID });
    expect(scripted.remaining()).toBe(0);
  });

  it("refuses before writing when the team has no status of the type", async () => {
    const { scripted, linear } = setup([
      {
        json: {
          data: {
            team: {
              id: TEAM_ID,
              key: "ENG",
              states: {
                nodes: [{ id: STATE.backlog, type: "backlog", position: 0 }],
                pageInfo: { hasNextPage: false },
              },
            },
          },
        },
      },
    ]);

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toBe(
      'Linear team ENG has no status of type "unstarted". Add one to the team\'s workflow or check LINEAR_TEAM_ID.',
    );
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(1);
  });

  it("refuses to pick a status when the team has more than one page of them", async () => {
    const { scripted, linear } = setup([{ json: statesBody(true) }]);

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toBe(
      "Linear team ENG has more than 250 statuses, so AgencyOS cannot tell which one to use.",
    );
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    ["no team", { data: { team: null } }],
    ["no statuses", { data: { team: { id: TEAM_ID, key: "ENG" } } }],
    [
      "a status without a position",
      {
        data: {
          team: {
            id: TEAM_ID,
            key: "ENG",
            states: {
              nodes: [{ id: STATE.todo, type: "unstarted" }],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      },
    ],
  ])("refuses a status lookup that answers with %s", async (_label, json) => {
    const { scripted, linear } = setup([{ json }]);

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toMatch(/^Linear answered TeamWorkflowStates without /);
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(1);
  });

  it("refuses a user lookup that answers with an unreadable user", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody({ id: ALICE_ID }) },
    ]);

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toBe("Linear answered UsersByName without a readable user.");
    expect(scripted.requests).toHaveLength(2);
  });

  it("rejects a blank title before sending anything", async () => {
    const { scripted, linear } = setup([]);

    await expect(linear.createIssue({ ...draft, title: "  " })).rejects.toThrow(
      "A Linear issue needs a title.",
    );
    expect(scripted.requests).toHaveLength(0);
  });

  it("rejects an API key that cannot travel in a header before sending anything", async () => {
    const scripted = createScriptedFetch([]);
    const linear = createLinearHttpClient(
      { ...config, LINEAR_API_KEY: "test-\ntoken" },
      { fetch: scripted.fetch },
    );

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toBe(
      "LINEAR_API_KEY contains a line break or another character that cannot be sent in a request header. Paste the key again.",
    );
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("Linear HTTP client updateIssue", () => {
  it("sends only the status when only the status changed", async () => {
    const { scripted, linear } = setup([
      { json: { data: { issue: issue() } } },
      { json: statesBody() },
      { json: updated({ state: { type: "started" } }) },
    ]);

    await expect(linear.updateIssue(ISSUE_ID, { status: "started" })).resolves.toEqual({
      id: ISSUE_ID,
      title: "Draft homepage",
      description: "Scope",
      status: "started",
      assignee: "alice@agency.test",
      assigneeId: ALICE_ID,
    });

    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "Issue",
      "TeamWorkflowStates",
      "IssueUpdate",
    ]);
    expect(scripted.requests[0]?.json).toMatchObject({ variables: { id: ISSUE_ID } });
    expect(scripted.requests[2]).toMatchObject({
      url: "https://api.linear.app/graphql",
      method: "POST",
      headers: { authorization: API_KEY, "content-type": "application/json" },
      json: { variables: { id: ISSUE_ID, input: { stateId: STATE.inProgress } } },
    });
    expect((scripted.requests[2]?.json as { query: string }).query).toContain(
      "issueUpdate(id: $id, input: $input)",
    );
  });

  it("keeps the Linear status when the issue already has one of that type", async () => {
    const { scripted, linear } = setup([
      { json: { data: { issue: issue({ state: { type: "started" } }) } } },
      { json: updated({ title: "New", state: { type: "started" } }) },
    ]);

    await expect(
      linear.updateIssue(ISSUE_ID, { status: "started", title: "New" }),
    ).resolves.toMatchObject({ status: "started", title: "New" });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "Issue",
      "IssueUpdate",
    ]);
    expect(
      (scripted.requests[1]?.json as { variables: { input: object } }).variables.input,
    ).toEqual({ title: "New" });
  });

  it("sends no update when the status is all that was given and it already matches", async () => {
    const { scripted, linear } = setup([
      { json: { data: { issue: issue({ state: { type: "completed" } }) } } },
    ]);

    await expect(
      linear.updateIssue(ISSUE_ID, { status: "completed" }),
    ).resolves.toMatchObject({ id: ISSUE_ID, status: "completed" });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "Issue",
    ]);
  });

  it("refuses a status read that answers without the issue", async () => {
    const { scripted, linear } = setup([{ json: { data: { issue: null } } }]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { status: "started" }));

    expect(error.message).toBe("Linear answered issue without the issue.");
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(1);
  });

  it("sends the title and description after reading the issue, without reading statuses or users", async () => {
    const { scripted, linear } = setup([read(), { json: updated({ title: "New", description: "" }) }]);

    await linear.updateIssue("ENG-123", { title: "New", description: "" });

    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue", "IssueUpdate"]);
    expect(scripted.requests[0]?.json).toMatchObject({ variables: { id: "ENG-123" } });
    expect(scripted.requests[1]?.json).toMatchObject({
      variables: { id: "ENG-123", input: { title: "New", description: "" } },
    });
    expect(
      Object.keys((scripted.requests[1]?.json as { variables: { input: object } }).variables.input),
    ).toEqual(["title", "description"]);
  });

  it("unassigns for a null assignee", async () => {
    const { scripted, linear } = setup([read(), { json: updated({ assignee: null }) }]);

    await expect(linear.updateIssue(ISSUE_ID, { assignee: null })).resolves.toMatchObject({
      assignee: null,
    });
    expect(scripted.requests[1]?.json).toMatchObject({
      variables: { input: { assigneeId: null } },
    });
  });

  it("assigns the one matching user", async () => {
    const { scripted, linear } = setup([
      read(),
      { json: usersBody(bob) },
      { json: updated({ assignee: bob }) },
    ]);

    await expect(
      linear.updateIssue(ISSUE_ID, { assignee: "Bob Roe" }),
    ).resolves.toMatchObject({ assignee: "Bob Roe" });
    expect(scripted.requests[2]?.json).toMatchObject({
      variables: { input: { assigneeId: BOB_ID } },
    });
  });

  it("leaves the Linear assignee alone when the name matches no one, and reports who it is", async () => {
    const { scripted, linear } = setup([
      { json: { data: { issue: issue() } } },
      { json: statesBody() },
      { json: usersBody() },
      { json: updated({ state: { type: "completed" } }) },
    ]);

    await expect(
      linear.updateIssue(ISSUE_ID, { status: "completed", assignee: "carol" }),
    ).resolves.toMatchObject({ status: "completed", assignee: "alice@agency.test" });
    expect(
      (scripted.requests[3]?.json as { variables: { input: object } }).variables.input,
    ).toEqual({ stateId: STATE.done });
  });

  it("reads the issue instead of sending an empty update", async () => {
    const { scripted, linear } = setup([{ json: { data: { issue: issue() } } }]);

    await expect(linear.updateIssue(ISSUE_ID, {})).resolves.toMatchObject({
      id: ISSUE_ID,
      status: "unstarted",
    });
    expect(operationOf(scripted.requests[0]?.json)).toBe("Issue");
    expect(scripted.requests[0]?.json).toMatchObject({ variables: { id: ISSUE_ID } });
  });

  it("maps a null description to an empty one", async () => {
    const { linear } = setup([read(), { json: updated({ description: null }) }]);

    await expect(linear.updateIssue(ISSUE_ID, { title: "Draft homepage" })).resolves.toMatchObject({
      description: "",
    });
  });

  it.each(["", "../teams", "ENG 123", "x".repeat(65)])(
    "rejects the issue id %j before sending anything",
    async (id) => {
      const { scripted, linear } = setup([]);

      await expect(linear.updateIssue(id, { title: "New" })).rejects.toThrow(
        "That is not a Linear issue id. Use the issue's UUID or its identifier, such as ENG-123.",
      );
      expect(scripted.requests).toHaveLength(0);
    },
  );

  it("rejects a blank title before sending anything", async () => {
    const { scripted, linear } = setup([]);

    await expect(linear.updateIssue(ISSUE_ID, { title: "" })).rejects.toThrow(
      "A Linear issue needs a title.",
    );
    expect(scripted.requests).toHaveLength(0);
  });

  it("leaves a state AgencyOS does not map as it is when no status is given, and answers it as null", async () => {
    const { scripted, linear } = setup([
      read({ state: { type: "canceled" } }),
      { json: updated({ title: "New", state: { type: "canceled" } }) },
    ]);

    await expect(linear.updateIssue(ISSUE_ID, { title: "New", assignee: null })).resolves.toEqual({
      id: ISSUE_ID,
      title: "New",
      description: "Scope",
      status: null,
      assignee: "alice@agency.test",
      assigneeId: ALICE_ID,
    });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue", "IssueUpdate"]);
    expect(
      (scripted.requests[1]?.json as { variables: { input: object } }).variables.input,
    ).toEqual({ title: "New", assigneeId: null });
  });

  it.each(["backlog", "triage", "duplicate", "a type AgencyOS cannot read"])(
    "answers a %s state as null when nothing is given to change",
    async (type) => {
      const { scripted, linear } = setup([read({ state: { type } })]);

      await expect(linear.updateIssue(ISSUE_ID, {})).resolves.toMatchObject({ status: null });
      expect(scripted.requests).toHaveLength(1);
    },
  );

  it("reports a saved issue whose status AgencyOS does not mirror as unknown when a status was sent", async () => {
    const { linear } = setup([
      read(),
      { json: statesBody() },
      { json: updated({ state: { type: "canceled" } }) },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { status: "started", title: "New" }));

    expect(error.message).toBe(
      'Linear saved issue ENG-123, but its status is of type "canceled", which AgencyOS does not mirror.',
    );
    expect(error.outcome).toBe("unknown");
  });

  it("moves a canceled issue to the status it was given", async () => {
    const { scripted, linear } = setup([
      read({ state: { type: "canceled" } }),
      { json: statesBody() },
      { json: updated({ state: { type: "completed" } }) },
    ]);

    await expect(linear.updateIssue(ISSUE_ID, { status: "completed" })).resolves.toMatchObject({
      status: "completed",
    });
    expect(
      (scripted.requests[2]?.json as { variables: { input: object } }).variables.input,
    ).toEqual({ stateId: STATE.done });
  });
});

describe("Linear HTTP client assignee match", () => {
  it.each([
    ["one user", [alice], ALICE_ID],
    ["no user", [], null],
    ["two users", [alice, { ...bob, name: "alice" }], null],
  ])("answers a create with the user the name matched (%s), from the lookup it already made", async (_label, nodes, matched) => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(...nodes) },
      { json: created({ assignee: matched === null ? null : alice }) },
    ]);

    await expect(linear.createIssue({ ...draft, assignee: "alice" })).resolves.toMatchObject({
      matchedAssigneeId: matched,
    });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "TeamWorkflowStates",
      "UsersByName",
      "IssueCreate",
    ]);
    expect(scripted.remaining()).toBe(0);
  });

  it.each([
    ["one user", [bob], BOB_ID],
    ["no user", [], null],
    ["two users", [bob, { ...alice, name: "Bob Roe" }], null],
  ])("answers an update with the user the name matched (%s), from the lookup it already made", async (_label, nodes, matched) => {
    const { scripted, linear } = setup([
      { json: { data: { issue: issue() } } },
      { json: usersBody(...nodes) },
      { json: updated({ assignee: matched === null ? alice : bob }) },
    ]);

    await expect(
      linear.updateIssue(ISSUE_ID, { ...draft, assignee: "Bob Roe" }),
    ).resolves.toMatchObject({ matchedAssigneeId: matched });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "Issue",
      "UsersByName",
      "IssueUpdate",
    ]);
    expect(scripted.remaining()).toBe(0);
  });

  it("answers no match for a cleared assignee, and looks no one up", async () => {
    const create = setup([{ json: statesBody() }, { json: created({ assignee: null }) }]);
    const update = setup([read(), { json: updated({ assignee: null }) }]);

    const createdIssue = await create.linear.createIssue({ ...draft, assignee: null });
    const updatedIssue = await update.linear.updateIssue(ISSUE_ID, { assignee: null });

    expect(createdIssue).not.toHaveProperty("matchedAssigneeId");
    expect(updatedIssue).not.toHaveProperty("matchedAssigneeId");
    expect(create.scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "TeamWorkflowStates",
      "IssueCreate",
    ]);
    expect(update.scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue", "IssueUpdate"]);
  });

  it("answers no match for an update that names no assignee", async () => {
    const { linear } = setup([read(), { json: updated() }]);

    await expect(linear.updateIssue(ISSUE_ID, { title: "Draft homepage" })).resolves.not.toHaveProperty(
      "matchedAssigneeId",
    );
  });

  it("answers null for a blank name without looking anyone up", async () => {
    const { scripted, linear } = setup([{ json: statesBody() }, { json: created({ assignee: null }) }]);

    await expect(linear.createIssue({ ...draft, assignee: "  " })).resolves.toMatchObject({
      matchedAssigneeId: null,
    });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "TeamWorkflowStates",
      "IssueCreate",
    ]);
  });

  it("answers null when a name that matches no one leaves nothing to update", async () => {
    const { scripted, linear } = setup([read(), { json: usersBody() }]);

    await expect(linear.updateIssue(ISSUE_ID, { assignee: "carol" })).resolves.toMatchObject({
      assignee: "alice@agency.test",
      matchedAssigneeId: null,
    });
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue", "UsersByName"]);
  });

  it.each([
    ["the user it holds, though another name was asked for", bob, BOB_ID],
    ["no one, for an issue assigned to no one", null, null],
  ])("answers the Linear user the issue is assigned to in Linear's answer: %s", async (_label, holder, assigneeId) => {
    const { linear } = setup([read(), { json: usersBody(alice) }, { json: updated({ assignee: holder }) }]);
    const leftAlone = setup([read({ assignee: holder }), { json: updated({ title: "New", assignee: holder }) }]);

    await expect(linear.updateIssue(ISSUE_ID, { assignee: "alice" })).resolves.toMatchObject({
      assigneeId,
      matchedAssigneeId: ALICE_ID,
    });
    await expect(leftAlone.linear.updateIssue(ISSUE_ID, { title: "New" })).resolves.toMatchObject({ assigneeId });
  });
});

describe("Linear HTTP client: the issue's version", () => {
  // DateTime's own example in Linear's schema.
  const VERSION = "2026-11-06T14:30:00.000Z";
  const queryOf = (request: { json: unknown }) => (request.json as { query: string }).query;
  const selectsVersion = (query: string) => /^\s+updatedAt$/m.test(query);

  it("selects updatedAt in issueCreate and issueUpdate, and not in the issue read, with no request added", async () => {
    const create = setup([{ json: statesBody() }, { json: usersBody(alice) }, { json: created({ updatedAt: VERSION }) }]);
    const update = setup([read(), { json: updated({ title: "New", updatedAt: VERSION }) }]);

    await create.linear.createIssue(draft);
    await update.linear.updateIssue(ISSUE_ID, { title: "New" });

    expect(create.scripted.requests.map((request) => operationOf(request.json))).toEqual([
      "TeamWorkflowStates",
      "UsersByName",
      "IssueCreate",
    ]);
    expect(update.scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue", "IssueUpdate"]);
    expect(selectsVersion(queryOf(create.scripted.requests[2]!))).toBe(true);
    expect(selectsVersion(queryOf(update.scripted.requests[1]!))).toBe(true);
    expect(selectsVersion(queryOf(update.scripted.requests[0]!))).toBe(false);
  });

  it("answers the issue's updatedAt from an issueCreate and an issueUpdate answer as a date", async () => {
    const create = setup([{ json: statesBody() }, { json: usersBody(alice) }, { json: created({ updatedAt: VERSION }) }]);
    const update = setup([read(), { json: updated({ title: "New", updatedAt: VERSION }) }]);

    const createdIssue = await create.linear.createIssue(draft);
    const updatedIssue = await update.linear.updateIssue(ISSUE_ID, { title: "New" });

    expect(createdIssue.updatedAt).toEqual(new Date(VERSION));
    expect(updatedIssue).toEqual({
      id: ISSUE_ID,
      title: "New",
      description: "Scope",
      status: "unstarted",
      assignee: "alice@agency.test",
      assigneeId: ALICE_ID,
      updatedAt: new Date(VERSION),
    });
  });

  it.each<[string, unknown]>([
    ["none", undefined],
    ["null", null],
    ["a value that is not a date", "yesterday"],
    ["a number", Date.parse(VERSION)],
    ["an offset in place of Z", "2026-11-06T14:30:00.000+00:00"],
    ["no fraction digits", "2026-11-06T14:30:00Z"],
    ["one fraction digit", "2026-11-06T14:30:00.0Z"],
    ["two fraction digits", "2026-11-06T14:30:00.00Z"],
    ["four fraction digits", "2026-11-06T14:30:00.0000Z"],
    ["six fraction digits", "2026-11-06T14:30:00.000000Z"],
    ["a day the month does not have", "2026-02-30T14:30:00.000Z"],
    ["a year written with six digits", "+010000-11-06T14:30:00.000Z"],
  ])("answers no updatedAt when Linear's answer carries %s", async (_label, value) => {
    const answer = value === undefined ? {} : { updatedAt: value };
    const create = setup([{ json: statesBody() }, { json: usersBody(alice) }, { json: created(answer) }]);
    const update = setup([read(), { json: updated({ title: "New", ...answer }) }]);

    const createdIssue = await create.linear.createIssue(draft);
    const updatedIssue = await update.linear.updateIssue(ISSUE_ID, { title: "New" });

    expect(createdIssue).not.toHaveProperty("updatedAt");
    expect(updatedIssue).not.toHaveProperty("updatedAt");
    expect(createdIssue).toMatchObject({ id: ISSUE_ID, status: "unstarted" });
    expect(updatedIssue).toMatchObject({ id: ISSUE_ID, title: "New" });
  });

  it("answers no updatedAt when an update changes nothing and only the read answers", async () => {
    const { scripted, linear } = setup([read({ updatedAt: VERSION })]);

    const issueRead = await linear.updateIssue(ISSUE_ID, {});

    expect(issueRead).not.toHaveProperty("updatedAt");
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue"]);
  });
});

describe("Linear HTTP client deleted issues", () => {
  // The issue query "fails if the issue does not exist or you cannot access it", with the
  // standard GraphQL error on its own path and the SDK's "invalid input" type.
  const issueGone = {
    errors: [
      {
        message: "Entity not found: Issue",
        path: ["issue"],
        locations: [{ line: 2, column: 3 }],
        extensions: {
          type: "invalid input",
          code: "INPUT_ERROR",
          userError: true,
          userPresentableMessage: "Could not find referenced Issue.",
        },
      },
    ],
    data: null,
  };

  it("reports an issue in Linear's trash as gone, before writing anything", async () => {
    const { scripted, linear } = setup([
      { json: { data: { issue: issue({ trashed: true, state: { type: "started" } }) } } },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { status: "completed", title: "New" }));

    expect(error).toBeInstanceOf(LinearIssueNotFoundError);
    expect(error.message).toBe("Linear issue ENG-123 is in the trash.");
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue"]);
    expect((scripted.requests[0]?.json as { query: string }).query).toContain("trashed");
  });

  it.each([
    { label: "inside a 200", step: { json: issueGone } },
    { label: "with a 400", step: { status: 400, json: issueGone } },
  ])("reports an issue the query no longer finds ($label) as gone, without retrying", async ({ step }) => {
    const { scripted, linear } = setup([step]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { status: "started" }));

    expect(error).toBeInstanceOf(LinearIssueNotFoundError);
    expect(error.message).toBe("Linear has no issue with that id: Could not find referenced Issue.");
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    {
      label: "another kind of error on the issue",
      body: { ...issueGone, errors: [{ ...issueGone.errors[0], extensions: { type: "forbidden" } }] },
    },
    {
      label: "an invalid input error on a field inside a returned issue",
      body: {
        errors: [{ ...issueGone.errors[0], path: ["issue", "assignee"] }],
        data: { issue: issue() },
      },
    },
  ])("does not read $label as a deleted issue", async ({ body }) => {
    const { linear } = setup([{ json: body }]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { status: "started" }));

    expect(error).not.toBeInstanceOf(LinearIssueNotFoundError);
  });

  it.each([
    { label: "in the trash", step: read({ trashed: true }), error: "Linear issue ENG-123 is in the trash." },
    {
      label: "no longer found",
      step: { json: issueGone },
      error: "Linear has no issue with that id: Could not find referenced Issue.",
    },
  ])("reports an issue $label as gone before writing, when the update gives no status", async ({ step, error }) => {
    const { scripted, linear } = setup([step]);

    const failure = await capture(linear.updateIssue(ISSUE_ID, { title: "New", assignee: null }));

    expect(failure).toBeInstanceOf(LinearIssueNotFoundError);
    expect(failure.message).toBe(error);
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual(["Issue"]);
  });

  it("does not read a failed write as a deleted issue", async () => {
    const { linear } = setup([
      read(),
      { json: { ...issueGone, errors: [{ ...issueGone.errors[0], path: ["issueUpdate"] }] } },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { title: "New" }));

    expect(error).not.toBeInstanceOf(LinearIssueNotFoundError);
  });
});

describe("Linear HTTP client findUserId", () => {
  it("names the one user whose name, display name or email matches, with one read", async () => {
    const { scripted, linear } = setup([{ json: usersBody(alice) }]);

    await expect(linear.findUserId(" Alice ")).resolves.toBe(ALICE_ID);
    expect(scripted.requests.map((request) => operationOf(request.json))).toEqual(["UsersByName"]);
    expect(scripted.requests[0]?.json).toMatchObject({ variables: { name: "Alice", first: 2 } });
  });

  it("names no one when several users or none match", async () => {
    const { linear } = setup([{ json: usersBody(alice, bob) }, { json: usersBody() }]);

    await expect(linear.findUserId("alice")).resolves.toBeNull();
    await expect(linear.findUserId("nobody")).resolves.toBeNull();
  });

  it("asks nothing for a blank name", async () => {
    const { scripted, linear } = setup([]);

    await expect(linear.findUserId("  ")).resolves.toBeNull();
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("Linear HTTP client failures", () => {
  it("carries Linear's own explanation of a 400 refusal", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(alice) },
      {
        status: 400,
        json: graphqlError("Argument Validation Error", {
          code: "INVALID_INPUT",
          type: "invalid input",
          userPresentableMessage: "Title is too long.",
        }),
      },
    ]);

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toBe("Tracker mirror (Linear) request failed (400): Title is too long.");
    expect(error).toMatchObject({
      name: "LinearClientError",
      service: "linear",
      status: 400,
      code: "INVALID_INPUT",
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(3);
  });

  it("says to check the key when Linear does not accept it", async () => {
    const { scripted, linear } = setup([
      {
        status: 400,
        json: {
          errors: [
            {
              message: "Authentication required, not authenticated",
              extensions: { code: "AUTHENTICATION_ERROR", type: "authentication error" },
            },
          ],
        },
      },
    ]);

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toBe(
      "Tracker mirror (Linear) request failed (400): Authentication required, not authenticated. Check that LINEAR_API_KEY is a current Linear personal API key.",
    );
    expect(error).toMatchObject({ code: "AUTHENTICATION_ERROR", outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(1);
  });

  it("does not retry a rate-limited write and says how long to wait", async () => {
    const { scripted, linear } = setup([
      { json: statesBody() },
      { json: usersBody(alice) },
      {
        status: 429,
        headers: { "retry-after": "30" },
        json: graphqlError("Rate limit exceeded", { code: "RATELIMITED" }),
      },
    ]);

    const error = await capture(linear.createIssue(draft));

    expect(error.message).toBe(
      "Tracker mirror (Linear) request failed (429): Rate limit exceeded. Linear asks to wait 30 seconds before trying again.",
    );
    expect(error).toMatchObject({
      status: 429,
      code: "RATELIMITED",
      outcome: "not_performed",
      retryAfterSeconds: 30,
    });
    expect(scripted.requests).toHaveLength(3);
  });

  it("sends a write once on a 503 and reports the outcome as unknown", async () => {
    const { scripted, waits, linear } = setup([
      { json: statesBody() },
      { json: usersBody(alice) },
      { status: 503, text: "Service Unavailable" },
    ]);

    const error = await capture(linear.createIssue(draft));

    expect(error).toMatchObject({ status: 503, outcome: "unknown", retryable: true });
    expect(scripted.requests).toHaveLength(3);
    expect(waits).toEqual([]);
  });

  it("sends a write once when the connection drops and reports the outcome as unknown", async () => {
    const { scripted, waits, linear } = setup([read(), new TypeError("fetch failed")]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { title: "New" }));

    expect(error.message).toBe("Tracker mirror (Linear) could not be reached");
    expect(error.outcome).toBe("unknown");
    expect(scripted.requests).toHaveLength(2);
    expect(waits).toEqual([]);
  });

  it("retries a read after a 503 and a dropped connection", async () => {
    const { scripted, waits, linear } = setup([
      { status: 503, text: "Service Unavailable" },
      new TypeError("fetch failed"),
      { json: { data: { issue: issue() } } },
      { json: statesBody() },
      { json: updated({ state: { type: "started" } }) },
    ]);

    await expect(linear.updateIssue(ISSUE_ID, { status: "started" })).resolves.toMatchObject({
      status: "started",
    });
    expect(scripted.requests).toHaveLength(5);
    expect(waits).toHaveLength(2);
  });

  it("reports a read that keeps failing as not performed", async () => {
    const { scripted, linear } = setup([
      { status: 502, text: "Bad Gateway" },
      { status: 502, text: "Bad Gateway" },
      { status: 502, text: "Bad Gateway" },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { status: "started" }));

    expect(error).toMatchObject({ status: 502, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(3);
  });

  it("turns GraphQL errors inside a 200 with no data into a refusal", async () => {
    const { scripted, linear } = setup([
      read({ identifier: "ENG-999" }),
      {
        json: graphqlError("Entity not found: Issue", {
          code: "INVALID_INPUT",
          userPresentableMessage: "Could not find referenced Issue.",
        }),
      },
    ]);

    const error = await capture(linear.updateIssue("ENG-999", { title: "New" }));

    expect(error.message).toBe(
      "Linear refused issueUpdate: Could not find referenced Issue.",
    );
    expect(error).toMatchObject({
      status: 200,
      code: "INVALID_INPUT",
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(2);
  });

  it("reports GraphQL errors beside a returned payload as unknown", async () => {
    const { linear } = setup([
      read(),
      {
        json: {
          errors: [{ message: "Cannot return null for non-nullable field", path: ["issueUpdate", "issue", "state"] }],
          data: { issueUpdate: { success: true, issue: null } },
        },
      },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { title: "New" }));

    expect(error.message).toBe(
      "Linear refused issueUpdate: Cannot return null for non-nullable field",
    );
    expect(error.outcome).toBe("unknown");
  });

  it("marks RATELIMITED inside a 200 as worth trying later", async () => {
    const { linear } = setup([
      read(),
      { json: graphqlError("Rate limit exceeded", { code: "RATELIMITED" }) },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { title: "New" }));

    expect(error).toMatchObject({ code: "RATELIMITED", outcome: "not_performed", retryable: true });
  });

  it("reports success: false as not carried out", async () => {
    const { linear } = setup([
      read(),
      { json: { data: { issueUpdate: { success: false, issue: null } } } },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { title: "New" }));

    expect(error.message).toBe("Linear did not carry out issueUpdate.");
    expect(error.outcome).toBe("not_performed");
  });

  it.each([
    ["a body that is not JSON", { text: "<html>ok</html>" }],
    ["no data", { json: {} }],
    ["no payload", { json: { data: { issueUpdate: null } } }],
  ])("reports a write answered with %s as unknown", async (_label, step) => {
    const { linear } = setup([read(), step]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { title: "New" }));

    expect(error.outcome).toBe("unknown");
    expect(error.message).toMatch(/^Linear accepted issueUpdate but its answer could not be read/);
  });

  it.each([
    ["no issue", { issue: null }],
    ["no id", { issue: issue({ id: "" }) }],
    ["no title", { issue: issue({ title: undefined }) }],
    ["no status", { issue: issue({ state: null }) }],
    ["an unreadable assignee", { issue: issue({ assignee: { id: ALICE_ID } }) }],
  ])("reports a successful write that returned %s as unknown", async (_label, payload) => {
    const { linear } = setup([
      read(),
      { json: { data: { issueUpdate: { success: true, ...payload } } } },
    ]);

    const error = await capture(linear.updateIssue(ISSUE_ID, { title: "New" }));

    expect(error.outcome).toBe("unknown");
    expect(error.message).toMatch(/^Linear carried out issueUpdate but answered without /);
  });

  it("never puts the API key in an error message", async () => {
    const leaky = `token ${API_KEY} is not valid`;
    const steps: Array<[ScriptedStep[], (linear: ReturnType<typeof createLinearHttpClient>) => Promise<unknown>]> = [
      [
        [{ status: 400, json: { errors: [{ message: leaky }] } }],
        (linear) => linear.createIssue(draft),
      ],
      [
        [read(), { json: { errors: [{ message: leaky }], data: null } }],
        (linear) => linear.updateIssue(ISSUE_ID, { title: "New" }),
      ],
      [
        [read(), { status: 401, json: { errors: [{ message: leaky, extensions: { userPresentableMessage: leaky } }] } }],
        (linear) => linear.updateIssue(ISSUE_ID, { title: "New" }),
      ],
    ];

    for (const [script, call] of steps) {
      const { linear } = setup(script);
      const error = await capture(call(linear));
      expect(error.message).not.toContain(API_KEY);
      expect(error.message).toContain("[redacted]");
    }

    const lost = setup([read(), new Error(leaky)]);
    const transport = await capture(lost.linear.updateIssue(ISSUE_ID, { title: "New" }));
    expect(transport.message).not.toContain(API_KEY);

    const verify = createScriptedFetch([{ status: 400, json: { errors: [{ message: leaky }] } }]);
    await expect(
      verifyLinearConnection(config, { fetch: verify.fetch }),
    ).rejects.toThrow("[redacted]");
  });
});

describe("verifyLinearConnection", () => {
  // The getting-started "Me" query, with the team the client will write to.
  const viewerBody = {
    data: {
      viewer: { id: ALICE_ID, name: "Alice Doe", email: "alice@agency.test" },
      team: { id: TEAM_ID, key: "ENG", name: "Engineering" },
    },
  };

  it("makes one read-only query for the viewer and the team", async () => {
    const scripted = createScriptedFetch([{ json: viewerBody }]);

    await expect(
      verifyLinearConnection(config, { fetch: scripted.fetch }),
    ).resolves.toEqual({ account: "alice@agency.test in team ENG" });

    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      url: "https://api.linear.app/graphql",
      method: "POST",
      headers: { authorization: API_KEY, "content-type": "application/json" },
      json: { variables: { teamId: TEAM_ID } },
    });
    const query = (scripted.requests[0]?.json as { query: string }).query;
    expect(query).toMatch(/^query Viewer\(/);
    expect(query).toContain("viewer { id name email }");
    expect(query).not.toContain("mutation");
  });

  it("is retried like any other read", async () => {
    const scripted = createScriptedFetch([
      { status: 500, text: "Internal Server Error" },
      { json: viewerBody },
    ]);

    await expect(
      verifyLinearConnection(config, { fetch: scripted.fetch, sleep: async () => {} }),
    ).resolves.toEqual({ account: "alice@agency.test in team ENG" });
    expect(scripted.requests).toHaveLength(2);
  });

  it("points at LINEAR_TEAM_ID when the team cannot be read", async () => {
    const scripted = createScriptedFetch([
      {
        json: {
          errors: [{ message: "Entity not found: Team", path: ["team"], extensions: { code: "INVALID_INPUT" } }],
          data: null,
        },
      },
    ]);

    const error = await capture(verifyLinearConnection(config, { fetch: scripted.fetch }));

    expect(error.message).toBe("Linear refused Viewer: Entity not found: Team. Check LINEAR_TEAM_ID.");
    expect(error.outcome).toBe("not_performed");
  });

  it("refuses an answer without the account", async () => {
    const scripted = createScriptedFetch([
      { json: { data: { viewer: null, team: viewerBody.data.team } } },
    ]);

    await expect(
      verifyLinearConnection(config, { fetch: scripted.fetch }),
    ).rejects.toThrow("Linear answered Viewer without the account of LINEAR_API_KEY.");
  });
});

describe("getLinearClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed and sends nothing while Linear is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("LINEAR_API_KEY", API_KEY);
    vi.stubEnv("LINEAR_TEAM_ID", "");

    const linear = getLinearClient();
    const find = linear.findUserId("alice");
    const create = linear.createIssue(draft);
    const update = linear.updateIssue(ISSUE_ID, { status: "started" });

    expect(getConnectedLinearClient()).toBeNull();
    for (const attempt of [find, create, update]) {
      await expect(attempt).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
      await expect(attempt).rejects.toMatchObject({
        service: "linear",
        missing: ["LINEAR_TEAM_ID"],
        outcome: "not_performed",
        message:
          "Tracker mirror (Linear) is not connected. Set LINEAR_TEAM_ID in the server environment.",
      });
    }
    expect(scripted.requests).toHaveLength(0);
  });

  it("returns the HTTP adapter once both variables are set", async () => {
    const scripted = createScriptedFetch([read(), { json: updated({ title: "New" }) }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("LINEAR_API_KEY", API_KEY);
    vi.stubEnv("LINEAR_TEAM_ID", TEAM_ID);

    await expect(
      getLinearClient().updateIssue(ISSUE_ID, { title: "New" }),
    ).resolves.toMatchObject({ id: ISSUE_ID, title: "New" });
    expect(scripted.requests).toHaveLength(2);
    expect(scripted.requests[0]).toMatchObject({
      url: "https://api.linear.app/graphql",
      method: "POST",
      headers: { authorization: API_KEY },
    });
  });
});
