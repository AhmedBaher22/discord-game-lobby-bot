import { describe, expect, it } from 'vitest';
import { appEnvSchema, EnvError, parseEnv } from '../../src/config/env.js';

const valid = {
  DISCORD_TOKEN: 'super-secret-token',
  DISCORD_APP_ID: '123456789012345678',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv(appEnvSchema, valid);
    expect(env.PROCESS_ROLE).toBe('all');
    expect(env.HEALTH_PORT).toBe(8080);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('names a missing variable', () => {
    const rest = { ...valid, DISCORD_TOKEN: undefined };
    expect(() => parseEnv(appEnvSchema, rest)).toThrow(EnvError);
    expect(() => parseEnv(appEnvSchema, rest)).toThrow(/DISCORD_TOKEN: missing/);
  });

  it('treats an empty token as missing', () => {
    expect(() => parseEnv(appEnvSchema, { ...valid, DISCORD_TOKEN: '' })).toThrow(
      /DISCORD_TOKEN: missing/,
    );
  });

  it('never repeats a bad value in the error', () => {
    const bad = { ...valid, DATABASE_URL: 'mysql://user:hunter2@host/db' };
    expect(() => parseEnv(appEnvSchema, bad)).toThrow(/DATABASE_URL/);
    expect(() => parseEnv(appEnvSchema, bad)).not.toThrow(/hunter2/);
  });

  it('treats an empty optional variable as unset', () => {
    expect(parseEnv(appEnvSchema, { ...valid, DEV_GUILD_ID: '' }).DEV_GUILD_ID).toBeUndefined();
  });

  it('rejects a malformed Discord ID and an unknown role', () => {
    expect(() => parseEnv(appEnvSchema, { ...valid, DISCORD_APP_ID: 'abc' })).toThrow(
      /DISCORD_APP_ID/,
    );
    expect(() => parseEnv(appEnvSchema, { ...valid, PROCESS_ROLE: 'x' })).toThrow(/PROCESS_ROLE/);
  });
});
