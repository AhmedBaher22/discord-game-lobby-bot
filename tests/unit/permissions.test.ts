import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  buildInviteUrl,
  CATEGORY_PERMISSIONS,
  INVITE_PERMISSIONS,
  missingPermissions,
  REQUIRED_PERMISSIONS,
} from '../../src/discord/permissions.js';

describe('permissions', () => {
  it('matches the integer in the plan', () => {
    expect(INVITE_PERMISSIONS.toString()).toBe('369636756497');
  });

  it('does not ask for Move Members or Administrator', () => {
    const invite = new PermissionsBitField(INVITE_PERMISSIONS);
    expect(invite.has(PermissionFlagsBits.MoveMembers, false)).toBe(false);
    expect(invite.has(PermissionFlagsBits.Administrator, false)).toBe(false);
  });

  it('reports exactly what is missing', () => {
    const have = new PermissionsBitField([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.Connect,
    ]);
    expect(missingPermissions(have, CATEGORY_PERMISSIONS)).toEqual(['ManageChannels']);
  });

  it('asks for Manage Roles at invite time without requiring it to create channels', () => {
    expect(REQUIRED_PERMISSIONS.map(({ name }) => name)).toContain('ManageRoles');
    expect(CATEGORY_PERMISSIONS).not.toContain('ManageRoles');
  });

  it('reports everything missing when the bot has no permissions data', () => {
    expect(missingPermissions(null, REQUIRED_PERMISSIONS)).toHaveLength(
      REQUIRED_PERMISSIONS.length,
    );
  });

  it('builds an invite link with both scopes', () => {
    const url = new URL(buildInviteUrl('123456789012345678'));
    expect(url.searchParams.get('client_id')).toBe('123456789012345678');
    expect(url.searchParams.get('scope')).toBe('bot applications.commands');
    expect(url.searchParams.get('permissions')).toBe('369636756497');
  });
});
