/** The smoke test's command line: --out is required; the browser flags are the UI check's. */
export function parseSmokeArgs(args) {
  const options = { out: undefined, chromium: undefined, noSandbox: false, headed: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--out" || arg.startsWith("--out=")) {
      const value = arg === "--out" ? args[++index] : arg.slice("--out=".length);
      if (!value || value.startsWith("--")) throw new Error("--out needs a value");
      options.out = value;
    } else if (arg.startsWith("--chromium=") && arg.length > "--chromium=".length) options.chromium = arg.slice("--chromium=".length);
    else if (arg === "--no-sandbox") options.noSandbox = true;
    else throw new Error(`Unknown smoke option: ${arg}`);
  }
  if (!options.out) throw new Error("--out <folder> is required");
  return options;
}

/** The two lead score thresholds of the client pipeline, read from its source. */
export function parseLeadThresholds(source) {
  const read = name => Number(source.match(new RegExp(`export const ${name}\\s*=\\s*(\\d+);`))?.[1]);
  const high = read("HIGH_LEAD_SCORE");
  const mid = read("MID_LEAD_SCORE");
  if (!Number.isInteger(high) || !Number.isInteger(mid) || !(mid < high)) {
    throw new Error("Could not read HIGH_LEAD_SCORE and MID_LEAD_SCORE from the client pipeline service");
  }
  return { high, mid };
}

/** The stage a pipeline run leaves the Client in, and whether it queues a client email. */
export function expectedPipeline(score, { high, mid }) {
  if (score >= high) return { stage: "onboard", queuesEmail: true };
  if (score >= mid) return { stage: "nurture", queuesEmail: true };
  return { stage: "disqualified", queuesEmail: false };
}

/**
 * Scores on both sides of each threshold and at both ends of the 0 to 100 range,
 * then the two just outside it, which the app must refuse.
 */
export function pipelineCases(thresholds) {
  const valid = [...new Set([0, thresholds.mid - 1, thresholds.mid, thresholds.high - 1, thresholds.high, 100])]
    .map(score => ({ score, refused: false, ...expectedPipeline(score, thresholds) }));
  return [...valid, { score: -1, refused: true }, { score: 101, refused: true }];
}

/**
 * The lines net-guard.cjs wrote: the processes it was loaded into and the connections it refused.
 * @param {string} text
 * @returns {{ loaded: { pid: number, at: string, argv: string[] }[], blocked: { pid: number, at: string, host: string, port: number | null, stack: string[] }[] }}
 */
export function readNetLog(text) {
  const entries = text.split("\n").filter(Boolean).map(line => JSON.parse(line));
  return {
    loaded: entries.filter(entry => entry.event === "loaded"),
    blocked: entries.filter(entry => entry.event === "blocked"),
  };
}

// Requests next dev itself makes, whatever the app does. The guard refuses them like any other.
export const DEV_SERVER_REQUESTS = {
  "registry.npmjs.org": "next dev's version check when it starts (node_modules/next/dist/server/dev/hot-reloader-webpack.js)",
};

/**
 * Splits refused connections into those next dev makes on its own and the rest, which the app made.
 * @template {{ host: string }} Entry
 * @param {Entry[]} blocked
 * @returns {{ app: Entry[], devServer: Entry[] }}
 */
export function classifyBlocked(blocked) {
  const devServer = blocked.filter(entry => Object.hasOwn(DEV_SERVER_REQUESTS, entry.host));
  return { app: blocked.filter(entry => !devServer.includes(entry)), devServer };
}

const clip = value => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text === undefined ? "nothing" : text.length > 300 ? `${text.slice(0, 297)}...` : text;
};

/** One line of output: PASS or FAIL, the check, what was expected and what was seen. */
export function formatLine({ id, name, pass, expected, seen }) {
  return `${pass ? "PASS" : "FAIL"} ${id} ${name}: expected ${clip(expected)}; saw ${clip(seen)}`;
}

/** Results in the order they were recorded, with a count of failures. */
export function createResults(print = console.log) {
  const checks = [];
  return {
    checks,
    record(result) {
      const entry = { ...result, pass: Boolean(result.pass) };
      checks.push(entry);
      print(formatLine(entry));
      return entry;
    },
    get failed() { return checks.filter(check => !check.pass).length; },
  };
}
