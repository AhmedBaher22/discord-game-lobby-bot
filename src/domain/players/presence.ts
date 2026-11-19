/** Discord's activity types, as numbers so this module stays free of discord.js. */
export const ActivityKind = {
  Playing: 0,
  Streaming: 1,
  Listening: 2,
  Watching: 3,
  Custom: 4,
  Competing: 5,
} as const;

/** Playing, streaming or competing in something means the person is busy. */
const BUSY = new Set<number>([
  ActivityKind.Playing,
  ActivityKind.Streaming,
  ActivityKind.Competing,
]);
/** Activities whose name is a game's name. A stream's name is the platform, such as "Twitch". */
const NAMES_A_GAME = new Set<number>([ActivityKind.Playing, ActivityKind.Competing]);

export interface ActivityLike {
  type: number;
  name: string;
}

export interface ActivitySummary {
  busy: boolean;
  /** Game names, in Discord's spelling, de-duplicated. */
  gameNames: string[];
}

export function summarizeActivities(activities: readonly ActivityLike[]): ActivitySummary {
  const names = new Set<string>();
  let busy = false;
  for (const activity of activities) {
    if (BUSY.has(activity.type)) busy = true;
    const name = activity.name.trim();
    if (NAMES_A_GAME.has(activity.type) && name !== '') names.add(name);
  }
  return { busy, gameNames: [...names] };
}

/** A stable key for "what this person is playing", to skip repeated presence updates. */
export function activitySignature(summary: ActivitySummary): string {
  return `${summary.busy ? 1 : 0}|${[...summary.gameNames].sort().join('\u0000')}`;
}
