import { z } from "zod";

export const taskStatusSchema = z.enum(["todo", "in_progress", "done"]);

export const createTaskInputSchema = z.object({
  title: z.string().trim().min(1, "Enter a title for the task."),
  description: z.string().trim().optional(),
  assignee: z.string().trim().min(1).nullable().optional(),
});

export const updateTaskInputSchema = z.object({
  title: z.string().trim().min(1).optional(),
  description: z.string().trim().optional(),
  status: taskStatusSchema.optional(),
  assignee: z.string().trim().min(1).nullable().optional(),
});

// An email address is at most 254 characters (RFC 5321), and so is any name AgencyOS takes.
const TRACKER_ASSIGNEE_MAX_LENGTH = 254;

/**
 * An assignee typed in Linear or Monday.com. The value reaches agents through
 * the Task, so it is accepted only with 1 to 254 characters (code points) and
 * none of these: a control character (Unicode category Cc, which includes
 * line feed and tab), a line or paragraph separator (Zl, Zp), or a
 * bidirectional embedding, override or isolate control (U+202A to U+202E,
 * U+2066 to U+2069), which makes text read differently from what it is. Every
 * other character is allowed, so real names and Monday.com people columns
 * naming several people keep working.
 */
const trackerAssigneeSchema = z
  .string()
  .min(1)
  .refine((value) => [...value].length <= TRACKER_ASSIGNEE_MAX_LENGTH)
  .refine((value) => !/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/u.test(value));

export const taskSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  status: taskStatusSchema,
  assignee: z.string().nullable(),
  mondayItemId: z.string().nullable(),
  linearIssueId: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const isAcceptedTrackerAssignee = (value: string): boolean =>
  trackerAssigneeSchema.safeParse(value).success;

export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskInputSchema>;
export type Task = z.infer<typeof taskSchema>;
