// Loaded into every process of the local app with NODE_OPTIONS=--require. Each
// connection to a host other than loopback is refused before it is opened, and
// written to the file SMOKE_NET_LOG names, one JSON object per line.
const { appendFileSync } = require("node:fs");
const net = require("node:net");
const { connectTarget, isLoopback } = require("./loopback.cjs");

const log = process.env.SMOKE_NET_LOG;
const write = entry => appendFileSync(log, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...entry })}\n`);

if (log) {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    const target = connectTarget(args);
    if (isLoopback(target)) return connect.apply(this, args);
    const stack = String(new Error().stack).split("\n").slice(2, 10).map(line => line.trim());
    write({ event: "blocked", host: target.host, port: target.port ?? null, stack });
    const error = Object.assign(new Error(`connect ECONNREFUSED ${target.host}: refused by the smoke check`), { code: "ECONNREFUSED" });
    process.nextTick(() => this.destroy(error));
    return this;
  };
  write({ event: "loaded", argv: process.argv.slice(1, 2) });
}
