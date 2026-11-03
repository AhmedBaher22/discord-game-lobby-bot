import { describe, expect, it } from 'vitest';
import {
  categoryLabelSchema,
  describeIssues,
  settingsPatchSchema,
} from '../../src/domain/guild-settings/validation.js';

describe('settingsPatchSchema', () => {
  it('accepts valid values and an empty patch', () => {
    expect(settingsPatchSchema.safeParse({ emptyVcTtlMin: 20, hangoutCap: 7 }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({}).success).toBe(true);
  });

  it.each([
    ['emptyVcTtlMin', 0],
    ['emptyVcTtlMin', 61],
    ['escalationMin', 0],
    ['hangoutCap', 1],
    ['hangoutCap', 100],
    ['maxSquadCap', 1],
    ['maxSquadCap', 1.5],
  ])('rejects %s = %s', (field, value) => {
    expect(settingsPatchSchema.safeParse({ [field]: value }).success).toBe(false);
  });

  it('accepts real timezones and rejects made-up ones', () => {
    expect(settingsPatchSchema.safeParse({ timezone: 'Europe/Paris' }).success).toBe(true);
    const bad = settingsPatchSchema.safeParse({ timezone: 'Mars/Olympus' });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(describeIssues(bad.error)).toMatch(/Timezone is not a known/);
  });

  it('allows clearing a channel and rejects non-IDs', () => {
    expect(settingsPatchSchema.safeParse({ lobbyChannelId: null }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ lobbyChannelId: 'general' }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(settingsPatchSchema.safeParse({ guildId: '1' }).success).toBe(false);
  });

  it('describes a range problem readably', () => {
    const bad = settingsPatchSchema.safeParse({ hangoutCap: 500 });
    expect(bad.success).toBe(false);
    if (!bad.success)
      expect(describeIssues(bad.error)).toBe('Hangout cap must be between 2 and 99');
  });
});

describe('categoryLabelSchema', () => {
  it('trims and enforces length', () => {
    expect(categoryLabelSchema.parse('  Hobbies ')).toBe('Hobbies');
    expect(categoryLabelSchema.safeParse('   ').success).toBe(false);
    expect(categoryLabelSchema.safeParse('x'.repeat(51)).success).toBe(false);
  });
});
