import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { areaFor, attachSources, groupProblems, normalise, problemsOf, renderSummary } from "../../../scripts/ui-check/report.mjs";
import { createSourceIndex } from "../../../scripts/ui-check/source.mjs";

const APP = "http://127.0.0.1:3100";
const outline = { kind: "outline", contrast: 5.4 };

// One page check with nothing wrong; each test adds the findings it is about.
const cleanEntry = (overrides = {}) => ({
  state: "dashboard", theme: "dark", viewport: "desktop", url: `${APP}/dashboard`, title: "AgencyOS",
  axe: { version: "4.14.1", violations: [] as unknown[], bestPractice: [] as unknown[], incomplete: [] as unknown[] },
  basics: { title: "AgencyOS", lang: "en", mains: 1, h1: 1, headings: [], skips: [] as unknown[] },
  layout: { width: 1280, documentWidth: 1280, overflow: false, cutOff: [] as unknown[], underFixed: [] as unknown[], smallTargets: [] as unknown[] },
  keyboard: { stops: [] as unknown[], complete: true, stuck: false, unreachable: [] as unknown[], unnamed: [] as unknown[] },
  console: [] as unknown[],
  ...overrides,
});

const contrastNode = (text: string, ratio: number) => ({
  selector: "p", snippet: `<p class="text-xs text-slate-500">${text}</p>`,
  contrast: { foreground: "#62748e", background: "#ffffff", ratio, required: 4.5 },
});
const contrast = (text: string, ratio = 4.1) => ({ id: "color-contrast", impact: "serious", help: "Elements must meet minimum color contrast ratio thresholds", helpUrl: "https://example.test/rule", tags: ["wcag2aa"], nodes: [contrastNode(text, ratio)] });
const button = { selector: "body > button", snippet: '<button class="fixed bottom-4 right-4">Light mode</button>', classes: "fixed bottom-4 right-4", text: "Light mode" };

describe("ui-check findings of one page check", () => {
  it("finds nothing on a clean page", () => {
    expect(problemsOf(cleanEntry())).toEqual([]);
  });
  it("keeps the colours and ratios of a contrast violation and marks best-practice rules", () => {
    const [wcag, advice] = problemsOf(cleanEntry({
      axe: { version: "4.14.1", violations: [contrast("Role")], bestPractice: [{ id: "region", impact: "moderate", help: "Content should be in landmarks", tags: [], nodes: [{ selector: "div", snippet: "<div>Loose</div>" }] }], incomplete: [] },
    }));
    expect(wcag).toMatchObject({ rule: "color-contrast", impact: "serious", level: "wcag", classes: "text-xs text-slate-500", text: "Role", detail: "#62748e on #ffffff: 4.1:1, needs 4.5:1" });
    expect(advice).toMatchObject({ rule: "region", level: "best-practice" });
  });
  it("turns the keyboard walk into findings", () => {
    const stop = { selector: "#save", snippet: '<button id="save">Save</button>', classes: "", text: "Save", covered: null, indicator: outline };
    const found = problemsOf(cleanEntry({
      keyboard: {
        complete: true, stuck: false,
        stops: [stop, { ...stop, selector: "#bare", indicator: { kind: "none", contrast: null } }, { ...stop, selector: "#faint", indicator: { kind: "outline", contrast: 1.2 } },
          { ...stop, selector: "#low", covered: { by: button, share: 0.2 } }, { ...stop, selector: "#hidden", covered: { by: button, share: 1 } }],
        unreachable: [{ selector: "#card", snippet: '<div id="card">Open</div>' }],
        unnamed: [{ selector: "#icon", snippet: '<button id="icon"></button>' }],
      },
    }));
    expect(found.map((problem) => [problem.rule, problem.kind, problem.impact, problem.selector])).toEqual([
      ["keyboard", "unreachable", "serious", "#card"],
      ["keyboard", "no-name", "serious", "#icon"],
      ["keyboard", "focus-covered", "serious", "body > button"],
      ["focus-indicator", "missing", "serious", "#bare"],
      ["focus-indicator", "low-contrast", "moderate", "#faint"],
    ]);
    expect(found[2].detail).toBe("2 controls, at most 100% of #hidden");
  });
  it("reports a stuck or unfinished walk", () => {
    const stop = { selector: "#trap", snippet: "<input id=\"trap\">", covered: null, indicator: outline };
    expect(problemsOf(cleanEntry({ keyboard: { stops: [stop], complete: false, stuck: true, unreachable: [], unnamed: [] } }))[0]).toMatchObject({ rule: "keyboard", kind: "stuck", impact: "critical", selector: "#trap" });
    expect(problemsOf(cleanEntry({ keyboard: { stops: [stop], complete: false, stuck: false, unreachable: [], unnamed: [] } }))[0]).toMatchObject({ kind: "walk-limit", impact: "minor" });
  });
  it("tells sideways scrolling from an element that is only cut off, also at 320 px", () => {
    const wide = { selector: "#wide", snippet: '<pre id="wide">long</pre>', left: 16, right: 616 };
    const scrolling = problemsOf(cleanEntry({ viewport: "phone", layout: { width: 390, documentWidth: 616, overflow: true, cutOff: [wide], underFixed: [], smallTargets: [], narrow: { width: 320, documentWidth: 616, overflow: true, cutOff: [wide] } } }));
    expect(scrolling.map((problem) => [problem.kind, problem.impact, problem.at])).toEqual([["horizontal-scroll", "serious", undefined], ["horizontal-scroll-320px", "serious", "320px"]]);
    const clipped = problemsOf(cleanEntry({ layout: { width: 1280, documentWidth: 1280, overflow: false, cutOff: [wide], underFixed: [], smallTargets: [] } }));
    expect(clipped[0]).toMatchObject({ kind: "cut-off", impact: "moderate", detail: "spans 16px to 616px of 1280px" });
    const unknown = problemsOf(cleanEntry({ layout: { width: 390, documentWidth: 400, overflow: true, cutOff: [], underFixed: [], smallTargets: [] } }));
    expect(unknown[0]).toMatchObject({ kind: "horizontal-scroll", selector: "html" });
  });
  it("reports content under a fixed element once, and small tap targets by kind", () => {
    const link = { selector: "li > a", snippet: '<a href="/x">Open</a>', under: button, overlap: "40x20" };
    const found = problemsOf(cleanEntry({
      layout: { width: 390, documentWidth: 390, overflow: false, cutOff: [], underFixed: [link, { ...link, selector: "li > p" }],
        smallTargets: [{ selector: "#tiny", snippet: '<button id="tiny"></button>', width: 12, height: 12, inline: false }, { selector: "p > a", snippet: '<a href="/y">here</a>', width: 30, height: 18, inline: true }] },
    }));
    expect(found.map((problem) => [problem.rule, problem.kind, problem.impact, problem.selector, problem.detail])).toEqual([
      ["overflow", "under-fixed", "moderate", "body > button", "2 elements, such as li > a (40x20px)"],
      ["tap-target", "small", "moderate", "#tiny", "12x12px"],
      ["tap-target", "inline-link", "minor", "p > a", "30x18px"],
    ]);
  });
  it("checks the page basics", () => {
    const found = problemsOf(cleanEntry({ basics: { title: "", lang: "", mains: 0, h1: 2, headings: [], skips: [{ level: 4, after: 2, text: "Deep", selector: "h4" }] } }));
    expect(found.map((problem) => [problem.rule, problem.kind, problem.impact])).toEqual([
      ["headings", "title", "serious"], ["headings", "lang", "serious"], ["headings", "main", "moderate"], ["headings", "h1", "moderate"], ["headings", "skipped-level", "moderate"],
    ]);
    expect(found[4].detail).toBe("h4 after h2");
  });
  it("leaves out console events the page state expects", () => {
    const found = problemsOf(cleanEntry({ console: [
      { kind: "http-error", text: "POST 400", url: `${APP}/api/clients`, expected: true },
      { kind: "page-error", text: "x is not defined", url: `${APP}/dashboard`, expected: false },
      { kind: "console-error", text: "Hydration failed", url: `${APP}/dashboard`, expected: false },
    ] }));
    expect(found.map((problem) => [problem.rule, problem.kind, problem.impact])).toEqual([["console", "page-error", "serious"], ["console", "console-error", "moderate"]]);
  });
});

describe("ui-check grouping", () => {
  it("replaces ids, addresses and numbers so the same problem compares equal", () => {
    expect(normalise("Lead 8a2afc36-bb20-48e5-9cf4-dd9f2d0a8eac of 507f1f77bcf86cd7994390aa at http://127.0.0.1:43421/x took 12ms"))
      .toBe("Lead <uuid> of <id> at http://<app>/x took 0ms");
  });
  it("makes one group of the same problem across page states, themes and viewports", () => {
    const withContrast = (overrides: object, text: string) => cleanEntry({ ...overrides, axe: { version: "4.14.1", violations: [contrast(text)], bestPractice: [], incomplete: [] } });
    const groups = groupProblems([
      withContrast({}, "Role"),
      withContrast({ theme: "light", viewport: "phone" }, "Tenant"),
      withContrast({ state: "clients-list", url: `${APP}/dashboard/clients`, theme: "light" }, "Created"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ rule: "color-contrast", impact: "serious", count: 3, states: ["dashboard", "clients-list"], themes: ["dark", "light"], viewports: ["desktop", "phone"], selector: "p" });
    expect(groups[0].id).toMatch(/^color-contrast-[0-9a-f]{6}$/);
    expect(groups[0].details).toEqual(["#62748e on #ffffff: 4.1:1, needs 4.5:1 (dark)", "#62748e on #ffffff: 4.1:1, needs 4.5:1 (light)"]);
  });
  it("keeps different problems apart and gives a 320 px finding its own viewport", () => {
    const wide = { selector: "#wide", snippet: '<pre class="wide">long</pre>', left: 16, right: 616 };
    const groups = groupProblems([cleanEntry({
      viewport: "phone",
      layout: { width: 390, documentWidth: 390, overflow: false, cutOff: [], underFixed: [], smallTargets: [], narrow: { width: 320, documentWidth: 616, overflow: true, cutOff: [wide] } },
      keyboard: { stops: [], complete: true, stuck: false, unreachable: [{ selector: "#a", snippet: "<div>Open client</div>" }, { selector: "#b", snippet: "<div>Open project</div>" }], unnamed: [] },
    })]);
    expect(groups.map((group) => [group.rule, group.kind, group.viewports])).toEqual([
      ["keyboard", "unreachable", ["phone"]], ["keyboard", "unreachable", ["phone"]], ["overflow", "horizontal-scroll-320px", ["320px"]],
    ]);
  });
  it("groups small tap targets by where they lead, so the same link classes stay apart", () => {
    const small = (url: string, href: string, text: string) => cleanEntry({
      url, viewport: "phone",
      layout: { width: 390, documentWidth: 390, overflow: false, cutOff: [], underFixed: [],
        smallTargets: [{ selector: "a", snippet: `<a class="text-teal-800 hover:underline" href="${href}">${text}</a>`, width: 90, height: 17, inline: false }] },
    });
    const groups = groupProblems([
      small(`${APP}/dashboard/clients`, "/dashboard/clients/507f1f77bcf86cd7994390aa", "Northwind Example"),
      small(`${APP}/dashboard/clients`, "/dashboard/clients/507f1f77bcf86cd7994390bb", "Bare Example"),
      small(`${APP}/portal`, "/portal", "Projects"),
      small(`${APP}/portal/projects/507f1f77bcf86cd7994390aa`, "/portal", "Projects"),
    ]);
    expect(groups.map((group) => [group.count, group.states.length, group.text]).sort((a, b) => String(a[2]).localeCompare(String(b[2])))).toEqual([
      [2, 1, "Northwind Example"],
      [2, 1, "Projects"],
    ]);
  });
  it("sorts WCAG problems before best-practice ones and the most serious first", () => {
    const entry = cleanEntry({
      axe: { version: "4.14.1", violations: [contrast("Role")], bestPractice: [{ id: "region", impact: "critical", help: "Landmarks", tags: [], nodes: [{ selector: "div", snippet: "<div>Loose</div>" }] }], incomplete: [] },
      basics: { title: "AgencyOS", lang: "en", mains: 1, h1: 0, headings: [], skips: [] },
      keyboard: { stops: [{ selector: "#trap", snippet: "<input>", covered: null, indicator: outline }], complete: false, stuck: true, unreachable: [], unnamed: [] },
    });
    expect(groupProblems([entry]).map((group) => group.rule)).toEqual(["keyboard", "color-contrast", "headings", "region"]);
  });
});

describe("ui-check areas", () => {
  const url = `${APP}/dashboard/policy-gates`;
  it("gives colour contrast and shared files to the theme", () => {
    expect(areaFor({ rule: "color-contrast", source: { file: "src/app/dashboard/clients/page.tsx", line: 1 }, url })).toBe("theme");
    for (const file of ["src/components/theme-toggle.tsx", "src/components/ui/button.tsx", "src/app/globals.css", "src/app/layout.tsx"]) {
      expect(areaFor({ rule: "label", source: { file, line: 1 }, url })).toBe("theme");
    }
  });
  it("follows the source file, or the page when no source was found", () => {
    const area = (file: string) => areaFor({ rule: "label", source: { file, line: 1 }, url: `${APP}/` });
    expect(area("src/app/dashboard/page.tsx")).toBe("dashboard-core");
    expect(area("src/app/dashboard/clients/[clientId]/create-project-form.tsx")).toBe("dashboard-core");
    expect(area("src/app/dashboard/projects/[projectId]/task-board.tsx")).toBe("dashboard-core");
    expect(area("src/app/dashboard/policy-gates/page.tsx")).toBe("dashboard-ops");
    expect(area("src/app/dashboard/operator-pilot/pilot-forms.tsx")).toBe("dashboard-ops");
    expect(area("src/app/(portal)/portal/page.tsx")).toBe("public-portal");
    expect(area("src/app/signin/page.tsx")).toBe("public-portal");
    expect(areaFor({ rule: "label", source: null, url })).toBe("dashboard-ops");
    expect(areaFor({ rule: "label", source: null, url: `${APP}/dashboard/clients/507f1f77bcf86cd7994390aa` })).toBe("dashboard-core");
    expect(areaFor({ rule: "region", source: null, url: `${APP}/this-page-does-not-exist` })).toBe("public-portal");
  });
});

describe("ui-check source lookup and summary", () => {
  const root = mkdtempSync(path.join(tmpdir(), "ui-check-source-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, lines: string[]) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), lines.join("\n"));
  };
  write("src/components/theme-toggle.tsx", ["export const Toggle = () => (", '  <button className="fixed bottom-4 right-4">', "    Light mode", "  </button>", ");"]);
  write("src/app/dashboard/clients/page.tsx", ["<main>", '  <p className="text-xs text-slate-500">', "    Created", "  </p>", "</main>"]);
  write("src/app/dashboard/clients/[clientId]/page.tsx", ["<main>", '  <p className="text-xs text-slate-500">Name</p>', '  <p className="text-xs text-slate-500">', "    Pipeline", "  </p>", "</main>"]);
  write("src/app/dashboard/clients/[clientId]/form.tsx", ['const field = "rounded border px-3";', "<input className={field} placeholder=\"Acme Co\" />"]);
  write("src/app/(portal)/layout.tsx", ['<Link href="/portal" className="text-teal-800 hover:underline">', "  Projects", "</Link>"]);
  write("src/app/(portal)/portal/projects/[projectId]/page.tsx", ['<a className="text-teal-800 hover:underline">', "  {review.assetUrl}", "</a>"]);
  write("src/app/api/clients/route.ts", ['const text = "Pipeline";']);
  write("src/app/dashboard/clients/page.test.ts", ['const text = "text-xs text-slate-500";']);

  it("finds the line by class names, preferring the page the problem was seen on and the line next to its text", async () => {
    const locate = await createSourceIndex(root);
    const classes = "text-xs text-slate-500";
    expect(locate({ classes, hints: ["Created 12/14/2026"], url: `${APP}/dashboard/clients` })).toEqual({ file: "src/app/dashboard/clients/page.tsx", line: 2 });
    expect(locate({ classes, hints: ["Pipeline"], url: `${APP}/dashboard/clients/507f1f77bcf86cd7994390aa` })).toEqual({ file: "src/app/dashboard/clients/[clientId]/page.tsx", line: 3 });
    expect(locate({ classes: "fixed bottom-4 right-4", hints: ["Light mode"], url: `${APP}/dashboard/clients` })).toEqual({ file: "src/components/theme-toggle.tsx", line: 2 });
    expect(locate({ classes: "text-teal-800 hover:underline", hints: ["Projects"], url: `${APP}/portal/projects/507f1f77bcf86cd7994390aa` }))
      .toEqual({ file: "src/app/(portal)/layout.tsx", line: 1 });
  });
  it("falls back to the text, then to the best overlap of class names, and admits when it finds nothing", async () => {
    const locate = await createSourceIndex(root);
    expect(locate({ classes: "", hints: ["Acme Co"], url: `${APP}/dashboard/clients` })).toEqual({ file: "src/app/dashboard/clients/[clientId]/form.tsx", line: 2 });
    expect(locate({ classes: "rounded border px-3 extra-class", hints: [], url: `${APP}/dashboard/clients` })).toEqual({ file: "src/app/dashboard/clients/[clientId]/form.tsx", line: 1 });
    expect(locate({ classes: "next-error-h1", hints: ["404"], url: `${APP}/nowhere` })).toBeNull();
  });
  it("writes a summary with the groups, their source and what was not covered", async () => {
    const entries = [
      cleanEntry({
        state: "clients-list", url: `${APP}/dashboard/clients`, theme: "light",
        axe: { version: "4.14.1", violations: [contrast("Created 12/14/2026")], bestPractice: [], incomplete: [{ id: "color-contrast", help: "Contrast", nodes: [{}, {}] }] },
        layout: { width: 390, documentWidth: 390, overflow: false, cutOff: [], underFixed: [{ selector: "li > a", snippet: "<a>Open</a>", under: button, overlap: "40x20" }], smallTargets: [] },
      }),
      cleanEntry({ state: "not-found", url: `${APP}/nowhere`, axe: { version: "4.14.1", violations: [], bestPractice: [{ id: "landmark-one-main", impact: "moderate", help: "One main", tags: [], nodes: [{ selector: "html", snippet: '<html lang="en" class="dark">' }] }], incomplete: [] } }),
    ];
    const groups = attachSources(groupProblems(entries), await createSourceIndex(root));
    expect(groups.map((group) => [group.rule, group.area, group.source?.file ?? null])).toEqual([
      ["color-contrast", "theme", "src/app/dashboard/clients/page.tsx"],
      ["overflow", "theme", "src/components/theme-toggle.tsx"],
      ["landmark-one-main", "public-portal", null],
    ]);
    const summary = renderSummary({
      meta: { startedAt: "2026-12-14T06:00:00.000Z", commit: "abc1234", dirty: true, browser: "Chromium 1", axe: "4.14.1", themes: ["dark", "light"], viewports: ["desktop"] },
      entries, groups, failed: [{ state: "portal", error: "Timeout" }], notCovered: ["A paid Deposit request."],
    });
    expect(summary).toContain("2 page states, themes dark and light, viewports desktop: 2 page checks.");
    expect(summary).toContain("2 unique problems (0 critical, 1 serious, 1 moderate, 0 minor) and 1 best-practice findings.");
    expect(summary).toContain("### 1. [serious] color-contrast: Elements must meet minimum color contrast ratio thresholds");
    expect(summary).toContain("- Source: src/app/dashboard/clients/page.tsx:2");
    expect(summary).toContain("### 2. [moderate] overflow / under-fixed");
    expect(summary).toContain("## Best-practice findings (axe)");
    expect(summary).toContain("- `color-contrast`: Contrast. 2 elements on clients-list.");
    expect(summary).toContain("- portal: Timeout");
    expect(summary).toContain("- A paid Deposit request.");
    expect(summary.indexOf("color-contrast: Elements")).toBeLessThan(summary.indexOf("landmark-one-main"));
  });
});
