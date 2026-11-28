import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { boot, type TestApp } from './helpers.js';

/** Without PUBLIC_DEMO_ENABLED (the default, and what production uses) there is no demo door at all. */
let t: TestApp;
before(async () => {
  delete process.env.PUBLIC_DEMO_ENABLED;
  t = await boot();
});
after(async () => {
  await t.close();
});

describe('public demo (disabled by default)', () => {
  it('is reported unavailable and refuses to sign anyone in', async () => {
    assert.equal((await t.http.get('/api/auth/demo').expect(200)).body.enabled, false);
    assert.equal((await t.http.post('/api/auth/demo').expect(404)).body.code, 'DEMO_DISABLED');
  });
});
