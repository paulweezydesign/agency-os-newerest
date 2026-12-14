import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { connectTarget, isLoopback } from "../../../scripts/ui-check/smoke/loopback.cjs";

const GUARD = path.join(process.cwd(), "scripts/ui-check/smoke/net-guard.cjs");

describe("connection targets", () => {
  it("reads the target from each form Node passes to Socket#connect", () => {
    expect(connectTarget([[{ host: "127.0.0.1", port: 27017 }, () => undefined]])).toEqual({ host: "127.0.0.1", port: 27017 });
    expect(connectTarget([{ host: "example.invalid", port: 443 }])).toEqual({ host: "example.invalid", port: 443 });
    expect(connectTarget([{ port: 3000 }])).toEqual({ host: "localhost", port: 3000 });
    expect(connectTarget([8080, "example.invalid"])).toEqual({ host: "example.invalid", port: 8080 });
    expect(connectTarget(["8080"])).toEqual({ host: "localhost", port: 8080 });
    expect(connectTarget(["/tmp/mongodb-27017.sock"])).toEqual({ path: "/tmp/mongodb-27017.sock" });
    expect(connectTarget([{ path: "/tmp/app.sock" }])).toEqual({ path: "/tmp/app.sock" });
  });
  it("counts only this machine as loopback", () => {
    for (const host of ["localhost", "LOCALHOST", "127.0.0.1", "127.1.2.3", "::1", "[::1]", "::ffff:127.0.0.1"]) {
      expect(isLoopback({ host })).toBe(true);
    }
    expect(isLoopback({ path: "/tmp/app.sock" })).toBe(true);
    for (const host of ["example.invalid", "10.0.0.1", "0.0.0.0", "127.example.invalid", "::ffff:10.0.0.1", "localhost.example.invalid"]) {
      expect(isLoopback({ host })).toBe(false);
    }
  });
});

describe("network guard", () => {
  let folder: string | undefined;
  afterEach(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
    folder = undefined;
  });

  it("refuses a connection to another host before it opens, logs it, and lets loopback through", () => {
    folder = mkdtempSync(path.join(tmpdir(), "smoke-guard-"));
    const log = path.join(folder, "net.jsonl");
    // example.invalid is reserved and never resolves, so nothing leaves the machine even without the guard.
    const script = `
      const net = require("node:net");
      const server = net.createServer(socket => socket.end()).listen(0, "127.0.0.1", () => {
        const local = net.connect(server.address().port, "127.0.0.1", () => {
          local.end();
          const remote = net.connect(443, "example.invalid");
          remote.on("error", error => { console.log(error.code); server.close(); });
        });
      });`;
    const printed = execFileSync(process.execPath, ["--require", GUARD, "-e", script], {
      env: { PATH: process.env.PATH, NODE_ENV: "test", SMOKE_NET_LOG: log }, encoding: "utf8", timeout: 10000,
    });
    expect(printed.trim()).toBe("ECONNREFUSED");
    const entries = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(entries.map(entry => entry.event)).toEqual(["loaded", "blocked"]);
    expect(entries[1]).toMatchObject({ host: "example.invalid", port: 443 });
  });

  it("does nothing without SMOKE_NET_LOG", () => {
    const printed = execFileSync(process.execPath, ["--require", GUARD, "-e", "console.log(require('node:net').Socket.prototype.connect.name === 'guardedConnect')"], {
      env: { PATH: process.env.PATH, NODE_ENV: "test" }, encoding: "utf8", timeout: 10000,
    });
    expect(printed.trim()).toBe("false");
  });
});
