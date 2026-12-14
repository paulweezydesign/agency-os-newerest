import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { browserLaunchOptions } from "../workflow-demo/lifecycle.mjs";
import { watchPage } from "./checks/console.mjs";
import { checkPage } from "./page-check.mjs";
import { problemsOf } from "./report.mjs";

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "self-test.html");

// Every defect built into self-test.html, and the problem it must be reported as.
const MUST_FIND = [
  { defect: "low-contrast text", viewport: "desktop", rule: "color-contrast", selector: "#low-contrast" },
  { defect: "input without a label", viewport: "desktop", rule: "label", selector: "#unlabelled" },
  { defect: "button without a name (axe)", viewport: "desktop", rule: "button-name", selector: "#unnamed" },
  { defect: "button without a name (Tab walk)", viewport: "desktop", rule: "keyboard", kind: "no-name", selector: "#unnamed" },
  { defect: "control Tab cannot reach", viewport: "desktop", rule: "keyboard", kind: "unreachable", selector: "#unreachable" },
  { defect: "React click handler Tab cannot reach", viewport: "desktop", rule: "keyboard", kind: "unreachable", selector: "#react-unreachable" },
  { defect: "focus style removed", viewport: "desktop", rule: "focus-indicator", kind: "missing", selector: "#no-focus-style" },
  { defect: "focus style too faint", viewport: "desktop", rule: "focus-indicator", kind: "low-contrast", selector: "#faint-focus" },
  { defect: "600 px block on the phone viewport", viewport: "phone", rule: "overflow", kind: "horizontal-scroll", selector: "#wide" },
  { defect: "600 px block at 320 px", viewport: "phone", rule: "overflow", kind: "horizontal-scroll-320px", selector: "#wide" },
  { defect: "12 px tap target", viewport: "phone", rule: "tap-target", kind: "small", selector: "#tiny" },
  { defect: "short link on a line of its own", viewport: "phone", rule: "tap-target", kind: "small", selector: "#alone" },
  { defect: "short link in a sentence, as the lesser kind", viewport: "phone", rule: "tap-target", kind: "inline-link", selector: "#in-sentence" },
  { defect: "skipped heading level", viewport: "desktop", rule: "headings", kind: "skipped-level", selector: "#skipped-heading" },
  { defect: "link under a fixed element", viewport: "desktop", rule: "overflow", kind: "under-fixed", selector: "#badge", detail: "#covered" },
  { defect: "focused link under a fixed element", viewport: "desktop", rule: "keyboard", kind: "focus-covered", selector: "#badge", detail: "#covered" },
  { defect: "console error", viewport: "desktop", rule: "console", kind: "console-error" },
];

// Sound parts of the page. A report on one of these is a false alarm.
const MUST_NOT_FIND = [
  { defect: "sound control flagged for focus", viewport: "desktop", rule: "focus-indicator", selector: "#good" },
  { defect: "sound control flagged as unreachable", viewport: "desktop", rule: "keyboard", selector: "#good" },
  { defect: "sound control flagged as a small target", viewport: "phone", rule: "tap-target", selector: "#good" },
  { defect: "link in a sentence flagged as a full-size target", viewport: "phone", rule: "tap-target", kind: "small", selector: "#in-sentence" },
  { defect: "labelled field flagged", viewport: "desktop", rule: "label", selector: "#labelled" },
  { defect: "sideways scroll on the desktop viewport", viewport: "desktop", rule: "overflow", kind: "horizontal-scroll" },
  { defect: "page basics flagged", viewport: "desktop", rule: "headings", kind: "h1" },
  { defect: "page basics flagged", viewport: "desktop", rule: "headings", kind: "main" },
  { defect: "page basics flagged", viewport: "desktop", rule: "headings", kind: "title" },
  { defect: "page basics flagged", viewport: "desktop", rule: "headings", kind: "lang" },
];

const matches = (expected, problems) => problems.some(problem => problem.rule === expected.rule
  && (!expected.kind || problem.kind === expected.kind) && (!expected.selector || problem.selector === expected.selector)
  && (!expected.detail || problem.detail?.includes(expected.detail)));

/** Proves the checks catch real problems: true when every built-in defect is reported and nothing sound is. */
export async function selfTest(options) {
  const browser = await chromium.launch(browserLaunchOptions(options));
  try {
    const page = await browser.newPage();
    const events = await watchPage(page);
    await page.goto(pathToFileURL(PAGE).href);
    const found = {};
    for (const viewport of ["desktop", "phone"]) {
      const entry = await checkPage(page, { theme: "light", viewport });
      found[viewport] = problemsOf({ ...entry, console: events.take() });
    }
    let passed = true;
    for (const [list, wanted] of [[MUST_FIND, true], [MUST_NOT_FIND, false]]) {
      for (const expected of list) {
        const ok = matches(expected, found[expected.viewport]) === wanted;
        passed &&= ok;
        const what = [expected.rule, expected.kind, expected.selector].filter(Boolean).join(" ");
        console.log(`${ok ? "PASS" : "FAIL"}: ${wanted ? "reports" : "does not report"} ${expected.defect} (${what}, ${expected.viewport})`);
      }
    }
    console.log(passed ? "Self-test passed: every built-in defect was reported." : "Self-test FAILED: the checks cannot be trusted until this is fixed.");
    return passed;
  } finally {
    await browser.close();
  }
}
