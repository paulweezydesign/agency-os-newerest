import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));

// next/font needs Next's compiler; a font only contributes its class name here.
vi.mock("next/font/google", () => ({
  Geist: () => ({ variable: "geist-sans" }),
  Geist_Mono: () => ({ variable: "geist-mono" }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
import ErrorPage, { ErrorContent } from "./error";
import GlobalErrorPage, { applyStoredTheme, reloadPage } from "./global-error";
import { THEME_BOOTSTRAP_SCRIPT } from "@/lib/theme/theme-preference";

// What a failed database call can put in an error: none of it may reach the page.
const SECRET_MESSAGE = "connect failed: mongodb://placeholder-user:placeholder-password@db.example.test/agency";
const SECRET_STACK = "at connectToDatabase (/srv/app/src/lib/db/mongoose.ts:42:7)";

const failure = (digest?: string) => {
  const error = new Error(SECRET_MESSAGE) as Error & { digest?: string };
  error.stack = `Error: ${SECRET_MESSAGE}\n    ${SECRET_STACK}`;
  if (digest) error.digest = digest;
  return error;
};

const PAGES = [
  ["error page", ErrorPage],
  ["global error page", GlobalErrorPage],
] as const;

const render = (page: (typeof PAGES)[number][1], digest?: string) =>
  renderToStaticMarkup(createElement(page, { error: failure(digest), reset: vi.fn() }));

const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

describe.each(PAGES)("the %s", (_name, page) => {
  it("is one main landmark with one h1 that takes focus, and says what happened", () => {
    const html = render(page);

    expect(count(html, /<main\b/g)).toBe(1);
    expect(count(html, /<h1\b/g)).toBe(1);
    expect(html).toMatch(/<h1 tabindex="-1"[^>]*>This page could not be shown<\/h1>/);
    expect(html).toContain("Nothing you typed elsewhere was changed by this message.");
  });

  it("offers Try again, the dashboard and the home page", () => {
    const html = render(page);

    expect(html).toMatch(/<button type="button"[^>]*>Try again<\/button>/);
    expect(html).toMatch(/<a [^>]*href="\/dashboard"[^>]*>Go to the dashboard<\/a>/);
    expect(html).toMatch(/<a [^>]*href="\/"[^>]*>Go to the home page<\/a>/);
  });

  it("never shows the error's message or stack", () => {
    const html = render(page, "4011862514");

    expect(html).not.toContain("mongodb://");
    expect(html).not.toContain("placeholder-password");
    expect(html).not.toContain("connect failed");
    expect(html).not.toContain(SECRET_STACK);
    expect(html).not.toContain("mongoose.ts");
  });

  it("shows the digest as a reference to quote, and nothing in its place when there is none", () => {
    expect(render(page, "4011862514")).toContain(
      'Reference to quote if you report this: <code class="text-slate-900">4011862514</code>',
    );
    expect(render(page)).not.toContain("Reference to quote");
  });
});

// The ErrorContent element a page renders, found without rendering it.
const contentOf = (node: ReactNode): ReactElement<{ retry: () => void }> | undefined => {
  if (Array.isArray(node)) return node.map(contentOf).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === ErrorContent) return node as ReactElement<{ retry: () => void }>;
  return contentOf(node.props.children);
};

describe("Try again", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("asks the server for the page again before it renders the page again", () => {
    const reset = vi.fn();

    contentOf(ErrorPage({ error: failure(), reset }))!.props.retry();

    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(router.refresh.mock.invocationCallOrder[0]).toBeLessThan(reset.mock.invocationCallOrder[0]!);
  });

  it("loads the whole document again when the root layout failed", () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });

    const retry = contentOf(GlobalErrorPage({ error: failure(), reset: vi.fn() }))!.props.retry;
    retry();

    expect(retry).toBe(reloadPage);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("the global error page", () => {
  it("brings its own document, fonts and stored theme, without the root layout", () => {
    const html = render(GlobalErrorPage);

    expect(html).toMatch(/^<html lang="en" class="dark">/);
    expect(html).toContain("<title>Page could not be shown</title>");
    expect(html).toContain(`<script>${THEME_BOOTSTRAP_SCRIPT}</script>`);
    expect(html).toContain('<body class="geist-sans geist-mono antialiased"><main');
  });
});

describe("the theme of the global error page in the browser", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const documentIn = (stored: () => string | null) => {
    const classes = new Set(["dark"]);
    const root = {
      classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)) },
      style: { colorScheme: "" },
    };
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("localStorage", { getItem: stored });
    return { classes, root };
  };

  it("applies the stored light theme over the dark default", () => {
    const { classes, root } = documentIn(() => "light");

    applyStoredTheme();

    expect(classes.has("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
  });

  it("keeps the dark default when storage is unavailable", () => {
    const { classes, root } = documentIn(() => {
      throw new Error("storage is unavailable");
    });

    applyStoredTheme();

    expect(classes.has("dark")).toBe(true);
    expect(root.style.colorScheme).toBe("dark");
  });
});
