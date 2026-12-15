import { z } from "zod";

/**
 * The parts of Linear's Issue webhook that AgencyOS reads. Field names follow
 * EntityWebhookPayload and IssueWebhookPayload in Linear's GraphQL schema:
 * https://linear.app/developers/webhooks#data-change-events-payload
 * https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql
 */

/** Every delivery carries these; type and action decide whether AgencyOS acts on it. */
export const linearWebhookEnvelopeSchema = z.object({
  type: z.string(),
  action: z.string(),
});

const linearWebhookUserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  email: z.string(),
});

const linearWebhookStateSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  // One of triage, backlog, unstarted, started, completed, canceled, duplicate.
  type: z.string(),
});

export const linearIssueUpdateEventSchema = z.object({
  type: z.literal("Issue"),
  action: z.literal("update"),
  // "The date and time that the action took place."
  createdAt: z.string().min(1).max(64),
  data: z.object({
    id: z.string().min(1).max(64),
    identifier: z.string().max(64).optional(),
    title: z.string(),
    description: z.string().nullable().optional(),
    stateId: z.string().min(1),
    state: linearWebhookStateSchema,
    assigneeId: z.string().nullable().optional(),
    assignee: linearWebhookUserSchema.nullable().optional(),
    // IssueWebhookPayload.updatedAt, "The time at which the entity was
    // updated": the issue's version. One that cannot be read leaves the event
    // without a version, and it is applied as before versions were compared.
    updatedAt: z.string().max(64).optional().catch(undefined),
  }),
  // "For update actions, an object containing the previous values of all updated properties."
  updatedFrom: z.record(z.string(), z.unknown()),
});

export type LinearWebhookUser = z.infer<typeof linearWebhookUserSchema>;
export type LinearIssueUpdateEvent = z.infer<typeof linearIssueUpdateEventSchema>;
