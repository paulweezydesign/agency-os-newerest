// The development server's own traffic: hot reload, its error overlay, source maps.
const DEV_SERVER = ["/_next/webpack-hmr", "/__nextjs", ".hot-update.", "/_next/static/webpack/"];
const devServer = url => DEV_SERVER.some(part => url.includes(part));

/**
 * Collects console errors, uncaught page errors, failed requests and error
 * responses of one page. Requests to any other origin are refused and recorded.
 * take() returns what happened since the last take().
 */
export async function watchPage(page, origin) {
  let events = [];
  const add = event => events.push(event);
  const inFlight = new Set();
  let lastChange = Date.now();
  // The request for the next document, from when it is sent until that document replaces this one.
  let nextDocument = null;
  const track = (request, busy) => {
    if (devServer(request.url())) return;
    if (busy && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      // A new document ends the old one's requests, but the browser does not always report them as ended.
      inFlight.clear();
      nextDocument = request;
    } else if (busy && nextDocument) {
      // Sent by the document being left while the next one loads (next dev can take seconds to
      // compile it). It ends with that document, unreported, and is not the next page's request.
      return;
    }
    if (!busy && request === nextDocument) nextDocument = null;
    if (busy) inFlight.add(request); else inFlight.delete(request);
    lastChange = Date.now();
  };
  page.on("request", request => track(request, true));
  page.on("requestfinished", request => track(request, false));
  page.on("requestfailed", request => track(request, false));
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame()) nextDocument = null;
  });
  page.on("console", message => {
    // The browser logs every error response; the response handler below has the status.
    if (message.type() !== "error" || message.text().startsWith("Failed to load resource")) return;
    add({ kind: "console-error", text: message.text().slice(0, 500), url: message.location().url });
  });
  page.on("pageerror", error => add({ kind: "page-error", text: String(error.message).slice(0, 500), url: page.url() }));
  page.on("requestfailed", request => {
    const reason = request.failure()?.errorText ?? "failed";
    // A navigation cancels the requests still in flight; that is not a failure.
    if (reason === "net::ERR_ABORTED" || devServer(request.url())) return;
    add({ kind: "request-failed", text: `${request.method()} ${reason}`, url: request.url() });
  });
  page.on("response", response => {
    if (response.status() < 400 || devServer(response.url())) return;
    add({ kind: "http-error", text: `${response.request().method()} ${response.status()}`, url: response.url() });
  });
  if (origin) {
    await page.route(url => !["about:", "data:", "blob:"].includes(url.protocol) && url.origin !== origin, route => {
      add({ kind: "external-request", text: `${route.request().method()} refused by the check`, url: route.request().url() });
      return route.abort();
    });
  }
  return {
    take: () => events.splice(0),
    // Resolves once no request of the page has been in flight for `quietMs`, such
    // as the refresh a form starts after it shows its message. A request still
    // open after `timeoutMs` is recorded, and the check goes on.
    async settled(quietMs = 500, timeoutMs = 15000) {
      const deadline = Date.now() + timeoutMs;
      while (inFlight.size || Date.now() - lastChange < quietMs) {
        if (Date.now() > deadline) {
          for (const request of inFlight) add({ kind: "request-pending", text: `${request.method()} still open after ${timeoutMs} ms`, url: request.url() });
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    },
  };
}
