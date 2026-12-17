import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardHandoffUrl } from '../src/utils/dashboardHandoff.ts';

// Run with: node --test test/   (Node 22.18+ strips the .ts types).
const JWT = 'aaa.bbb.ccc';

test('token goes in the fragment, never the query string', () => {
  const u = buildDashboardHandoffUrl('https://watch.westshoredrone.com/admin', JWT);
  assert.equal(u, 'https://watch.westshoredrone.com/admin#app_token=aaa.bbb.ccc');
  assert.ok(!u.includes('?'));
});

test('existing query string is preserved and the token still lands in the fragment', () => {
  const u = buildDashboardHandoffUrl('https://watch.westshoredrone.com/org?_t=123', JWT);
  assert.equal(u, 'https://watch.westshoredrone.com/org?_t=123#app_token=aaa.bbb.ccc');
  assert.equal(new URL(u).searchParams.get('app_token'), null);
});

test('no token returns the URL unchanged; an old fragment is replaced', () => {
  assert.equal(buildDashboardHandoffUrl('https://x.test/a', null), 'https://x.test/a');
  assert.equal(buildDashboardHandoffUrl('https://x.test/a#old', JWT), 'https://x.test/a#app_token=aaa.bbb.ccc');
});
