import { createHash } from "node:crypto";

const IMPACTS = ["critical", "serious", "moderate", "minor"];
const FOCUS_CONTRAST = 3;

const classesIn = snippet => snippet.match(/class="([^"]*)"/)?.[1] ?? "";
const textIn = snippet => snippet.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const tagIn = snippet => snippet.match(/^<([a-z0-9-]+)/i)?.[1] ?? "";

const byLayer = (items, layerOf) => {
  const layers = new Map();
  for (const item of items) {
    const layer = layerOf(item);
    layers.set(layer.selector, [layer, [...(layers.get(layer.selector)?.[1] ?? []), item]]);
  }
  return layers.values();
};

/** Every problem one page check found, as flat records. */
export function problemsOf(entry) {
  const problems = [];
  const add = (rule, kind, impact, help, element = {}, more = {}) => problems.push({
    rule, kind, impact, help, level: "wcag",
    selector: element.selector ?? "", snippet: element.snippet ?? "",
    classes: element.classes ?? classesIn(element.snippet ?? ""), text: element.text ?? textIn(element.snippet ?? ""),
    ...more,
  });

  for (const [level, found] of [["wcag", entry.axe.violations], ["best-practice", entry.axe.bestPractice]]) {
    for (const violation of found) {
      for (const node of violation.nodes) {
        const contrast = node.contrast;
        add(violation.id, "axe", violation.impact ?? "moderate", violation.help, node, {
          level, helpUrl: violation.helpUrl,
          ...(contrast ? { detail: `${contrast.foreground} on ${contrast.background}: ${contrast.ratio}:1, needs ${contrast.required}:1`, colours: `${contrast.foreground}/${contrast.background}` } : {}),
        });
      }
    }
  }

  const { keyboard, layout, basics } = entry;
  for (const element of keyboard.unreachable) add("keyboard", "unreachable", "serious", "Tab never reaches this control", element);
  for (const element of keyboard.unnamed) add("keyboard", "no-name", "serious", "Tab stops here, but the control has no accessible name", element);
  if (keyboard.stuck) add("keyboard", "stuck", "critical", "Focus does not come back to the first Tab stop", keyboard.stops.at(-1));
  if (!keyboard.complete && !keyboard.stuck) add("keyboard", "walk-limit", "minor", "The Tab walk stopped at its limit before the end of the page", { selector: "html" });
  // One finding per fixed element, however many controls it covers.
  for (const [layer, stops] of byLayer(keyboard.stops.filter(stop => stop.covered), stop => stop.covered.by)) {
    const worst = stops.reduce((most, stop) => (stop.covered.share > most.covered.share ? stop : most));
    add("keyboard", "focus-covered", worst.covered.share >= 0.99 ? "serious" : "minor", "A control lies under this fixed element when the keyboard focuses it", layer,
      { detail: `${stops.length} controls, at most ${Math.round(worst.covered.share * 100)}% of ${worst.selector}` });
  }
  for (const stop of keyboard.stops) {
    const { kind, contrast } = stop.indicator;
    if (kind === "none") add("focus-indicator", "missing", "serious", "Nothing visible changes when the keyboard focuses this control", stop);
    else if (contrast !== null && contrast < FOCUS_CONTRAST) {
      add("focus-indicator", "low-contrast", "moderate", "The focus indicator is hard to see against the colour around it", stop,
        { detail: `${kind} at ${contrast}:1, needs ${FOCUS_CONTRAST}:1` });
    }
  }

  const overflowing = (found, at) => {
    const suffix = at ? `-${at}` : "";
    const more = { detail: `document ${found.documentWidth}px wide in a ${found.width}px viewport`, ...(at ? { at } : {}) };
    if (found.overflow && !found.cutOff.length) add("overflow", `horizontal-scroll${suffix}`, "serious", "The page scrolls sideways", { selector: "html" }, more);
    for (const element of found.cutOff) {
      if (found.overflow) add("overflow", `horizontal-scroll${suffix}`, "serious", "This element makes the page scroll sideways", element, more);
      else add("overflow", `cut-off${suffix}`, "moderate", "This element is cut off by the edge of the viewport", element, { ...more, detail: `spans ${element.left}px to ${element.right}px of ${found.width}px` });
    }
  };
  overflowing(layout);
  if (layout.narrow) overflowing(layout.narrow, `${layout.narrow.width}px`);
  for (const [layer, elements] of byLayer(layout.underFixed, element => element.under)) {
    add("overflow", "under-fixed", "moderate", "At the end of the page, text or controls lie under this fixed element", layer,
      { detail: `${elements.length} elements, such as ${elements[0].selector} (${elements[0].overlap}px)` });
  }
  for (const element of layout.smallTargets) {
    add("tap-target", element.inline ? "inline-link" : "small", element.inline ? "minor" : "moderate",
      element.inline ? "This link in a sentence is smaller than 24 by 24 CSS px (allowed by WCAG, still hard to tap)" : "This tap target is smaller than 24 by 24 CSS px",
      element, { detail: `${element.width}x${element.height}px` });
  }

  if (!basics.title) add("headings", "title", "serious", "The page has no title", { selector: "title" });
  if (!basics.lang) add("headings", "lang", "serious", "The html element has no lang", { selector: "html" });
  if (basics.mains !== 1) add("headings", "main", "moderate", "The page should have exactly one main landmark", { selector: "main" }, { detail: `${basics.mains} found` });
  if (basics.h1 !== 1) add("headings", "h1", "moderate", "The page should have exactly one h1", { selector: "h1" }, { detail: `${basics.h1} found` });
  for (const heading of basics.skips) {
    add("headings", "skipped-level", "moderate", "This heading skips a level", { selector: heading.selector, text: heading.text, snippet: `<h${heading.level}>${heading.text}</h${heading.level}>` },
      { detail: `h${heading.level} after ${heading.after ? `h${heading.after}` : "no heading"}` });
  }

  for (const event of entry.console.filter(event => !event.expected)) {
    add("console", event.kind, event.kind === "page-error" ? "serious" : "moderate", event.text, { selector: "" }, { detail: event.url, text: event.text });
  }
  return problems;
}

// Ids, counts and dates differ from page to page; the problem is the same.
export const normalise = text => text
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
  .replace(/\b[0-9a-f]{24}\b/gi, "<id>")
  .replace(/127\.0\.0\.1:\d+/g, "<app>")
  .replace(/\d+/g, "0");

// What to search the source for besides the class names: the text, then telling attributes.
const hintsIn = problem => [
  problem.text,
  ...[...problem.snippet.matchAll(/ (?:placeholder|aria-label|name|id)="([^"]+)"/g)].map(match => match[1]),
].filter(Boolean);

// For these, the class names are the cause: the same classes with another text are the same problem.
const BY_CLASS = ["color-contrast", "target-size", "focus-indicator", "overflow", "focus-covered"];

// Where a link goes, or for anything else the page it is on, with ids left out.
const target = (snippet, url) => normalise(snippet.match(/ href="([^"]*)"/)?.[1] ?? new URL(url).pathname);

const signature = (problem, url) => {
  if (problem.rule === "console") return normalise(`${problem.text} ${problem.detail ?? ""}`);
  // The html element carries the theme class, which is not part of the problem.
  if (problem.selector === "html") return "html";
  const element = `${tagIn(problem.snippet)} ${problem.classes}`;
  // Pages share plain link classes, so the same classes can be different links.
  if (problem.rule === "tap-target") return `${element} ${target(problem.snippet, url)}`;
  if (problem.classes && (BY_CLASS.includes(problem.rule) || BY_CLASS.includes(problem.kind))) return element;
  if (problem.rule === "color-contrast") return `${element} ${problem.colours}`;
  return normalise(`${element} ${problem.text.slice(0, 60)}`);
};

/**
 * The unique problems of a run: the same rule on the same kind of element is one
 * group, whatever page states, themes and viewports it shows up on.
 */
export function groupProblems(entries) {
  const groups = new Map();
  for (const entry of entries) {
    for (const problem of problemsOf(entry)) {
      const key = [problem.rule, problem.kind, signature(problem, entry.url)].join("|");
      const viewport = problem.at ?? entry.viewport;
      let group = groups.get(key);
      if (!group) {
        group = {
          id: `${problem.rule}-${createHash("sha1").update(key).digest("hex").slice(0, 6)}`,
          rule: problem.rule, kind: problem.kind, level: problem.level, impact: problem.impact, help: problem.help, helpUrl: problem.helpUrl,
          count: 0, states: [], themes: [], viewports: [], details: [],
          selector: problem.selector, snippet: problem.snippet, classes: problem.classes, text: problem.text, hints: hintsIn(problem),
          example: { state: entry.state, theme: entry.theme, viewport, url: entry.url },
        };
        groups.set(key, group);
      }
      group.count++;
      if (IMPACTS.indexOf(problem.impact) < IMPACTS.indexOf(group.impact)) group.impact = problem.impact;
      for (const [list, value] of [[group.states, entry.state], [group.themes, entry.theme], [group.viewports, viewport]]) {
        if (!list.includes(value)) list.push(value);
      }
      const detail = problem.detail && `${problem.detail} (${entry.theme})`;
      if (detail && group.details.length < 6 && !group.details.includes(detail)) group.details.push(detail);
    }
  }
  return [...groups.values()].sort((a, b) =>
    (a.level === "wcag" ? 0 : 1) - (b.level === "wcag" ? 0 : 1)
    || IMPACTS.indexOf(a.impact) - IMPACTS.indexOf(b.impact)
    || b.states.length - a.states.length
    || a.id.localeCompare(b.id));
}

const OPS = /dashboard\/(policy-gates|connections|agents|operator-pilot)/;

/** Who fixes a group, from the rule and the source file or page it points at. */
export function areaFor({ rule, source, url }) {
  if (rule === "color-contrast") return "theme";
  const file = source?.file ?? "";
  if (/^src\/(components|lib\/theme)\/|^src\/app\/(globals\.css|layout\.tsx)$/.test(file)) return "theme";
  const where = file || new URL(url).pathname;
  if (OPS.test(where)) return "dashboard-ops";
  return where.includes("dashboard") ? "dashboard-core" : "public-portal";
}

/**
 * Adds to every group the source line it most likely comes from and who fixes it.
 * @param {ReturnType<typeof groupProblems>} groups
 * @param {(problem: { classes?: string, hints?: string[], url?: string }) => { file: string, line: number } | null} locate
 */
export function attachSources(groups, locate) {
  return groups.map(group => {
    // A finding on the html element is about the whole page, not about a line.
    const source = group.selector === "html" ? null : locate({ classes: group.classes, hints: group.hints, url: group.example.url });
    return { ...group, source, area: areaFor({ rule: group.rule, source, url: group.example.url }) };
  });
}

const code = text => `\`${text.replace(/`/g, "'")}\``;

const section = (title, groups) => groups.length ? [
  `## ${title}`, "",
  ...groups.flatMap((group, index) => [
    `### ${index + 1}. [${group.impact}] ${group.rule}${group.kind === "axe" ? "" : ` / ${group.kind}`}: ${group.help}`, "",
    `- Id: ${code(group.id)}. Area: ${group.area}. Found ${group.count} times.`,
    `- Page states: ${group.states.join(", ")}`,
    `- Themes: ${group.themes.join(", ")}. Viewports: ${group.viewports.join(", ")}.`,
    ...(group.selector ? [`- Selector: ${code(group.selector)} (on ${group.example.state}, ${group.example.theme}, ${group.example.viewport})`] : []),
    ...(group.snippet ? [`- Snippet: ${code(group.snippet)}`] : []),
    ...(group.details.length ? [`- Detail: ${group.details.join("; ")}`] : []),
    `- Source: ${group.source ? `${group.source.file}:${group.source.line}` : "not found"}`,
    ...(group.helpUrl ? [`- Rule: ${group.helpUrl}`] : []),
    "",
  ]),
] : [];

/** summary.md: the unique problems, most serious first. */
export function renderSummary({ meta, entries, groups, failed, notCovered }) {
  const wcag = groups.filter(group => group.level === "wcag");
  const states = [...new Set(entries.map(entry => entry.state))];
  const counts = IMPACTS.map(impact => `${wcag.filter(group => group.impact === impact).length} ${impact}`).join(", ");
  const undecided = new Map();
  for (const entry of entries) {
    for (const rule of entry.axe.incomplete) {
      const found = undecided.get(rule.id) ?? { help: rule.help, nodes: 0, states: new Set() };
      found.nodes += rule.nodes.length;
      found.states.add(entry.state);
      undecided.set(rule.id, found);
    }
  }
  return [
    "# UI check summary", "",
    `Run ${meta.startedAt} on commit ${meta.commit}${meta.dirty ? " with uncommitted changes" : ""}. ${meta.browser}, axe-core ${meta.axe}.`,
    `${states.length} page states, themes ${meta.themes.join(" and ")}, viewports ${meta.viewports.join(" and ")}: ${entries.length} page checks.`,
    `${wcag.length} unique problems (${counts}) and ${groups.length - wcag.length} best-practice findings.`, "",
    ...section("Problems", wcag),
    ...section("Best-practice findings (axe)", groups.filter(group => group.level !== "wcag")),
    ...(undecided.size ? ["## For a person to look at (axe could not decide)", "",
      ...[...undecided].map(([id, found]) => `- ${code(id)}: ${found.help}. ${found.nodes} elements on ${[...found.states].join(", ")}.`), ""] : []),
    ...(failed.length ? ["## Page states that could not be checked", "", ...failed.map(failure => `- ${failure.state}: ${failure.error}`), ""] : []),
    "## Not covered by this run", "", ...notCovered.map(line => `- ${line}`), "",
  ].join("\n");
}
