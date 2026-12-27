import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { load, save, setTaskStatus, stateFile } from './lib/state.mjs';

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-flow-state-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  save(dir, {
    kind: 'req',
    stage: 'S1_INTAKE',
    tasks: [
      { id: 'T001', status: 'todo' },
      { id: 'T002', status: 'todo' },
    ],
    reviews: [{ id: 1, status: 'open' }],
    history: [],
  });
  return dir;
}

function complete(state, id, by, at) {
  setTaskStatus(state, id, 'done');
  state.history.push({ at, by, action: 'task:done', note: id });
  Object.assign(state, { lastAt: at, lastBy: by, lastAction: 'task:done' });
}

test('stale snapshots can complete different tasks without dropping history', (t) => {
  const dir = workspace(t);
  const board = load(dir, 'req');
  const cli = load(dir, 'req');
  complete(board, 'T001', 'user', '2026-01-01T00:00:02.000Z');
  complete(cli, 'T002', 'ai', '2026-01-01T00:00:01.000Z');

  save(dir, board);
  save(dir, cli);

  const saved = load(dir, 'req');
  assert.deepEqual(saved.tasks.map(({ status }) => status), ['done', 'done']);
  assert.deepEqual(saved.history.map(({ note, by }) => [note, by]), [['T001', 'user'], ['T002', 'ai']]);
  assert.equal(saved.lastBy, 'user');
  assert.equal(saved.rev, board.rev + 1);

  cli.reviews[0].status = 'closed';
  save(dir, cli);
  assert.equal(load(dir, 'req').reviews[0].status, 'closed');
});

test('stale edits to the same task or review return a conflict and leave the first write intact', (t) => {
  const dir = workspace(t);
  for (const [collection, firstStatus, secondStatus] of [
    ['tasks', 'done', 'blocked'],
    ['reviews', 'closed', 'deferred'],
  ]) {
    const first = load(dir, 'req');
    const second = load(dir, 'req');
    first[collection][0].status = firstStatus;
    second[collection][0].status = secondStatus;

    save(dir, first);
    const saved = fs.readFileSync(stateFile(dir, 'req'), 'utf8');
    assert.throws(() => save(dir, second), { code: 'STATE_CONFLICT', message: /请刷新后重试/ });
    assert.equal(fs.readFileSync(stateFile(dir, 'req'), 'utf8'), saved);
  }
});

test('a stale stage change is rejected after a task or review changes', (t) => {
  const dir = workspace(t);
  const move = load(dir, 'req');
  const review = load(dir, 'req');
  move.stage = 'S2_ALIGN';
  review.reviews[0].status = 'closed';
  save(dir, review);

  assert.throws(() => save(dir, move), { code: 'STATE_CONFLICT' });
  assert.equal(load(dir, 'req').stage, 'S1_INTAKE');
});

test('an old snapshot cannot recreate the state file after a kind switch', (t) => {
  const dir = workspace(t);
  const previous = load(dir, 'req');
  const converted = load(dir, 'req');
  converted.kind = 'project';
  save(dir, converted);

  setTaskStatus(previous, 'T002', 'done');
  assert.throws(() => save(dir, previous), { code: 'STATE_CONFLICT' });
  assert.equal(fs.existsSync(stateFile(dir, 'req')), false);
  assert.equal(load(dir, 'project').kind, 'project');
});

test('an active lock never falls back to an unlocked write', (t) => {
  const dir = workspace(t);
  const workspacePath = fs.realpathSync.native(dir);
  const key = crypto.createHash('sha1').update(workspacePath).digest('hex').slice(0, 16);
  const lock = path.join(os.tmpdir(), 'pm-flow-state-' + key + '.lock');
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  // 即使超过陈旧时间，也不能抢仍在运行的进程的锁。
  const earlier = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, earlier, earlier);
  t.after(() => fs.rmSync(lock, { force: true }));

  const task = load(dir, 'req');
  setTaskStatus(task, 'T002', 'done');
  assert.throws(() => save(dir, task), { code: 'STATE_LOCK_TIMEOUT' });
  assert.equal(load(dir, 'req').tasks[1].status, 'todo');
});

test('an atomic replacement failure keeps the existing state and releases the lock', (t) => {
  const dir = workspace(t);
  const state = load(dir, 'req');
  setTaskStatus(state, 'T001', 'done');
  const blocked = Object.assign(new Error('state file is temporarily busy'), { code: 'EPERM' });
  const stub = t.mock.method(fs, 'renameSync', () => { throw blocked; });

  assert.throws(() => save(dir, state), { code: 'EPERM' });
  assert.equal(load(dir, 'req').tasks[0].status, 'todo');
  assert.deepEqual(fs.readdirSync(dir), ['req.json']);
  stub.mock.restore();
  save(dir, state);
  assert.equal(load(dir, 'req').tasks[0].status, 'done');
});
