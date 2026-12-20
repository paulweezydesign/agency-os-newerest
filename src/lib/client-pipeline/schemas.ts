import { z } from "zod";

// Do not coerce blank strings, null, or booleans to 0. Those values would
// silently disqualify a lead instead of reporting a malformed score.
const leadScoreSchema = z.preprocess(
  (value) =>
    typeof value === "string" && /^[0-9]+$/.test(value.trim())
      ? Number(value.trim())
      : value,
  z.number().int().min(0).max(100),
);

export const runClientPipelineInputSchema = z.object({
  leadScore: leadScoreSchema,
  // Saved as the Client's contact email: 320 characters is the longest recipient Resend accepts.
  contactEmail: z
    .string()
    .trim()
    .email()
    .max(320, "Enter one email address, such as name@example.com.")
    .optional(),
});

export type RunClientPipelineBody = z.infer<typeof runClientPipelineInputSchema>;
