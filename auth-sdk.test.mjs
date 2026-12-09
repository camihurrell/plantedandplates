import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthClient } from '@neon/auth';

test('successor SDK exposes the Better Auth and Neon JWT methods used by the app', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = class {
    addEventListener() {}
    postMessage() {}
    close() {}
  };

  try {
    const auth = createAuthClient('https://auth.example.test');
    assert.equal(typeof auth.signUp?.email, 'function');
    assert.equal(typeof auth.signIn?.email, 'function');
    assert.equal(typeof auth.signOut, 'function');
    assert.equal(typeof auth.getSession, 'function');
    assert.equal(typeof auth.token, 'function');
  } finally {
    globalThis.BroadcastChannel = originalBroadcastChannel;
  }
});
