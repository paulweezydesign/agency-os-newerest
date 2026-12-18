import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  fieldErrorProps,
  fieldErrorsFrom,
  fieldErrorsOf,
  fieldErrorSummary,
  invalidRequestBody,
  refusedState,
} from "./field-errors";

const schema = z
  .object({
    name: z.string().trim().min(1, "Enter a name.").max(5, "Keep it short."),
    start: z.string(),
    end: z.string(),
  })
  .refine((value) => value.end >= value.start, { message: "End after start.", path: ["end"] });

const refusal = (input: unknown) => {
  const result = schema.safeParse(input);
  if (result.success) throw new Error("expected a refusal");
  return result.error;
};

describe("fieldErrorsFrom", () => {
  it("keeps the first message of each field, by the field's name", () => {
    expect(fieldErrorsFrom(refusal({ name: " ", start: "a", end: "b" }))).toEqual({ name: "Enter a name." });
    // Zod still checks the dates when the name is refused, so both are named at once.
    expect(fieldErrorsFrom(refusal({ name: " ", start: "b", end: "a" }))).toEqual({
      name: "Enter a name.",
      end: "End after start.",
    });
    expect(fieldErrorsFrom(refusal({ name: "ok", start: "b", end: "a" }))).toEqual({ end: "End after start." });
  });

  it("leaves out a refusal of the whole body, which names no field", () => {
    expect(fieldErrorsFrom(refusal("not an object"))).toEqual({});
  });
});

describe("invalidRequestBody", () => {
  it("keeps the old error and adds fieldErrors only when there are some", () => {
    expect(invalidRequestBody(refusal({ name: " ", start: "a", end: "b" }))).toEqual({
      error: "Invalid request",
      fieldErrors: { name: "Enter a name." },
    });
    expect(invalidRequestBody(refusal(null))).toEqual({ error: "Invalid request" });
  });
});

describe("fieldErrorsOf", () => {
  it("reads only string messages, and nothing from a body without any", () => {
    expect(fieldErrorsOf({ error: "x", fieldErrors: { a: "A", b: 3 } })).toEqual({ a: "A" });
    expect(fieldErrorsOf({ error: "x", fieldErrors: { b: 3 } })).toBeUndefined();
    expect(fieldErrorsOf({ error: "x" })).toBeUndefined();
    expect(fieldErrorsOf(null)).toBeUndefined();
  });
});

describe("refusedState", () => {
  it("summarises named fields and passes any other error through as it was", () => {
    expect(refusedState({ error: "Invalid request", fieldErrors: { a: "A" } }, "fallback")).toEqual({
      error: fieldErrorSummary({ a: "A" }),
      fieldErrors: { a: "A" },
    });
    expect(refusedState({ error: "Project not found" }, "fallback")).toEqual({ error: "Project not found" });
    expect(refusedState({}, "fallback")).toEqual({ error: "fallback" });
  });

  it("counts the fields in the summary", () => {
    expect(fieldErrorSummary({ a: "A" })).toBe("Nothing was saved: one field needs a change.");
    expect(fieldErrorSummary({ a: "A", b: "B" })).toBe("Nothing was saved: 2 fields need a change.");
  });
});

describe("fieldErrorProps", () => {
  it("marks only a refused field, described by its own message", () => {
    const state = { fieldErrors: { a: "A" } };
    expect(fieldErrorProps(state, "f1", "a")).toEqual({ "aria-invalid": true, "aria-describedby": "f1-a-error" });
    expect(fieldErrorProps(state, "f1", "b")).toEqual({});
    expect(fieldErrorProps({}, "f1", "a")).toEqual({});
  });
});
