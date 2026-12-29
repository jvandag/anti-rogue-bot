import { SnowflakeUtil } from 'discord.js';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Discord IDs contain their creation time, which cannot be faked. */
export function createdAt(id: string): number {
  return SnowflakeUtil.timestampFrom(id);
}

/** The lowest ID that something created at this time could have. */
export function idAt(timestamp: number): string {
  return SnowflakeUtil.generate({ timestamp, increment: 0n, workerId: 0n, processId: 0n }).toString();
}
