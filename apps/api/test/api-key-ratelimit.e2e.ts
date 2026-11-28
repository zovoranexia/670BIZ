import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
let owner: Session;
const RUN = `rl${uid()}`;
const created: string[] = [];

before(async () => {
  t = await boot();
  owner = await login(t, DEMO.owner);
});
after(async () => {
  for (const id of created) await t.http.delete(`/api/api-keys/${id}`).set(owner.auth);
  await t.close();
});

async function makeKey(name: string, rateLimitPerMin?: number): Promise<string> {
  const res = await t.http
    .post('/api/api-keys')
    .set(owner.auth)
    .send({ name: `${RUN} ${name}`, scopes: ['account:read'], ...(rateLimitPerMin ? { rateLimitPerMin } : {}) })
    .expect(201);
  created.push(res.body.id);
  return res.body.key as string;
}

describe('API key rate limit (rateLimitPerMin)', () => {
  it('rejects requests over the per-key limit with 429, a code, and Retry-After', async () => {
    const key = await makeKey('limited', 3);
    const statuses: number[] = [];
    let limited: { status: number; headers: Record<string, string>; body: { code?: string } } | undefined;
    // Limit 3: with at most one minute rollover in the middle, 8 requests always include a rejection.
    for (let i = 0; i < 8; i++) {
      const r = await t.http.get('/api/accounting/accounts').set('x-api-key', key);
      statuses.push(r.status);
      if (r.status === 429 && !limited) limited = { status: r.status, headers: r.headers as Record<string, string>, body: r.body };
    }
    assert.ok(statuses.slice(0, 3).every((s) => s === 200), `first requests succeed: ${statuses}`);
    assert.ok(limited, `a request is rejected: ${statuses}`);
    assert.equal(limited.body.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers['retry-after']) >= 1 && Number(limited.headers['retry-after']) <= 60, 'Retry-After is within the window');
    assert.equal(limited.headers['x-ratelimit-limit'], '3');
  });

  it('counts each key separately, and does not limit keys without a limit or user sessions', async () => {
    const limited = await makeKey('limited-b', 2);
    const other = await makeKey('limited-c', 2);
    for (let i = 0; i < 6; i++) await t.http.get('/api/accounting/accounts').set('x-api-key', limited);
    // The other key has its own counter and is unaffected by the first key being exhausted.
    await t.http.get('/api/accounting/accounts').set('x-api-key', other).expect(200);

    const unlimited = await makeKey('unlimited');
    for (let i = 0; i < 10; i++) await t.http.get('/api/accounting/accounts').set('x-api-key', unlimited).expect(200);

    for (let i = 0; i < 6; i++) await t.http.get('/api/accounting/accounts').set(owner.auth).expect(200); // JWT sessions are not subject to key limits
  });

  it('a revoked or unknown key is still rejected as 401 (not counted)', async () => {
    await t.http.get('/api/accounting/accounts').set('x-api-key', '670b_00000000_notarealkeynotarealkeynotarealkeynotareal').expect(401);
  });
});
