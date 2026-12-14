import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TENANT_ID, SEED_CLIENT_ID } from "@/lib/auth/seed-users";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { ensureSeedPortalClient } from "./ensure-seed-client";

const duplicateKey = () => Object.assign(new Error("E11000 duplicate key error"), { code: 11000 });

describe("ensureSeedPortalClient", () => {
  it("creates the example Client once and returns it afterwards", async () => {
    const clients = createClientService(createInMemoryClientRepository());

    const first = await ensureSeedPortalClient(clients);
    const second = await ensureSeedPortalClient(clients);

    expect(first).toMatchObject({ id: SEED_CLIENT_ID, tenantId: DEFAULT_TENANT_ID, name: "Acme Co" });
    expect(second).toEqual(first);
    expect(await clients.list(DEFAULT_TENANT_ID)).toHaveLength(1);
  });

  it("returns the Client another first visit created between its read and its write", async () => {
    const clients = createClientService(createInMemoryClientRepository());
    const stored = await clients.create({ tenantId: DEFAULT_TENANT_ID, id: SEED_CLIENT_ID, name: "Acme Co" });
    // This visit read before the other one wrote, so it saw nothing and its own write is refused.
    const get = vi.spyOn(clients, "get").mockResolvedValueOnce(null);
    const create = vi.spyOn(clients, "create").mockRejectedValueOnce(duplicateKey());

    await expect(ensureSeedPortalClient(clients)).resolves.toEqual(stored);

    expect(create).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("still fails when the Client could not be created and is not there", async () => {
    const clients = createClientService(createInMemoryClientRepository());
    vi.spyOn(clients, "create").mockRejectedValueOnce(new Error("store down"));

    await expect(ensureSeedPortalClient(clients)).rejects.toThrow("store down");
    expect(await clients.list(DEFAULT_TENANT_ID)).toEqual([]);
  });
});
