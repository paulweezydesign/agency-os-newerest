import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedUsers } from "@/lib/auth/seed-users";
import { seedPasswords } from "@/lib/demo/demo-credentials";

vi.mock("@/auth", () => ({ signIn: vi.fn() }));
vi.mock("next-auth", () => ({ AuthError: class AuthError extends Error {} }));
vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));

import SignInPage from "./page";

const render = async (searchParams: { callbackUrl?: string; error?: string } = {}) =>
  renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve(searchParams) }));

const seedSecrets = seedUsers.flatMap((user) => [user.email, seedPasswords[user.id]]);

beforeEach(() => {
  vi.stubEnv("AUTH_GITHUB_ID", "test-github-client-id");
  vi.stubEnv("AUTH_GITHUB_SECRET", "test-github-client-secret");
  vi.stubEnv("AGENCYOS_ENABLE_DEMO_AUTH", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the sign-in page on a production build with AGENCYOS_ENABLE_DEMO_AUTH=true", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
  });

  it("offers GitHub only: no password field and no demo form", async () => {
    const html = await render();

    expect(html).toContain("Continue with GitHub");
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain("Local development login");
  });

  it("names no seed account or password", async () => {
    const html = await render({ error: "CredentialsSignin" });

    for (const secret of seedSecrets) expect(html).not.toContain(secret);
  });

  it("says the same thing for every failed sign-in", async () => {
    const denied = await render({ error: "AccessDenied" });
    const other = await render({ error: "Configuration" });

    expect(denied).toContain("Sign-in was not completed or this GitHub account is not authorized.");
    expect(denied).toBe(other);
  });
});

describe("the sign-in page in local development with demo sign-in on", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
  });

  it("shows the demo form with empty fields and names no seed account or password", async () => {
    const html = await render();

    expect(html).toContain("Local development login");
    expect(html).toContain('type="password"');
    expect(html).not.toMatch(/<input[^>]*\svalue=/);
    expect(html).not.toMatch(/<input[^>]*\splaceholder=/);
    for (const secret of seedSecrets) expect(html).not.toContain(secret);
  });
});
