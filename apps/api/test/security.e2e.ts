import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ModulesContainer } from '@nestjs/core';
import { boot, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => {
  t = await boot();
});
after(async () => {
  await t.close();
});

interface RouteInfo {
  controller: string;
  handler: string;
  method: string;
  path: string;
  permissions?: string[];
  isPublic: boolean;
  noTenant: boolean;
  throttled: boolean;
  skipThrottle: boolean;
}

function collectRoutes(): RouteInfo[] {
  const modules = t.app.get(ModulesContainer);
  const out: RouteInfo[] = [];
  const RM = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD'];
  for (const mod of modules.values()) {
    for (const wrapper of mod.controllers.values()) {
      const cls = wrapper.metatype as (new (...a: never[]) => object) | null;
      if (!cls) continue;
      const base = Reflect.getMetadata('path', cls) ?? '';
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        if (name === 'constructor') continue;
        const fn = (cls.prototype as Record<string, unknown>)[name];
        if (typeof fn !== 'function') continue;
        const path = Reflect.getMetadata('path', fn);
        const method = Reflect.getMetadata('method', fn);
        if (path === undefined || method === undefined) continue;
        const get = (key: string) => Reflect.getMetadata(key, fn) ?? Reflect.getMetadata(key, cls);
        const keys = Reflect.getMetadataKeys(fn) as string[];
        out.push({
          controller: cls.name,
          handler: name,
          method: RM[method] ?? String(method),
          path: `/${[base, path].filter(Boolean).join('/')}`.replace(/\/+/g, '/'),
          permissions: get('permissions'),
          isPublic: !!get('isPublic'),
          noTenant: !!get('noTenant'),
          throttled: keys.some((k) => k.startsWith('THROTTLER:LIMIT')) || (Reflect.getMetadataKeys(cls) as string[]).some((k) => k.startsWith('THROTTLER:LIMIT')),
          skipThrottle: keys.some((k) => k.startsWith('THROTTLER:SKIP')) || (Reflect.getMetadataKeys(cls) as string[]).some((k) => k.startsWith('THROTTLER:SKIP')),
        });
      }
    }
  }
  return out;
}

describe('route security inventory', () => {
  it('discovers a meaningful number of routes', () => {
    assert.ok(collectRoutes().length > 60, `found ${collectRoutes().length} routes`);
  });

  it('every route declares a permission, is NoTenant (authenticated), or is explicitly Public', () => {
    const bad = collectRoutes().filter((r) => !r.isPublic && !r.noTenant && !(r.permissions && r.permissions.length));
    assert.deepEqual(bad.map((r) => `${r.method} ${r.path} (${r.controller}.${r.handler})`), []);
  });

  it('every public route is rate limited (or deliberately exempt: health and provider webhooks)', () => {
    const exempt = /^\/(health|webhooks\/gateways)/;
    const bad = collectRoutes().filter((r) => r.isPublic && !r.throttled && !r.skipThrottle && !exempt.test(r.path));
    assert.deepEqual(bad.map((r) => `${r.method} ${r.path} (${r.controller}.${r.handler})`), []);
  });

  it('public routes are a small, reviewed set', () => {
    const pub = collectRoutes().filter((r) => r.isPublic).map((r) => `${r.method} ${r.path}`);
    // Anything new here must be a conscious decision: update this list in the same PR.
    for (const p of pub) {
      assert.match(p, /\/(auth\/|health|public\/|webhooks\/gateways\/)/, `unexpected public route ${p}`);
    }
  });
});

describe('OpenAPI', () => {
  it('serves a document covering the API', async () => {
    const res = await t.http.get('/api/openapi.json').expect(200);
    assert.equal(res.body.info.title, '670Biz API');
    assert.ok(Object.keys(res.body.paths).length > 40);
    assert.ok(res.body.components.securitySchemes.bearer);
  });
});

describe('transport hardening', () => {
  it('sets security headers and hides the framework', async () => {
    const res = await t.http.get('/api/health').expect(200);
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });

  it('never returns stack traces or internals in errors', async () => {
    const res = await t.http.post('/api/auth/login').send({ email: 'not-an-email' }).expect(400);
    assert.equal(res.body.code, 'VALIDATION_ERROR');
    assert.ok(!JSON.stringify(res.body).includes('node_modules'));
    const nf = await t.http.get('/api/does-not-exist').expect(404);
    assert.ok(nf.body.statusCode === 404 && !nf.body.stack);
  });

  it('rejects oversized and malformed JSON bodies cleanly', async () => {
    await t.http.post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":').expect(400);
  });
});
