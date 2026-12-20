import { IntegrationNotConfiguredError } from "./errors";

/**
 * Every outside service AgencyOS can talk to, and the server environment
 * variables that switch each one on.
 *
 * A service is inert until all of its required variables are set. Nothing
 * here holds a value: names only, so this file is safe to render in the UI.
 * Server-side only; never import it into a client component.
 */

export type EnvSource = Readonly<Record<string, string | undefined>>;

/** One variable name, or alternatives where the first one that is set wins. */
type VariableSpec = string | readonly [string, ...string[]];

type IntegrationDefinition = {
  label: string;
  purpose: string;
  required: readonly VariableSpec[];
  optional?: readonly string[];
};

export const INTEGRATIONS = {
  resend: {
    label: "Email delivery (Resend)",
    purpose:
      "Sends client emails and statements of work after an Agent operator approves them.",
    required: ["RESEND_API_KEY", "AGENCYOS_EMAIL_FROM"],
    optional: ["AGENCYOS_EMAIL_REPLY_TO"],
  },
  stripe: {
    label: "Deposits (Stripe Checkout)",
    purpose: "Creates the Checkout link for an approved Deposit.",
    required: ["STRIPE_SECRET_KEY", ["AGENCYOS_APP_URL", "AUTH_URL"]],
  },
  stripeWebhook: {
    label: "Stripe payment webhook",
    purpose:
      "Records a Deposit on the Project when Stripe confirms the payment.",
    required: ["STRIPE_WEBHOOK_SECRET"],
  },
  slack: {
    label: "Notifications (Slack)",
    purpose:
      "Posts policy gate, budget alert and tracker sync notices to a channel.",
    required: ["SLACK_BOT_TOKEN"],
    optional: ["SLACK_CHANNEL"],
  },
  github: {
    label: "Pull requests (GitHub)",
    purpose:
      "Lets the Project Manager agent open a branch and pull request on a Project's bound repository. It never merges.",
    required: ["AGENCYOS_GITHUB_TOKEN"],
  },
  linear: {
    label: "Tracker mirror (Linear)",
    purpose: "Mirrors Task status and assignee to Linear issues.",
    required: ["LINEAR_API_KEY", "LINEAR_TEAM_ID"],
  },
  linearWebhook: {
    label: "Linear webhook",
    purpose:
      "Applies status and assignee changes made in Linear back to Tasks.",
    required: ["LINEAR_WEBHOOK_SECRET"],
  },
  monday: {
    label: "Tracker mirror (Monday.com)",
    purpose: "Mirrors Task status and assignee to Monday.com items.",
    required: ["MONDAY_API_TOKEN", "MONDAY_BOARD_ID"],
    optional: [
      "MONDAY_STATUS_COLUMN_ID",
      "MONDAY_ASSIGNEE_COLUMN_ID",
      "MONDAY_DESCRIPTION_COLUMN_ID",
      "MONDAY_STATUS_LABEL_TODO",
      "MONDAY_STATUS_LABEL_IN_PROGRESS",
      "MONDAY_STATUS_LABEL_DONE",
    ],
  },
  mondayWebhook: {
    label: "Monday.com webhook",
    purpose:
      "Applies status and assignee changes made in Monday.com back to Tasks.",
    required: ["MONDAY_SIGNING_SECRET"],
  },
  figma: {
    label: "Figma deep-link",
    purpose: "Resolves the Figma file behind a design review link.",
    required: ["FIGMA_ACCESS_TOKEN"],
  },
  exa: {
    label: "Web research (Exa)",
    purpose: "Gives the Research teammate agent web search.",
    required: ["EXA_API_KEY"],
  },
  openai: {
    label: "AI model (OpenAI)",
    purpose:
      "Runs draft suggestions and the knowledge base's embeddings. Agent chat uses it only when LLM_PROVIDER is openai, the default.",
    required: ["OPENAI_API_KEY"],
    optional: ["AGENCYOS_EMBEDDING_MODEL"],
  },
} as const satisfies Record<string, IntegrationDefinition>;

export type IntegrationId = keyof typeof INTEGRATIONS;

export const INTEGRATION_IDS = Object.keys(INTEGRATIONS) as IntegrationId[];

type Definition<Id extends IntegrationId> = (typeof INTEGRATIONS)[Id];

type PrimaryName<Spec> = Spec extends readonly [
  infer First extends string,
  ...string[],
]
  ? First
  : Spec extends string
    ? Spec
    : never;

type RequiredName<Id extends IntegrationId> = PrimaryName<
  Definition<Id>["required"][number]
>;

type OptionalName<Id extends IntegrationId> =
  Definition<Id> extends { optional: readonly (infer Name extends string)[] }
    ? Name
    : never;

/**
 * The configured values of one service, keyed by variable name. Where a
 * requirement lists alternatives, the value is stored under the first name.
 */
export type IntegrationValues<Id extends IntegrationId> = Readonly<
  Record<RequiredName<Id>, string>
> &
  Readonly<Partial<Record<OptionalName<Id>, string>>>;

export type IntegrationReadResult<Id extends IntegrationId> =
  | { configured: true; values: IntegrationValues<Id> }
  | { configured: false; missing: string[] };

export type IntegrationStatus = {
  id: IntegrationId;
  label: string;
  purpose: string;
  configured: boolean;
  /** Variable names still to set. Never values. */
  missing: string[];
  variables: { required: string[]; optional: string[] };
};

const definitionOf = (id: IntegrationId): IntegrationDefinition =>
  INTEGRATIONS[id];

const namesOf = (spec: VariableSpec): readonly string[] =>
  typeof spec === "string" ? [spec] : spec;

const describeSpec = (spec: VariableSpec): string => {
  const [first, ...alternatives] = namesOf(spec);
  return alternatives.length === 0
    ? first!
    : `${first} (or ${alternatives.join(", ")})`;
};

const readVariable = (env: EnvSource, name: string): string | undefined => {
  const value = env[name]?.trim();
  return value ? value : undefined;
};

export const readIntegration = <Id extends IntegrationId>(
  id: Id,
  env: EnvSource = process.env,
): IntegrationReadResult<Id> => {
  const definition = definitionOf(id);
  const values: Record<string, string> = {};
  const missing: string[] = [];

  for (const spec of definition.required) {
    const names = namesOf(spec);
    const value = names
      .map((name) => readVariable(env, name))
      .find((candidate) => candidate !== undefined);

    if (value === undefined) {
      missing.push(describeSpec(spec));
    } else {
      values[names[0]!] = value;
    }
  }

  if (missing.length > 0) {
    return { configured: false, missing };
  }

  for (const name of definition.optional ?? []) {
    const value = readVariable(env, name);
    if (value !== undefined) {
      values[name] = value;
    }
  }

  return { configured: true, values: values as IntegrationValues<Id> };
};

export const isIntegrationConfigured = (
  id: IntegrationId,
  env: EnvSource = process.env,
): boolean => readIntegration(id, env).configured;

export const notConfiguredError = (
  id: IntegrationId,
  env: EnvSource = process.env,
): IntegrationNotConfiguredError => {
  const result = readIntegration(id, env);
  const definition = definitionOf(id);
  return new IntegrationNotConfiguredError(
    id,
    definition.label,
    result.configured ? definition.required.map(describeSpec) : result.missing,
  );
};

/** The configured values, or an IntegrationNotConfiguredError naming what is missing. */
export const requireIntegration = <Id extends IntegrationId>(
  id: Id,
  env: EnvSource = process.env,
): IntegrationValues<Id> => {
  const result = readIntegration(id, env);
  if (!result.configured) {
    throw notConfiguredError(id, env);
  }
  return result.values;
};

export const describeIntegration = (
  id: IntegrationId,
  env: EnvSource = process.env,
): IntegrationStatus => {
  const definition = definitionOf(id);
  const result = readIntegration(id, env);
  return {
    id,
    label: definition.label,
    purpose: definition.purpose,
    configured: result.configured,
    missing: result.configured ? [] : result.missing,
    variables: {
      required: definition.required.map(describeSpec),
      optional: [...(definition.optional ?? [])],
    },
  };
};

export const listIntegrations = (
  env: EnvSource = process.env,
): IntegrationStatus[] =>
  INTEGRATION_IDS.map((id) => describeIntegration(id, env));
