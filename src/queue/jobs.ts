import { z } from 'zod';

const snowflake = z.string().regex(/^\d{17,20}$/);

/**
 * Every job the system can run. Postgres holds the truth and a job is only a wake-up call, so a
 * handler must reload current state and do nothing if things have moved on.
 */
export const jobSchemas = {
  'system.sweep': z.object({}),
  'system.test-message': z.object({
    channelId: snowflake,
    requestedBy: snowflake,
    delaySeconds: z.number().int().positive(),
  }),
  'system.delete-probe-channel': z.object({ channelId: snowflake }),
  'catalog.import': z.object({ kind: z.enum(['full', 'incremental']) }),
} as const;

export type JobName = keyof typeof jobSchemas;
export type JobPayload<N extends JobName> = z.infer<(typeof jobSchemas)[N]>;
export type JobHandlers = { [N in JobName]: (payload: JobPayload<N>) => Promise<void> };

export function isJobName(name: string): name is JobName {
  return Object.hasOwn(jobSchemas, name);
}
