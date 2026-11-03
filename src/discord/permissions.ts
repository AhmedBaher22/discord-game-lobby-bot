import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';

type PermissionName = keyof typeof PermissionFlagsBits;

export interface RequiredPermission {
  name: PermissionName;
  usedFor: string;
}

/** Everything the bot asks for at invite time, so servers never have to re-invite it later. */
export const REQUIRED_PERMISSIONS: readonly RequiredPermission[] = [
  { name: 'ViewChannel', usedFor: 'seeing channels' },
  { name: 'SendMessages', usedFor: 'lobby posts' },
  { name: 'EmbedLinks', usedFor: 'lobby posts' },
  { name: 'ReadMessageHistory', usedFor: 'lobby posts' },
  { name: 'ManageChannels', usedFor: 'temporary voice channels' },
  // Not needed to create a locked channel (tested live), but Discord requires it to change the
  // overwrites of an existing one, which adding someone to a watch party or squad channel does.
  { name: 'ManageRoles', usedFor: 'adding people to existing channels' },
  { name: 'Connect', usedFor: 'locking channels to their members' },
  { name: 'CreateInstantInvite', usedFor: 'Watch Together' },
  { name: 'CreatePrivateThreads', usedFor: 'group threads' },
  { name: 'ManageThreads', usedFor: 'group threads' },
  { name: 'SendMessagesInThreads', usedFor: 'group threads' },
  { name: 'ManageEvents', usedFor: 'scheduled sessions' },
];

/** What the bot needs inside a category to create locked channels there. */
export const CATEGORY_PERMISSIONS: readonly PermissionName[] = [
  'ViewChannel',
  'ManageChannels',
  'Connect',
];

export const INVITE_PERMISSIONS = new PermissionsBitField(
  REQUIRED_PERMISSIONS.map(({ name }) => PermissionFlagsBits[name]),
).bitfield;

export function missingPermissions<T extends PermissionName | RequiredPermission>(
  have: Readonly<PermissionsBitField> | null,
  required: readonly T[],
): T[] {
  return required.filter((item) => {
    const name = typeof item === 'string' ? item : item.name;
    return !have?.has(PermissionFlagsBits[name as PermissionName]);
  });
}

export function buildInviteUrl(appId: string): string {
  const params = new URLSearchParams({
    client_id: appId,
    scope: 'bot applications.commands',
    permissions: INVITE_PERMISSIONS.toString(),
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}
