import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { THEME_BOOTSTRAP_SCRIPT } from "@/lib/theme/theme-preference";

const request = vi.hoisted(() => ({ headers: new Headers() }));

// next/font needs Next's compiler; a font only contributes its class name here.
vi.mock("next/font/google", () => ({
  Geist: () => ({ variable: "geist-sans" }),
  Geist_Mono: () => ({ variable: "geist-mono" }),
}));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
import RootLayout from "./layout";

// The x-nonce request header src/middleware.ts sets on every page request.
const NONCE = "ZDZhNjE4YzUtM2Q0Yi00ZWQ3LWJmNmEtMjU1ZjE2NDE3YzBm";

const render = async (headers: Record<string, string>) => {
  request.headers = new Headers(headers);
  return renderToStaticMarkup(await RootLayout({ children: null }));
};

describe("the root layout", () => {
  it("gives the theme script the nonce of the request, so the page policy lets it run", async () => {
    const html = await render({ "x-nonce": NONCE });

    expect(html).toContain(`<script nonce="${NONCE}">${THEME_BOOTSTRAP_SCRIPT}</script>`);
  });

  it("writes no script without it", async () => {
    const scripts = [...(await render({ "x-nonce": NONCE })).matchAll(/<script\b[^>]*>/g)].map(([tag]) => tag);

    expect(scripts).toEqual([`<script nonce="${NONCE}">`]);
  });
});
