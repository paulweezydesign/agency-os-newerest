import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDesignReview,
  DESIGN_REVIEW_UNREACHABLE,
  designReviewServerError,
} from "./create-design-review-form";

const PROJECT_ID = "0123456789abcdef01234567";
const fields = {
  title: "Home page design",
  assetUrl: "https://assets.example.test/design.png",
  figmaUrl: "",
};

const answer = (response: Response | Error) => {
  const fetchStub = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fetchStub);
  return fetchStub;
};

describe("creating a design review from the Project page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends what the operator typed, leaving out empty links", async () => {
    const fetchStub = answer(Response.json({ id: "review" }, { status: 201 }));

    await expect(createDesignReview(PROJECT_ID, fields)).resolves.toBeNull();

    expect(fetchStub).toHaveBeenCalledWith(
      `/api/projects/${PROJECT_ID}/design-reviews`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ title: fields.title, assetUrl: fields.assetUrl }),
      }),
    );
  });

  it("says AgencyOS could not be reached when the request fails, instead of throwing", async () => {
    answer(new TypeError("Failed to fetch"));

    const message = await createDesignReview(PROJECT_ID, fields);

    expect(message).toBe(DESIGN_REVIEW_UNREACHABLE);
    expect(message).toContain("What you typed is still here.");
    expect(message).not.toContain("Failed to fetch");
  });

  it("names the status when the answer is not JSON, such as a proxy's 502 page", async () => {
    answer(new Response("<html><body>Bad gateway</body></html>", {
      status: 502,
      headers: { "Content-Type": "text/html" },
    }));

    const message = await createDesignReview(PROJECT_ID, fields);

    expect(message).toBe(designReviewServerError(502));
    expect(message).toContain("HTTP 502");
  });

  it("shows the app's own message for a refusal", async () => {
    answer(Response.json(
      { error: "Failed to attach Figma file: Figma is not connected." },
      { status: 503 },
    ));

    await expect(createDesignReview(PROJECT_ID, fields)).resolves.toBe(
      "Failed to attach Figma file: Figma is not connected.",
    );
  });

  it("falls back to a fixed message for a refusal without one", async () => {
    answer(Response.json({}, { status: 400 }));

    await expect(createDesignReview(PROJECT_ID, fields)).resolves.toBe(
      "Failed to create design review",
    );
  });
});
