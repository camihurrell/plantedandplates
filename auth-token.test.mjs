import test from 'node:test';
import assert from 'node:assert/strict';
import { getNeonAuthToken } from './auth-token.mjs';

test('prefers the JWT plugin token response', () => {
  assert.equal(getNeonAuthToken({ data: { token: 'plugin-jwt', session: { token: 'session-jwt' } } }), 'plugin-jwt');
});

test('falls back to the JWT cached on the Better Auth session', () => {
  assert.equal(getNeonAuthToken({ data: { session: { token: 'session-jwt' } } }), 'session-jwt');
});

test('returns null when no usable Neon JWT is available', () => {
  assert.equal(getNeonAuthToken({ data: { session: { user: { id: 'user-1' } } } }), null);
  assert.equal(getNeonAuthToken({ data: { session: { token: '' } } }), null);
  assert.equal(getNeonAuthToken(null), null);
});

test('does not mistake a generic access_token field for the Neon Auth JWT', () => {
  assert.equal(getNeonAuthToken({ data: { session: { access_token: 'unrelated-token' } } }), null);
});
