import { describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import {
  FigmaClientError,
  type FigmaClient,
} from "@/lib/figma/figma-client";
import { createInMemoryFigmaClient } from "@/lib/figma/figma-client.fake";
import {
  findIntegrationError,
  IntegrationNotConfiguredError,
} from "@/lib/integrations/errors";
import { notConfiguredError } from "@/lib/integrations/registry";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryDesignReviewRepository } from "./design-review-repository";
import {
  createDesignReviewService,
  DesignReviewNotFoundError,
  DesignReviewStateError,
  FigmaAttachError,
} from "./design-review-service";
import type { DesignReview } from "./schemas";

const seededFigma = () => {
  const figma = createInMemoryFigmaClient();
  figma.seedFile({ key: "AbCdEf123", name: "Homepage Frame" });
  return figma;
};

const setup = async (figma: FigmaClient = seededFigma()) => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const reviews = createDesignReviewService({
    reviews: createInMemoryDesignReviewRepository(),
    projects,
    figma,
    actionLogs,
  });
  const client = await clients.create({ tenantId: "t1", name: "Acme" });
  const project = await projects.create({
    tenantId: "t1",
    clientId: client.id,
    name: "Site",
    budget: 1000,
    timelineStart: "2026-01-01",
    timelineEnd: "2026-02-01",
  });
  return { reviews, project, figma, actionLogs };
};

describe("design review service", () => {
  it("creates, annotates, and approves a review", async () => {
    const { reviews, project } = await setup();

    const created = await reviews.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Homepage",
      assetUrl: "https://cdn.example.com/home.png",
    });
    expect(created.status).toBe("pending");

    const annotated = await reviews.annotate({
      tenantId: "t1",
      reviewId: created.id,
      annotation: "Tighten spacing",
    });
    expect(annotated.status).toBe("annotated");

    const approved = await reviews.decide({
      tenantId: "t1",
      projectId: project.id,
      reviewId: created.id,
      decision: "approve",
      decidedBy: "user-client",
    });
    expect(approved.status).toBe("approved");
    expect(approved.decidedBy).toBe("user-client");
  });

  it("rejects after approval is blocked", async () => {
    const { reviews, project } = await setup();
    const created = await reviews.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Logo",
      assetUrl: "https://cdn.example.com/logo.png",
    });
    await reviews.decide({
      tenantId: "t1",
      projectId: project.id,
      reviewId: created.id,
      decision: "reject",
      decidedBy: "user-client",
      annotation: "Wrong palette",
    });

    await expect(
      reviews.decide({
        tenantId: "t1",
        projectId: project.id,
        reviewId: created.id,
        decision: "approve",
        decidedBy: "user-client",
      }),
    ).rejects.toBeInstanceOf(DesignReviewStateError);
  });

  it("refuses a decided review before attempting a write", async () => {
    const { project } = await setup();
    const repository = createInMemoryDesignReviewRepository();
    const reviews = createDesignReviewService({
      reviews: repository,
      projects: { get: async () => null },
    });
    const created = await repository.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Logo",
      assetUrl: "https://cdn.example.com/logo.png",
    });
    await reviews.decide({
      tenantId: "t1",
      projectId: project.id,
      reviewId: created.id,
      decision: "approve",
      decidedBy: "user-client",
    });
    const update = vi.spyOn(repository, "update");

    await expect(
      reviews.decide({
        tenantId: "t1",
        projectId: project.id,
        reviewId: created.id,
        decision: "reject",
        decidedBy: "user-client",
      }),
    ).rejects.toThrow("Review already approved");
    await expect(
      reviews.annotate({
        tenantId: "t1",
        reviewId: created.id,
        annotation: "Too late",
      }),
    ).rejects.toThrow("Cannot annotate a approved review");
    expect(update).not.toHaveBeenCalled();
  });

  it("attaches a Figma deep-link and still supports approve", async () => {
    const { reviews, project } = await setup();

    const created = await reviews.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Figma homepage",
      figmaUrl: "https://www.figma.com/file/AbCdEf123/Homepage",
      correlationId: "corr-figma-1",
    });

    expect(created.figmaFileKey).toBe("AbCdEf123");
    expect(created.figmaFileName).toBe("Homepage Frame");
    expect(created.assetUrl).toBe(
      "https://www.figma.com/file/AbCdEf123/Homepage",
    );

    const approved = await reviews.decide({
      tenantId: "t1",
      projectId: project.id,
      reviewId: created.id,
      decision: "approve",
      decidedBy: "user-client",
    });
    expect(approved.status).toBe("approved");
  });

  it("logs actionable errors when Figma attach fails", async () => {
    const { reviews, project, actionLogs } = await setup();

    await expect(
      reviews.create({
        tenantId: "t1",
        projectId: project.id,
        title: "Broken Figma",
        figmaUrl: "https://www.figma.com/design/MissingKey99/Broken",
        correlationId: "corr-figma-fail",
      }),
    ).rejects.toBeInstanceOf(FigmaAttachError);

    const logs = await actionLogs.listByCorrelationId("t1", "corr-figma-fail");
    expect(logs).toHaveLength(1);
    expect(logs[0]?.status).toBe("error");
    expect(logs[0]?.toolName).toBe("figma.getFile");
  });

  it("tells the operator which Figma file was not found", async () => {
    const { reviews, project } = await setup();

    await expect(
      reviews.create({
        tenantId: "t1",
        projectId: project.id,
        title: "Broken Figma",
        figmaUrl: "https://www.figma.com/design/MissingKey99/Broken",
      }),
    ).rejects.toThrow(
      'Failed to attach Figma file: Figma file "MissingKey99" was not found. Check the link and token access. Fix the link or token and retry.',
    );
  });

  it("asks Figma once and leaves retrying to the client", async () => {
    let calls = 0;
    const { reviews, project, actionLogs } = await setup({
      getFile: async () => {
        calls += 1;
        throw new FigmaClientError(
          "Figma deep-link request failed (429): Rate limit exceeded",
          { status: 429, retryable: true },
        );
      },
    });

    await expect(
      reviews.create({
        tenantId: "t1",
        projectId: project.id,
        title: "Rate limited",
        figmaUrl: "https://www.figma.com/design/AbCdEf123/Homepage",
        correlationId: "corr-figma-429",
      }),
    ).rejects.toThrow(
      "Failed to attach Figma file: Figma deep-link request failed (429): Rate limit exceeded. Fix the link or token and retry.",
    );

    expect(calls).toBe(1);
    const logs = await actionLogs.listByCorrelationId("t1", "corr-figma-429");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      status: "error",
      toolName: "figma.getFile",
      output: {
        error: "Figma deep-link request failed (429): Rate limit exceeded",
      },
    });
  });

  it("fails closed and saves no review while Figma is not connected", async () => {
    const { reviews, project, actionLogs } = await setup({
      getFile: async () => {
        throw notConfiguredError("figma", {});
      },
    });

    const error = await reviews
      .create({
        tenantId: "t1",
        projectId: project.id,
        title: "Not connected",
        figmaUrl: "https://www.figma.com/design/AbCdEf123/Homepage",
        correlationId: "corr-figma-off",
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(FigmaAttachError);
    expect((error as FigmaAttachError).message).toBe(
      "Failed to attach Figma file: Figma deep-link is not connected. Set FIGMA_ACCESS_TOKEN in the server environment. Fix the link or token and retry.",
    );
    expect(findIntegrationError(error)).toBeInstanceOf(
      IntegrationNotConfiguredError,
    );
    expect(await reviews.listByProject("t1", project.id)).toEqual([]);
    const logs = await actionLogs.listByCorrelationId("t1", "corr-figma-off");
    expect(logs).toHaveLength(1);
    expect(logs[0]?.status).toBe("error");
  });

  it("lets only one of two concurrent decisions succeed", async () => {
    const { reviews, project } = await setup();
    const created = await reviews.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Homepage",
      assetUrl: "https://cdn.example.com/home.png",
    });
    const decide = (decision: "approve" | "reject") =>
      reviews.decide({
        tenantId: "t1",
        projectId: project.id,
        reviewId: created.id,
        decision,
        decidedBy: `user-${decision}`,
      });

    // Both read the review as pending before either writes.
    const [approved, rejected] = await Promise.allSettled([
      decide("approve"),
      decide("reject"),
    ]);

    expect(approved).toMatchObject({
      status: "fulfilled",
      value: { status: "approved", decidedBy: "user-approve" },
    });
    expect(rejected.status).toBe("rejected");
    const reason = (rejected as PromiseRejectedResult).reason as Error;
    expect(reason).toBeInstanceOf(DesignReviewStateError);
    expect(reason.message).toBe("Review already approved");
    expect(await reviews.listByProject("t1", project.id)).toEqual([
      (approved as PromiseFulfilledResult<DesignReview>).value,
    ]);
  });

  it("refuses an annotation that arrives after a decision", async () => {
    const { reviews, project } = await setup();
    const created = await reviews.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Homepage",
      assetUrl: "https://cdn.example.com/home.png",
    });

    const [, annotated] = await Promise.allSettled([
      reviews.decide({
        tenantId: "t1",
        projectId: project.id,
        reviewId: created.id,
        decision: "reject",
        annotation: "Wrong palette",
        decidedBy: "user-client",
      }),
      reviews.annotate({
        tenantId: "t1",
        reviewId: created.id,
        annotation: "Tighten spacing",
      }),
    ]);

    expect(annotated.status).toBe("rejected");
    const reason = (annotated as PromiseRejectedResult).reason as Error;
    expect(reason).toBeInstanceOf(DesignReviewStateError);
    expect(reason.message).toBe("Cannot annotate a rejected review");
    const [stored] = await reviews.listByProject("t1", project.id);
    expect(stored).toMatchObject({
      status: "rejected",
      annotation: "Wrong palette",
    });
    await expect(
      reviews.annotate({
        tenantId: "t1",
        reviewId: created.id,
        annotation: "Still too late",
      }),
    ).rejects.toThrow("Cannot annotate a rejected review");
  });

  it("keeps an annotation written while the Client was deciding", async () => {
    const { reviews, project } = await setup();
    const created = await reviews.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Homepage",
      assetUrl: "https://cdn.example.com/home.png",
    });
    await reviews.annotate({
      tenantId: "t1",
      reviewId: created.id,
      annotation: "First note",
    });

    // The decision reads the review before the annotation is written and
    // writes after it.
    const [, decided] = await Promise.all([
      reviews.annotate({
        tenantId: "t1",
        reviewId: created.id,
        annotation: "Tighten spacing",
      }),
      reviews.decide({
        tenantId: "t1",
        projectId: project.id,
        reviewId: created.id,
        decision: "approve",
        decidedBy: "user-client",
      }),
    ]);

    const [stored] = await reviews.listByProject("t1", project.id);
    expect(decided).toEqual(stored);
    expect(stored).toMatchObject({
      status: "approved",
      annotation: "Tighten spacing",
    });
  });

  it("reports a review that disappeared before the decision was written as not found", async () => {
    const { project } = await setup();
    const repository = createInMemoryDesignReviewRepository();
    const created = await repository.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Homepage",
      assetUrl: "https://cdn.example.com/home.png",
    });
    let reads = 0;
    const reviews = createDesignReviewService({
      reviews: {
        ...repository,
        getByTenantAndId: async (tenantId, id) =>
          (reads += 1) === 1 ? repository.getByTenantAndId(tenantId, id) : null,
        update: async () => null,
      },
      projects: { get: async () => null },
    });

    await expect(
      reviews.decide({
        tenantId: "t1",
        projectId: project.id,
        reviewId: created.id,
        decision: "approve",
        decidedBy: "user-client",
      }),
    ).rejects.toBeInstanceOf(DesignReviewNotFoundError);
  });
});
