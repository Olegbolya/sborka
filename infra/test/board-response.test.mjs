import test from 'node:test';
import assert from 'node:assert/strict';
import { boardResponseOk, BOARD_THRESHOLDS } from '../load/board-response.js';

const response = (body, status = 200) => ({ status, json: () => body });
const valid = {
  title: 'Fixture',
  slug: 'fixture-game',
  groupBy: 'participants',
  metric: 'score',
  metricTitle: 'Баллы',
  prize: null,
  aggregate: 'sum',
  frozen: false,
  total: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  theme: {},
  rows: [{ rank: 1, name: 'Участник 1', value: -7.5, count: 1 }],
};

test('accepts a complete public board, including an empty board', () => {
  assert.equal(boardResponseOk(response(valid)), true);
  assert.equal(boardResponseOk(response({ ...valid, rows: [], total: 0 })), true);
  assert.equal(boardResponseOk(response({ ...valid, groupBy: 'room', metric: 'variable', prize: 'Fixture', frozen: true })), true);
});

test('rejects redirects and errors even if their body resembles a board', () => {
  for (const status of [0, 204, 301, 302, 401, 404, 500]) {
    assert.equal(boardResponseOk(response(valid, status)), false);
  }
});

test('rejects HTML, malformed JSON and other successful non-board responses', () => {
  assert.equal(boardResponseOk({ status: 200, json: () => { throw new SyntaxError('HTML'); } }), false);
  for (const body of [null, [], {}, '<html>', { status: 'ok' }, { ...valid, rows: null }]) {
    assert.equal(boardResponseOk(response(body)), false);
  }
});

test('rejects malformed entries and metadata without logging response data', () => {
  for (const body of [
    { ...valid, slug: '' }, { ...valid, total: '1' }, { ...valid, groupBy: 'unknown' },
    { ...valid, updatedAt: 'invalid' }, { ...valid, theme: null }, { ...valid, frozen: 1 },
    { ...valid, rows: [{ ...valid.rows[0], rank: 0 }] },
    { ...valid, rows: [{ ...valid.rows[0], value: '5' }] },
    { ...valid, rows: [{ ...valid.rows[0], count: -1 }] },
  ]) assert.equal(boardResponseOk(response(body)), false);
});

test('semantic check failures affect the k6 pass result at the same budget as HTTP failures', () => {
  assert.deepEqual(BOARD_THRESHOLDS, {
    http_req_duration: ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  });
});
