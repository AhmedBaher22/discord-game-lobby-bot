import { z } from 'zod';

/** Matches the database check constraints, which remain the backstop. */
export const LIMITS = {
  emptyVcTtlMin: { min: 1, max: 60 },
  escalationMin: { min: 1, max: 60 },
  lobbyExpiryMin: { min: 5, max: 240 },
  hangoutCap: { min: 2, max: 99 },
  maxSquadCap: { min: 2, max: 99 },
} as const;

export const CATEGORY_LABEL_MAX = 50;

const FIELD_NAMES: Record<string, string> = {
  emptyVcTtlMin: 'Empty channel minutes',
  escalationMin: 'Escalation minutes',
  lobbyExpiryMin: 'Lobby expiry minutes',
  hangoutCap: 'Hangout cap',
  maxSquadCap: 'Squad cap',
  timezone: 'Timezone',
  notifyVia: 'Notify via',
  label: 'Label',
};

const inRange = ({ min, max }: { min: number; max: number }) =>
  z
    .number()
    .int('must be a whole number')
    .min(min, `must be between ${min} and ${max}`)
    .max(max, `must be between ${min} and ${max}`);

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const snowflake = z.string().regex(/^\d{17,20}$/);

export const settingsPatchSchema = z
  .object({
    lobbyChannelId: snowflake.nullable(),
    notPlayingRoleId: snowflake.nullable(),
    emptyVcTtlMin: inRange(LIMITS.emptyVcTtlMin),
    escalationMin: inRange(LIMITS.escalationMin),
    lobbyExpiryMin: inRange(LIMITS.lobbyExpiryMin),
    hangoutCap: inRange(LIMITS.hangoutCap),
    maxSquadCap: inRange(LIMITS.maxSquadCap),
    notifyVia: z.enum(['dm', 'channel']),
    timezone: z.string().refine(isTimezone, 'is not a known timezone, try Europe/Paris or UTC'),
  })
  .partial()
  .strict();

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const categoryLabelSchema = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .max(CATEGORY_LABEL_MAX, `must be ${CATEGORY_LABEL_MAX} characters or fewer`);

/** Turns a zod failure into one readable sentence for the admin. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const key = String(issue.path[0] ?? '');
      return `${FIELD_NAMES[key] ?? (key || 'Value')} ${issue.message}`;
    })
    .join('. ');
}
