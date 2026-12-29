import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { migrate, openDatabase } from '../src/db/database.ts';
import { GuildStore } from '../src/db/guildStore.ts';

const newStore = () => new GuildStore(openDatabase(':memory:'));

test('settings use defaults until changed, separately for each server', () => {
  const store = newStore();
  store.setSetting('a', 'burstPoints', 20);
  assert.equal(store.getSettings('a').burstPoints, 20);
  assert.equal(store.getSettings('a').dailyPoints, 15);
  assert.equal(store.getSettings('b').burstPoints, 8);

  store.resetSettings('a');
  assert.equal(store.getSettings('a').burstPoints, 8);
});

test('out of range and fractional settings are rejected', () => {
  const store = newStore();
  assert.throws(() => store.setSetting('a', 'burstPoints', 0), RangeError);
  assert.throws(() => store.setSetting('a', 'burstWindowSeconds', 3601), RangeError);
  assert.throws(() => store.setSetting('a', 'kickPoints', 1.5), RangeError);
  assert.equal(store.getSettings('a').burstPoints, 8);
});

test('updating one setup field keeps the other', () => {
  const store = newStore();
  store.updateSetup('a', { alertChannelId: '1' });
  store.updateSetup('a', { disabledRoleId: '2' });
  const { alertChannelId, disabledRoleId } = store.getSetup('a');
  assert.deepEqual([alertChannelId, disabledRoleId], ['1', '2']);
});

test('upgrading a database from the first version keeps its data and starts in alert-only mode', () => {
  const db = new Database(':memory:');
  migrate(db, 1);
  db.exec("INSERT INTO guilds VALUES ('a', 'chan', 'role'); INSERT INTO trusted_roles VALUES ('a', 't')");
  migrate(db, 2);
  const store = new GuildStore(db);
  assert.deepEqual(store.getSetup('a'), {
    alertChannelId: 'chan',
    disabledRoleId: 'role',
    staffResponse: 'alert',
    botResponse: 'alert',
    autoRestore: true,
  });
  assert.deepEqual(store.getTrustedRoleIds('a'), ['t']);
  assert.equal(store.getAuditCursor('a'), null);
});

test('trusted roles can be added once and removed, separately for each server', () => {
  const store = newStore();
  assert.equal(store.addTrustedRole('a', '1'), true);
  assert.equal(store.addTrustedRole('a', '1'), false);
  assert.deepEqual(store.getTrustedRoleIds('a'), ['1']);
  assert.deepEqual(store.getTrustedRoleIds('b'), []);
  assert.equal(store.removeTrustedRole('a', '1'), true);
  assert.equal(store.removeTrustedRole('a', '1'), false);
});

test('data survives reopening the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arb-'));
  try {
    const path = join(dir, 'nested', 'bot.db');
    const first = openDatabase(path);
    new GuildStore(first).setSetting('a', 'banPoints', 4);
    first.close();
    const second = openDatabase(path);
    assert.equal(new GuildStore(second).getSettings('a').banPoints, 4);
    second.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
