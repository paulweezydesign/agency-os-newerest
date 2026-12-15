import { describe, expect, it } from "vitest";
import { watchPage } from "../../../scripts/ui-check/checks/console.mjs";

type Handler = (subject: unknown) => void;

const fakePage = () => {
  const handlers = new Map<string, Handler[]>();
  const mainFrame = { name: "main" };
  const page = {
    on: (event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    mainFrame: () => mainFrame,
    url: () => "http://localhost:3000/",
    route: async () => undefined,
  };
  const emit = (event: string, subject: unknown) => handlers.get(event)?.forEach(handler => handler(subject));
  const request = (url: string, navigation = false) => ({
    url: () => url,
    method: () => "GET",
    isNavigationRequest: () => navigation,
    frame: () => mainFrame,
    failure: () => null,
  });
  return { page, emit, request, mainFrame };
};

const pending = async (events: Awaited<ReturnType<typeof watchPage>>) => {
  await events.settled(10, 80);
  return events.take().filter(event => event.kind === "request-pending").map(event => event.url);
};

describe("requests the browser check waits for", () => {
  it("reports a request of the page that never ends", async () => {
    const { page, emit, request } = fakePage();
    const events = await watchPage(page);

    emit("request", request("http://localhost:3000/api/slow"));

    expect(await pending(events)).toEqual(["http://localhost:3000/api/slow"]);
  });

  it("does not wait for a request that ended", async () => {
    const { page, emit, request } = fakePage();
    const events = await watchPage(page);
    const done = request("http://localhost:3000/api/quick");

    emit("request", done);
    emit("requestfinished", done);

    expect(await pending(events)).toEqual([]);
  });

  it("forgets what the page being left sent, before and after the next document was requested", async () => {
    const { page, emit, request, mainFrame } = fakePage();
    const events = await watchPage(page);
    const nextDocument = request("http://localhost:3000/dashboard/projects/p1", true);

    emit("request", request("http://localhost:3000/dashboard/clients/c1?_rsc=before"));
    emit("request", nextDocument);
    // The old page is still running while the server prepares the next one.
    emit("request", request("http://localhost:3000/dashboard/clients/c1?_rsc=after"));
    emit("framenavigated", mainFrame);
    emit("requestfinished", nextDocument);

    expect(await pending(events)).toEqual([]);
  });

  it("still reports a request the next document sends and never ends", async () => {
    const { page, emit, request, mainFrame } = fakePage();
    const events = await watchPage(page);
    const nextDocument = request("http://localhost:3000/dashboard/projects/p1", true);

    emit("request", nextDocument);
    emit("framenavigated", mainFrame);
    emit("request", request("http://localhost:3000/api/projects/p1/tasks"));
    emit("requestfinished", nextDocument);

    expect(await pending(events)).toEqual(["http://localhost:3000/api/projects/p1/tasks"]);
  });

  it("goes back to tracking when the next document fails to load", async () => {
    const { page, emit, request } = fakePage();
    const events = await watchPage(page);
    const nextDocument = request("http://localhost:3000/dashboard/projects/p1", true);

    emit("request", nextDocument);
    emit("requestfailed", nextDocument);
    emit("request", request("http://localhost:3000/api/slow"));

    expect(await pending(events)).toEqual(["http://localhost:3000/api/slow"]);
  });

  it("keeps tracking through a navigation in another frame", async () => {
    const { page, emit, request } = fakePage();
    const events = await watchPage(page);
    const framed = { ...request("http://localhost:3000/embedded", true), frame: () => ({ name: "child" }) };

    emit("request", framed);
    emit("requestfinished", framed);
    emit("request", request("http://localhost:3000/api/slow"));

    expect(await pending(events)).toEqual(["http://localhost:3000/api/slow"]);
  });
});
