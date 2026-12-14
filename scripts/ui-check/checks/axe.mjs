import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
let source;

/** Puts axe-core into the page. Evaluated, not added as a script tag, so a content security policy cannot block it. */
export async function installAxe(page) {
  source ??= await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  if (!await page.evaluate(() => Boolean(window.axe))) await page.evaluate(source);
}

const node = ({ target, html, any, all, none }) => {
  const data = [...any, ...all, ...none].map(check => check.data).find(found => found?.contrastRatio !== undefined);
  return {
    selector: target.flat().join(" "),
    snippet: html.slice(0, 300),
    ...(data ? { contrast: { foreground: data.fgColor, background: data.bgColor, ratio: data.contrastRatio, required: Number.parseFloat(data.expectedContrastRatio), fontSize: data.fontSize, fontWeight: data.fontWeight } } : {}),
  };
};

const rule = ({ id, impact, help, helpUrl, tags, nodes }) => ({ id, impact, help, helpUrl, tags: tags.filter(tag => /^wcag\d/.test(tag)), nodes: nodes.map(node) });

/**
 * Runs the WCAG 2.0, 2.1 and 2.2 level A and AA rules and the best-practice rules.
 * `incomplete` lists what axe could not decide and a person has to look at.
 */
export async function checkAxe(page) {
  await installAxe(page);
  const results = await page.evaluate(tags => window.axe.run(
    { exclude: [["nextjs-portal"]] },
    { runOnly: { type: "tag", values: tags }, resultTypes: ["violations", "incomplete"] },
  ), [...WCAG, "best-practice"]);
  const isWcag = found => found.tags.some(tag => WCAG.includes(tag));
  return {
    version: results.testEngine.version,
    violations: results.violations.filter(isWcag).map(rule),
    bestPractice: results.violations.filter(found => !isWcag(found)).map(rule),
    incomplete: results.incomplete.map(rule),
  };
}
