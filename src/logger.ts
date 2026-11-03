import { pino, type Logger } from 'pino';

export type { Logger };

export interface LoggerOptions {
  level: string;
  pretty: boolean;
  /** Exact values removed from every log line, wherever they appear (even inside error text). */
  secrets?: readonly string[];
  /** Replaces stdout. Used by tests. */
  destination?: { write(line: string): void };
}

export function createLogger({ level, pretty, secrets = [], destination }: LoggerOptions): Logger {
  const values = secrets.filter((secret) => secret.length > 0);
  const options = {
    level,
    redact: {
      paths: ['token', '*.token', 'authorization', '*.authorization', 'headers.authorization'],
      censor: '[REDACTED]',
    },
    hooks: {
      streamWrite: (line: string) =>
        values.reduce((text, secret) => text.replaceAll(secret, '[REDACTED]'), line),
    },
  };

  if (destination) return pino(options, destination);
  if (pretty) return pino({ ...options, transport: { target: 'pino-pretty' } });
  return pino(options);
}
