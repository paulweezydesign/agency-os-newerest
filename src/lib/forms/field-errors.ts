import type { ZodError } from "zod";

/**
 * What is wrong with each field of a refused save, by the field's form name:
 * one plain sentence each, shown next to the field. Only fields with a
 * problem are listed.
 */
export type FieldErrors = Readonly<Record<string, string>>;

/** The first problem of each top-level field of a Zod refusal, in the schema's own words. */
export const fieldErrorsFrom = (error: ZodError): FieldErrors => {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = issue.path[0];
    if (typeof field !== "string" || field in errors) continue;
    errors[field] = issue.message;
  }
  return errors;
};

/**
 * The 400 body for a refused request: the same "Invalid request" as before,
 * plus `fieldErrors` when the refusal names fields, so a caller can say which.
 */
export const invalidRequestBody = (
  error: ZodError,
): { error: string; fieldErrors?: FieldErrors } => {
  const fieldErrors = fieldErrorsFrom(error);
  return Object.keys(fieldErrors).length > 0
    ? { error: "Invalid request", fieldErrors }
    : { error: "Invalid request" };
};

/** Reads `fieldErrors` from an API error body, if it has any. */
export const fieldErrorsOf = (body: unknown): FieldErrors | undefined => {
  if (typeof body !== "object" || body === null || !("fieldErrors" in body)) return undefined;
  const value = (body as { fieldErrors: unknown }).fieldErrors;
  if (typeof value !== "object" || value === null) return undefined;
  const errors: Record<string, string> = {};
  for (const [field, message] of Object.entries(value)) {
    if (typeof message === "string") errors[field] = message;
  }
  return Object.keys(errors).length > 0 ? errors : undefined;
};

/**
 * The form's answer when fields were refused: a short line for the alert, as
 * each field carries its own message.
 */
export const fieldErrorSummary = (fieldErrors: FieldErrors): string => {
  const count = Object.keys(fieldErrors).length;
  return count === 1
    ? "Nothing was saved: one field needs a change."
    : `Nothing was saved: ${count} fields need a change.`;
};

/** Moves focus to the first field the last save refused; true when there was one. */
export const focusFirstInvalidField = (form: HTMLFormElement | null): boolean => {
  const field = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
  field?.focus();
  return Boolean(field);
};

/**
 * A form state for refused fields, or for a plain error when none were named.
 * Actions use it to turn an API error body into what the form shows.
 */
export const refusedState = (
  body: unknown,
  fallback: string,
): { error: string; fieldErrors?: FieldErrors } => {
  const fieldErrors = fieldErrorsOf(body);
  if (fieldErrors) return { error: fieldErrorSummary(fieldErrors), fieldErrors };
  const message =
    typeof body === "object" && body !== null && "error" in body &&
    typeof (body as { error: unknown }).error === "string"
      ? (body as { error: string }).error
      : fallback;
  return { error: message };
};

/** The id of the message shown under a field, from the form's `useId()`. */
export const fieldErrorId = (formId: string, field: string): string => `${formId}-${field}-error`;

/**
 * The attributes that tie a field to its message: marked invalid and
 * described by the message when the last save refused it, nothing otherwise.
 */
export const fieldErrorProps = (
  state: { fieldErrors?: FieldErrors },
  formId: string,
  field: string,
): { "aria-invalid"?: true; "aria-describedby"?: string } =>
  state.fieldErrors?.[field]
    ? { "aria-invalid": true, "aria-describedby": fieldErrorId(formId, field) }
    : {};
