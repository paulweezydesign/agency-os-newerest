// CommonJS, because net-guard.cjs loads it with `node --require` before any ES module runs.

const LOOPBACK_NAMES = new Set(["localhost", "::1", "[::1]"]);

/** Where one call of net.Socket.prototype.connect goes, from the arguments as Node passes them. */
function connectTarget(args) {
  // net.connect() and tls.connect() hand the socket their already-normalised [options, callback].
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === "object") {
    return first.path ? { path: String(first.path) } : { host: first.host ?? "localhost", port: first.port };
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return { host: typeof args[1] === "string" ? args[1] : "localhost", port: Number(first) };
  }
  return typeof first === "string" ? { path: first } : { host: "localhost" };
}

/** A local socket file or pipe, or a host name or address that stays on this machine. */
function isLoopback(target) {
  if (target.path) return true;
  const host = String(target.host).toLowerCase();
  return LOOPBACK_NAMES.has(host) || /^127(\.\d{1,3}){3}$/.test(host) || /^::ffff:127(\.\d{1,3}){3}$/.test(host);
}

module.exports = { connectTarget, isLoopback };
