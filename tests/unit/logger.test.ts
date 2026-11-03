import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/logger.js';

function capture(secrets: string[]) {
  const lines: string[] = [];
  const logger = createLogger({
    level: 'info',
    pretty: false,
    secrets,
    destination: { write: (line) => lines.push(line) },
  });
  return { logger, output: () => lines.join('') };
}

describe('createLogger', () => {
  it('removes secret values wherever they appear', () => {
    const { logger, output } = capture(['s3cret-token']);
    logger.info({ note: 'value=s3cret-token' }, 'message with s3cret-token inside');
    logger.error({ err: new Error('failed using s3cret-token') }, 'boom');
    expect(output()).not.toContain('s3cret-token');
    expect(output()).toContain('[REDACTED]');
  });

  it('redacts token fields by name', () => {
    const { logger, output } = capture([]);
    logger.info({ token: 'abc123', nested: { token: 'def456' } }, 'x');
    expect(output()).not.toContain('abc123');
    expect(output()).not.toContain('def456');
  });

  it('ignores empty secrets instead of corrupting every line', () => {
    const { logger, output } = capture(['']);
    logger.info('hello');
    expect(output()).toContain('hello');
  });
});
