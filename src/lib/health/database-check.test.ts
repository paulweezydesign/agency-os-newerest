import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const command = vi.fn();
  const connection: { db: { command: typeof command } | undefined; asPromise: ReturnType<typeof vi.fn> } = {
    db: { command },
    asPromise: vi.fn(),
  };
  return { command, connection, connectMongo: vi.fn() };
});

vi.mock("mongoose", () => ({ default: { connection: mocks.connection } }));
vi.mock("@/lib/db/mongodb", () => ({ connectMongo: mocks.connectMongo }));

import { pingDatabase } from "./database-check";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connection.db = { command: mocks.command };
  mocks.connectMongo.mockResolvedValue({ ready: true });
  mocks.connection.asPromise.mockImplementation(async () => mocks.connection);
  mocks.command.mockResolvedValue({ ok: 1 });
});

describe("pingDatabase", () => {
  it("connects through the app's helper, waits for the connection, and sends one ping", async () => {
    await pingDatabase();

    expect(mocks.connectMongo).toHaveBeenCalledTimes(1);
    expect(mocks.connection.asPromise).toHaveBeenCalledTimes(1);
    expect(mocks.command).toHaveBeenCalledTimes(1);
    expect(mocks.command).toHaveBeenCalledWith({ ping: 1 });
    expect(mocks.connectMongo.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.connection.asPromise.mock.invocationCallOrder[0],
    );
    expect(mocks.connection.asPromise.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.command.mock.invocationCallOrder[0],
    );
  });

  it("rejects without pinging when the helper cannot connect", async () => {
    mocks.connectMongo.mockRejectedValue(new Error("MONGODB_URI is required"));

    await expect(pingDatabase()).rejects.toThrow("MONGODB_URI is required");
    expect(mocks.command).not.toHaveBeenCalled();
  });

  it("rejects when a connect that was already in flight fails", async () => {
    mocks.connection.asPromise.mockRejectedValue(new Error("server selection timed out"));

    await expect(pingDatabase()).rejects.toThrow("server selection timed out");
    expect(mocks.command).not.toHaveBeenCalled();
  });

  it("rejects instead of reporting a connection that has no database handle", async () => {
    mocks.connection.db = undefined;

    await expect(pingDatabase()).rejects.toThrow("no database handle");
  });

  it("rejects when the ping fails", async () => {
    mocks.command.mockRejectedValue(new Error("not reachable"));

    await expect(pingDatabase()).rejects.toThrow("not reachable");
  });
});
