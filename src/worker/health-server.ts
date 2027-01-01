import { createServer } from "node:http";

export type HealthServerOptions = {
  port: number;
  workerId: string;
  isHealthy: () => boolean;
};

/** GET /healthz answers 200 while the worker polls with a live database connection, else 503. */
export const startHealthServer = ({ port, workerId, isHealthy }: HealthServerOptions) =>
  new Promise<{ port: number; close: () => Promise<void> }>((resolve, reject) => {
    const server = createServer((request, response) => {
      if (request.method !== "GET" || request.url !== "/healthz") {
        response.writeHead(404).end();
        return;
      }
      const healthy = isHealthy();
      response
        .writeHead(healthy ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" })
        .end(JSON.stringify({ status: healthy ? "ok" : "unavailable", workerId }));
    });
    server.once("error", reject);
    server.listen(port, () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : port,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
