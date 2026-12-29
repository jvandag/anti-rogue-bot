export type AccessLevel = 'owner' | 'trusted' | 'none';

export interface AccessInput {
  userId: string;
  ownerId: string;
  memberRoleIds: Iterable<string>;
  trustedRoleIds: readonly string[];
}

/**
 * Decides who may control the bot. Discord permissions are deliberately not an
 * input: Administrator on its own must never be enough to change settings.
 */
export function getAccessLevel(input: AccessInput): AccessLevel {
  if (input.userId === input.ownerId) return 'owner';
  const trusted = new Set(input.trustedRoleIds);
  for (const roleId of input.memberRoleIds) {
    if (trusted.has(roleId)) return 'trusted';
  }
  return 'none';
}
