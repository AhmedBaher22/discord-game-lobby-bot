import { createServer, type Server } from 'node:http';

export type HealthChecks = Record<string, () => Promise<boolean> | boolean>;

/** GET /healthz: 200 when every check passes, otherwise 503. Used by Docker and monitoring. */
export function createHealthServer(checks: HealthChecks): Server {
  return createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/healthz') {
      response.writeHead(404).end();
      return;
    }
    void Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          return [name, await check()] as const;
        } catch {
          return [name, false] as const;
        }
      }),
    ).then((results) => {
      const healthy = results.every(([, ok]) => ok);
      response
        .writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' })
        .end(JSON.stringify({ healthy, checks: Object.fromEntries(results) }));
    });
  });
}
