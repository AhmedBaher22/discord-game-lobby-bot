import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createHealthServer, type HealthChecks } from '../../src/health.js';

let close: (() => void) | undefined;
afterEach(() => close?.());

async function request(checks: HealthChecks, path = '/healthz') {
  const server = createHealthServer(checks);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () => server.close();
  const { port } = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${port}${path}`);
}

describe('health server', () => {
  it('returns 200 when all checks pass', async () => {
    const response = await request({ a: () => true, b: async () => true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ healthy: true, checks: { a: true, b: true } });
  });

  it('returns 503 when a check fails', async () => {
    const response = await request({ a: () => true, b: () => false });
    expect(response.status).toBe(503);
  });

  it('treats a throwing check as failed', async () => {
    const response = await request({
      a: async () => {
        throw new Error('down');
      },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ healthy: false, checks: { a: false } });
  });

  it('returns 404 elsewhere', async () => {
    expect((await request({}, '/other')).status).toBe(404);
  });
});
