import { z } from "zod";

export const createProjectInputSchema = z
  .object({
    name: z.string().trim().min(1, "Enter the project's name."),
    budget: z.coerce
      .number({ error: "Enter the budget as a number, such as 5000." })
      .nonnegative("The budget can't be less than zero."),
    timelineStart: z.string().trim().min(1, "Choose a start date."),
    timelineEnd: z.string().trim().min(1, "Choose an end date."),
  })
  .refine((value) => value.timelineEnd >= value.timelineStart, {
    message: "The end date must be on or after the start date.",
    path: ["timelineEnd"],
  });

export const projectSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  clientId: z.string().min(1),
  name: z.string().min(1),
  budget: z.number().nonnegative(),
  spend: z.number().nonnegative(),
  depositTotal: z.number().nonnegative().default(0),
  timelineStart: z.string().min(1),
  timelineEnd: z.string().min(1),
  githubRepo: z.string().nullable().optional(),
  createdAt: z.string().min(1),
});

const GITHUB_REPO_FORMAT = "Enter the repository as owner/name, such as acme/website.";

export const bindGithubRepoInputSchema = z.object({
  githubRepo: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
      GITHUB_REPO_FORMAT,
    )
    .refine(
      (repo) => repo.split("/").every((segment) => segment !== "." && segment !== ".."),
      GITHUB_REPO_FORMAT,
    ),
});

export const recordProjectSpendInputSchema = z.object({
  amount: z.coerce
    .number({ error: "Enter the amount as a number, such as 250." })
    .positive("Enter an amount greater than zero."),
});

/** A paid Checkout Session credited to a Project, in US dollars. */
export const creditDepositInputSchema = z.object({
  sessionId: z.string().min(1),
  amount: z.number().positive().finite(),
});

export const budgetAlertSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  threshold: z.union([z.literal(80), z.literal(100), z.literal(120)]),
  spend: z.number().nonnegative(),
  budget: z.number().nonnegative(),
  createdAt: z.string().min(1),
});

export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;
export type Project = z.infer<typeof projectSchema>;
export type BindGithubRepoInput = z.infer<typeof bindGithubRepoInputSchema>;
export type RecordProjectSpendInput = z.infer<
  typeof recordProjectSpendInputSchema
>;
export type BudgetAlert = z.infer<typeof budgetAlertSchema>;
export type CreditDepositInput = z.infer<typeof creditDepositInputSchema>;
