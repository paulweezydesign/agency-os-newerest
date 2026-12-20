import { afterEach, describe, expect, it, vi } from "vitest";
import { logUnwrittenErrorEntry } from "./unwritten-error-entry";

describe("logUnwrittenErrorEntry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs no part of a rejection that is not an Error", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    logUnwrittenErrorEntry("research", "exaSearch", "corr-1")("connection to db.example.test:27017 closed");

    expect(logged.mock.calls).toEqual([
      [
        "[agents] research exaSearch failed and its error entry was not written (correlation corr-1): unknown error",
      ],
    ]);
  });
});
