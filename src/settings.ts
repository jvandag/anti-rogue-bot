export interface SettingDefinition {
  label: string;
  unit: string;
  default: number;
  min: number;
  max: number;
}

/** Every numeric setting a server can change. At most 25, Discord's limit for command choices. */
export const SETTINGS = {
  burstPoints: { label: 'Burst limit', unit: 'points', default: 8, min: 1, max: 1000 },
  burstWindowSeconds: { label: 'Burst window', unit: 'seconds', default: 60, min: 5, max: 3600 },
  dailyPoints: { label: 'Daily limit', unit: 'points', default: 15, min: 1, max: 10_000 },
  dailyWindowHours: { label: 'Daily window', unit: 'hours', default: 24, min: 1, max: 168 },
  botBurstPoints: { label: 'Burst limit for bots', unit: 'points', default: 16, min: 1, max: 1000 },
  botDailyPoints: { label: 'Daily limit for bots', unit: 'points', default: 60, min: 1, max: 10_000 },
  warnPercent: { label: 'Warn staff at', unit: '% of a limit', default: 60, min: 1, max: 100 },

  kickPoints: { label: 'Points: kick', unit: 'points', default: 1, min: 0, max: 1000 },
  banPoints: { label: 'Points: ban', unit: 'points', default: 1, min: 0, max: 1000 },
  channelDeletePoints: { label: 'Points: delete channel', unit: 'points', default: 3, min: 0, max: 1000 },
  roleDeletePoints: { label: 'Points: delete role', unit: 'points', default: 3, min: 0, max: 1000 },
  webhookCreatePoints: { label: 'Points: create webhook', unit: 'points', default: 1, min: 0, max: 1000 },
  botAddPoints: { label: 'Points: add bot', unit: 'points', default: 5, min: 0, max: 1000 },
  dangerousGrantPoints: { label: 'Points: grant dangerous role', unit: 'points', default: 5, min: 0, max: 1000 },

  newAccountDays: { label: 'Free if account is newer than', unit: 'days', default: 7, min: 0, max: 365 },
  recentJoinHours: { label: 'Free if member joined within', unit: 'hours', default: 24, min: 0, max: 720 },
  recentChannelHours: { label: 'Free if channel is newer than', unit: 'hours', default: 24, min: 0, max: 720 },
  recentRoleHours: { label: 'Free if role is newer than', unit: 'hours', default: 24, min: 0, max: 720 },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTINGS;
export type GuildSettings = Record<SettingKey, number>;

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}

/** Returns a message explaining why the value is not allowed, or null if it is fine. */
export function validateSetting(key: SettingKey, value: number): string | null {
  const { label, unit, min, max } = SETTINGS[key];
  if (Number.isInteger(value) && value >= min && value <= max) return null;
  return `${label} must be a whole number from ${min} to ${max} (${unit}).`;
}

export function formatSetting(key: SettingKey, value: number): string {
  const { label, unit } = SETTINGS[key];
  return `${label}: **${value}** ${unit}`;
}
