import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HIGH_LEAD_SCORE, MID_LEAD_SCORE } from "@/lib/client-pipeline/client-pipeline-service";
import {
  classifyBlocked, createResults, expectedPipeline, formatLine, parseLeadThresholds, parseSmokeArgs, pipelineCases, readNetLog,
} from "../../../scripts/ui-check/smoke/results.mjs";

const PIPELINE_SOURCE = readFileSync(path.join(process.cwd(), "src/lib/client-pipeline/client-pipeline-service.ts"), "utf8");

describe("smoke command line", () => {
  it("reads --out and the browser flags", () => {
    expect(parseSmokeArgs(["--out", "/tmp/smoke", "--chromium=/opt/chromium", "--no-sandbox"]))
      .toEqual({ out: "/tmp/smoke", chromium: "/opt/chromium", noSandbox: true, headed: false });
    expect(parseSmokeArgs(["--out=/tmp/smoke"])).toMatchObject({ out: "/tmp/smoke", noSandbox: false, chromium: undefined });
  });
  it("needs --out with a value and refuses unknown options", () => {
    expect(() => parseSmokeArgs([])).toThrow(/--out/);
    expect(() => parseSmokeArgs(["--out"])).toThrow(/--out needs a value/);
    expect(() => parseSmokeArgs(["--out", "--no-sandbox"])).toThrow(/--out needs a value/);
    expect(() => parseSmokeArgs(["--out", "/tmp/smoke", "--only", "portal"])).toThrow(/Unknown smoke option: --only/);
    expect(() => parseSmokeArgs(["--out", "/tmp/smoke", "--chromium="])).toThrow(/Unknown smoke option/);
  });
});

describe("lead score thresholds", () => {
  it("reads the thresholds the client pipeline service uses", () => {
    expect(parseLeadThresholds(PIPELINE_SOURCE)).toEqual({ high: HIGH_LEAD_SCORE, mid: MID_LEAD_SCORE });
  });
  it("refuses a source without both thresholds in order", () => {
    expect(() => parseLeadThresholds("export const HIGH_LEAD_SCORE = 70;")).toThrow(/Could not read/);
    expect(() => parseLeadThresholds("export const HIGH_LEAD_SCORE = 40;\nexport const MID_LEAD_SCORE = 70;")).toThrow(/Could not read/);
  });
  it("expects onboard from the high threshold, nurture from the middle one, and disqualified below", () => {
    const thresholds = { high: 70, mid: 40 };
    expect(expectedPipeline(100, thresholds)).toEqual({ stage: "onboard", queuesEmail: true });
    expect(expectedPipeline(70, thresholds)).toEqual({ stage: "onboard", queuesEmail: true });
    expect(expectedPipeline(69, thresholds)).toEqual({ stage: "nurture", queuesEmail: true });
    expect(expectedPipeline(40, thresholds)).toEqual({ stage: "nurture", queuesEmail: true });
    expect(expectedPipeline(39, thresholds)).toEqual({ stage: "disqualified", queuesEmail: false });
    expect(expectedPipeline(0, thresholds)).toEqual({ stage: "disqualified", queuesEmail: false });
  });
  it("tries both sides of each threshold, both ends of the range, and the two scores just outside it", () => {
    const cases = pipelineCases({ high: 70, mid: 40 });
    expect(cases.map(item => item.score)).toEqual([0, 39, 40, 69, 70, 100, -1, 101]);
    expect(cases.filter(item => item.refused).map(item => item.score)).toEqual([-1, 101]);
    expect(cases.filter(item => "queuesEmail" in item && item.queuesEmail).map(item => item.score)).toEqual([40, 69, 70, 100]);
  });
  it("lists a score once when thresholds sit next to each other or at the ends", () => {
    expect(pipelineCases({ high: 41, mid: 40 }).map(item => item.score)).toEqual([0, 39, 40, 41, 100, -1, 101]);
    expect(pipelineCases({ high: 100, mid: 1 }).map(item => item.score)).toEqual([0, 1, 99, 100, -1, 101]);
  });
});

describe("network guard log", () => {
  it("separates the processes the guard loaded into from the connections it refused", () => {
    const text = [
      JSON.stringify({ pid: 1, event: "loaded", argv: ["/app/node_modules/next/dist/server/lib/start-server.js"] }),
      JSON.stringify({ pid: 1, event: "blocked", host: "example.invalid", port: 443, stack: [] }),
      "",
    ].join("\n");
    const log = readNetLog(text);
    expect(log.loaded.map(entry => entry.pid)).toEqual([1]);
    expect(log.blocked.map(entry => entry.host)).toEqual(["example.invalid"]);
    expect(readNetLog("")).toEqual({ loaded: [], blocked: [] });
  });
  it("tells next dev's own version check apart from requests the app made", () => {
    const entry = (host: string) => ({ pid: 1, at: "", host, port: 443, stack: [] });
    const { app, devServer } = classifyBlocked([entry("registry.npmjs.org"), entry("example.invalid"), entry("registry.npmjs.org.example.invalid")]);
    expect(devServer.map(item => item.host)).toEqual(["registry.npmjs.org"]);
    expect(app.map(item => item.host)).toEqual(["example.invalid", "registry.npmjs.org.example.invalid"]);
  });
});

describe("result lines", () => {
  it("says PASS or FAIL with what was expected and what was seen", () => {
    expect(formatLine({ id: "1.1", name: "Wrong password", pass: true, expected: "an alert", seen: { path: "/signin" } }))
      .toBe('PASS 1.1 Wrong password: expected an alert; saw {"path":"/signin"}');
    expect(formatLine({ id: "4.39", name: "Score 39", pass: false, expected: { stage: "disqualified" }, seen: undefined }))
      .toBe('FAIL 4.39 Score 39: expected {"stage":"disqualified"}; saw nothing');
  });
  it("shortens long values", () => {
    const line = formatLine({ id: "8.1", name: "Outbound", pass: false, expected: [], seen: "x".repeat(400) });
    expect(line.endsWith(`${"x".repeat(297)}...`)).toBe(true);
  });
  it("prints each result as it is recorded and counts failures", () => {
    const printed: string[] = [];
    const results = createResults(line => printed.push(line));
    results.record({ id: "1", name: "a", expected: 1, seen: 1, pass: true });
    results.record({ id: "2", name: "b", expected: 1, seen: 2, pass: 0 });
    expect(printed).toEqual(["PASS 1 a: expected 1; saw 1", "FAIL 2 b: expected 1; saw 2"]);
    expect(results.failed).toBe(1);
    expect(results.checks.map(check => check.pass)).toEqual([true, false]);
  });
});
