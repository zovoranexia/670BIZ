import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';
import { addBusinessMinutes, computeDueDates, DEFAULT_BUSINESS_HOURS, evaluateSla, transition, type LifecycleState } from '../src/support/ticket-lifecycle.js';

const RUN = `sp${uid()}`;
const MIN = 60_000;
const HOUR = 3_600_000;

/** The part of the web markdown module this suite exercises (loaded at runtime; it lives outside this package's compile root). */
interface Md {
  parseMarkdown(source: string): unknown;
  markdownToHtml(source: string): string;
  safeUrl(raw: string, kind?: 'link' | 'image'): string | null;
}

let t: TestApp;
const orgIds: string[] = [];
const userIds: string[] = [];

interface Actor {
  userId: string;
  email: string;
  session: Session;
}
interface TestOrg {
  orgId: string;
  slug: string;
  owner: Actor;
  agent: Actor;
  staff: Actor;
  client: Actor & { contactId: string };
}

let cachedHash: string | undefined;
const passwordHash = async () => (cachedHash ??= (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!);
const roleId = async (key: string) => (await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: key as never } })).id;

async function addUser(orgId: string, slug: string, role: string, label: string): Promise<Actor> {
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} ${RUN}`, passwordHash: await passwordHash() } });
  userIds.push(user.id);
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: orgId, roleId: await roleId(role), status: 'ACTIVE' } });
  return { userId: user.id, email, session: await login(t, email, PASSWORD, slug) };
}

async function createOrg(label: string): Promise<TestOrg> {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} Co ${RUN}`, slug } });
  orgIds.push(org.id);
  await t.prisma.organizationModule.createMany({ data: ['SUPPORT', 'KNOWLEDGE_BASE', 'LICENSING', 'CRM', 'SALES'].map((module) => ({ organizationId: org.id, module: module as never })) });
  const [owner, agent, staff, client] = await Promise.all([addUser(org.id, slug, 'OWNER', 'owner'), addUser(org.id, slug, 'SUPPORT_AGENT', 'agent'), addUser(org.id, slug, 'STAFF', 'staff'), addUser(org.id, slug, 'CLIENT', 'client')]);
  const contact = await t.prisma.contact.create({ data: { organizationId: org.id, name: `Customer ${RUN} ${label}`, email: client.email, isCustomer: true } });
  await t.prisma.portalAccess.create({ data: { organizationId: org.id, contactId: contact.id, userId: client.userId } });
  return { orgId: org.id, slug, owner, agent, staff, client: { ...client, contactId: contact.id } };
}

before(async () => {
  t = await boot();
});

after(async () => {
  try {
    await t.prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await t.prisma.user.deleteMany({ where: { id: { in: userIds } } });
  } catch {
    /* best effort: shared test database */
  }
  await t.close();
});

// ================================================================== pure rules

describe('ticket lifecycle rules', () => {
  const base = (over: Partial<LifecycleState> = {}): LifecycleState => ({
    status: 'OPEN', firstRespondedAt: null, resolvedAt: null, closedAt: null,
    firstResponseDueAt: new Date('2030-01-01T10:00:00Z'), resolutionDueAt: new Date('2030-01-02T10:00:00Z'), sla: { pausedAt: null, pausedMs: 0 }, ...over,
  });
  const now = new Date('2030-01-01T09:00:00Z');

  it('RESOLVED sets resolvedAt; CLOSED sets closedAt (and resolvedAt when missing); reopening clears both', () => {
    const resolved = transition(base(), 'RESOLVED', now);
    assert.deepEqual([resolved.resolvedAt, resolved.closedAt], [now, null]);
    const later = new Date(now.getTime() + HOUR);
    const closed = transition(resolved, 'CLOSED', later);
    assert.deepEqual([closed.resolvedAt, closed.closedAt], [now, later], 'resolvedAt keeps the first resolution time');
    const direct = transition(base(), 'CLOSED', now);
    assert.deepEqual([direct.resolvedAt, direct.closedAt], [now, now]);
    const back = transition(closed, 'RESOLVED', later);
    assert.deepEqual([back.resolvedAt, back.closedAt], [now, null]);
    for (const s of ['OPEN', 'PENDING', 'IN_PROGRESS', 'ON_HOLD'] as const) {
      const r = transition(closed, s, later);
      assert.deepEqual([r.resolvedAt, r.closedAt], [null, null], `${s} clears the final timestamps`);
    }
    assert.equal(transition(base(), 'OPEN', now).status, 'OPEN');
  });

  it('pending / on hold pauses the SLA clock and resuming pushes the due dates out by the paused time', () => {
    const paused = transition(base(), 'PENDING', now);
    assert.equal(paused.sla.pausedAt?.getTime(), now.getTime());
    assert.equal(transition(paused, 'ON_HOLD', new Date(now.getTime() + MIN)).sla.pausedAt?.getTime(), now.getTime(), 'pending -> on hold keeps the original pause start');
    const resumed = transition(paused, 'IN_PROGRESS', new Date(now.getTime() + 2 * HOUR));
    assert.equal(resumed.sla.pausedAt, null);
    assert.equal(resumed.sla.pausedMs, 2 * HOUR);
    assert.equal(resumed.firstResponseDueAt!.getTime(), new Date('2030-01-01T12:00:00Z').getTime());
    assert.equal(resumed.resolutionDueAt!.getTime(), new Date('2030-01-02T12:00:00Z').getTime());
  });

  it('SLA evaluation: ok / at risk / breached / met / paused', () => {
    const created = new Date('2030-01-01T08:00:00Z');
    const input = (over: object) => ({ createdAt: created, status: 'OPEN', firstRespondedAt: null, resolvedAt: null, firstResponseDueAt: new Date('2030-01-01T10:00:00Z'), resolutionDueAt: new Date('2030-01-03T08:00:00Z'), pausedAt: null, ...over });
    assert.equal(evaluateSla(input({}), new Date('2030-01-01T08:30:00Z')).firstResponse.state, 'ok');
    assert.equal(evaluateSla(input({}), new Date('2030-01-01T09:45:00Z')).firstResponse.state, 'atRisk', 'less than 25% left');
    const late = evaluateSla(input({}), new Date('2030-01-01T10:00:01Z'));
    assert.equal(late.firstResponse.state, 'breached');
    assert.ok(late.breached);
    const met = evaluateSla(input({ firstRespondedAt: new Date('2030-01-01T09:00:00Z') }), new Date('2030-01-01T12:00:00Z'));
    assert.equal(met.firstResponse.state, 'met');
    assert.ok(!met.breached);
    const lateAnswer = evaluateSla(input({ firstRespondedAt: new Date('2030-01-01T11:00:00Z') }), new Date('2030-01-01T12:00:00Z'));
    assert.equal(lateAnswer.firstResponse.state, 'breached');
    assert.equal(lateAnswer.firstResponse.stopped, true);
    const paused = evaluateSla(input({ status: 'PENDING', pausedAt: new Date('2030-01-01T09:00:00Z') }), new Date('2030-01-05T00:00:00Z'));
    assert.equal(paused.firstResponse.state, 'paused', 'a paused clock does not run');
    assert.ok(!paused.breached);
    const noSla = evaluateSla(input({ firstResponseDueAt: null, resolutionDueAt: null }), new Date());
    assert.equal(noSla.firstResponse.state, 'none');
    const resolvedNoReply = evaluateSla(input({ status: 'RESOLVED', resolvedAt: new Date('2030-01-01T09:00:00Z') }), new Date('2030-01-09T00:00:00Z'));
    assert.equal(resolvedNoReply.firstResponse.state, 'met', 'resolving stops the first-response clock');
  });

  it('due dates: calendar minutes and business hours in the organization time zone', () => {
    const created = new Date('2030-01-01T00:00:00Z');
    const calendar = computeDueDates(created, { firstResponseMinutes: 90, resolutionMinutes: 1440, businessHoursOnly: false }, { ...DEFAULT_BUSINESS_HOURS, timezone: 'Asia/Dili' });
    assert.equal(calendar.firstResponseDueAt.getTime(), created.getTime() + 90 * MIN);
    assert.equal(calendar.resolutionDueAt.getTime(), created.getTime() + 24 * HOUR);

    const bh = { ...DEFAULT_BUSINESS_HOURS, timezone: 'Asia/Dili' }; // Mon-Fri 09:00-17:00, UTC+9
    // Friday 2030-01-04 16:00 Dili = 07:00 UTC; +120 working minutes = 60 today + 60 on Monday -> Monday 10:00 Dili = 01:00 UTC
    assert.equal(addBusinessMinutes(new Date('2030-01-04T07:00:00Z'), 120, bh).toISOString(), '2030-01-07T01:00:00.000Z');
    // Saturday 2030-01-05 12:00 Dili: the window opens Monday 09:00 Dili; +30 minutes -> Monday 09:30 Dili = 00:30 UTC
    assert.equal(addBusinessMinutes(new Date('2030-01-05T03:00:00Z'), 30, bh).toISOString(), '2030-01-07T00:30:00.000Z');
    // inside the window: plain addition
    assert.equal(addBusinessMinutes(new Date('2030-01-02T01:00:00Z'), 60, bh).toISOString(), '2030-01-02T02:00:00.000Z');
    // exactly one working day (480 min) from the opening time lands on the closing time
    assert.equal(addBusinessMinutes(new Date('2030-01-02T00:00:00Z'), 480, bh).toISOString(), '2030-01-02T08:00:00.000Z');
    // paused time is added on top
    const paused = computeDueDates(created, { firstResponseMinutes: 60, resolutionMinutes: 120, businessHoursOnly: false }, bh, 30 * MIN);
    assert.equal(paused.firstResponseDueAt.getTime(), created.getTime() + 90 * MIN);
  });
});

// ================================================================== markdown renderer (web) unit test

describe('markdown renderer is inert for hostile input', () => {
  let md: Md;
  before(async () => {
    // The renderer is dependency-free, erasable TypeScript shared with the web app; Node runs it directly.
    const file = resolve(process.cwd(), '../web/src/components/bo/support/markdown.ts');
    md = (await import(pathToFileURL(file).href)) as Md;
  });

  const walk = (blocks: unknown, visit: (n: { type: string; [k: string]: unknown }) => void) => {
    const go = (n: unknown) => {
      if (Array.isArray(n)) return n.forEach(go);
      if (n && typeof n === 'object') {
        const node = n as { type?: string; [k: string]: unknown };
        if (typeof node.type === 'string') visit(node as never);
        for (const v of Object.values(node)) if (v && typeof v === 'object') go(v);
      }
    };
    go(blocks);
  };

  it('never produces raw html nodes; script tags and event handlers stay text', () => {
    const src = '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n<a href="javascript:alert(1)" onclick="x()">x</a>\n\n<iframe src="//evil"></iframe>';
    const tree = md.parseMarkdown(src);
    walk(tree, (n) => assert.ok(['heading', 'paragraph', 'code', 'quote', 'list', 'hr', 'text', 'strong', 'em', 'link', 'image', 'br'].includes(n.type), `unexpected node ${n.type}`));
    const html = md.markdownToHtml(src);
    assert.ok(!/<script/i.test(html) && !/<img/i.test(html) && !/<iframe/i.test(html) && !/<a /i.test(html), html);
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(!/\s(onerror|onclick)=["']/i.test(html.replace(/&lt;[^&]*&gt;/g, '')), 'no handler attribute survives as an attribute');
  });

  it('refuses javascript:, data:, vbscript:, file: and obfuscated schemes in links and images', () => {
    const bad = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'file:///etc/passwd', '//evil.example/x', '\\\\evil\\x', '&#106;avascript:alert(1)', 'blob:https://x/y'];
    for (const url of bad) {
      assert.equal(md.safeUrl(url, 'link'), null, `link ${JSON.stringify(url)}`);
      assert.equal(md.safeUrl(url, 'image'), null, `image ${JSON.stringify(url)}`);
      const html = md.markdownToHtml(`[click](${url}) ![pic](${url})`);
      for (const m of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
        assert.ok(!/^\s*(javascript|data|vbscript|file|blob):/i.test(m[1]!) && !m[1]!.startsWith('//'), `unsafe target survived for ${JSON.stringify(url)}: ${html}`);
      }
    }
    assert.equal(md.safeUrl('https://example.com/a?b=1', 'link'), 'https://example.com/a?b=1');
    assert.equal(md.safeUrl('mailto:a@b.co', 'link'), 'mailto:a@b.co');
    assert.equal(md.safeUrl('mailto:a@b.co', 'image'), null);
    assert.equal(md.safeUrl('/app/support/kb', 'link'), '/app/support/kb');
    assert.equal(md.safeUrl('#section', 'link'), '#section');
  });

  it('escapes quotes and angle brackets in text, link targets and alt text; external links get rel=noopener', () => {
    const html = md.markdownToHtml('[a "quoted" <b>name</b>](https://example.com/?q="><script>alert(1)</script>) ![alt "x" <i>](https://example.com/i.png?"onerror="alert(1))');
    assert.ok(!/<script/i.test(html) && !/<b>/i.test(html) && !/<i>/i.test(html), html);
    assert.ok(!/"\s*onerror=/i.test(html), html);
    assert.match(html, /rel="noopener noreferrer nofollow"/);
    const code = md.markdownToHtml('`<img src=x onerror=alert(1)>`\n\n```html\n<script>alert(1)</script>\n```');
    assert.ok(!/<script/i.test(code) && !/<img/i.test(code));
  });

  it('renders ordinary markdown and stays fast on pathological input', () => {
    const html = md.markdownToHtml('# Title\n\nHello **bold** and *it* and `code`.\n\n- a\n- b\n  - nested\n\n1. one\n2. two\n\n> quote');
    for (const frag of ['<h1>Title</h1>', '<strong>bold</strong>', '<em>it</em>', '<code>code</code>', '<ul>', '<ol>', '<blockquote>']) assert.ok(html.includes(frag), frag);
    const started = Date.now();
    md.parseMarkdown('*a '.repeat(30_000) + '[' .repeat(20_000) + '`'.repeat(20_000) + '> '.repeat(5_000));
    md.parseMarkdown('- '.repeat(20_000) + '\n' + '  - x\n'.repeat(5_000));
    assert.ok(Date.now() - started < 5_000, 'parsing hostile documents stays bounded');
  });

  it('a heading-like line followed by a long run of blanks parses in linear time (no regex backtracking)', () => {
    const started = Date.now();
    md.parseMarkdown('a\n# a' + ' '.repeat(50_000) + 'x'); // quadratic with a lazy heading regex: ~7 s for this input
    md.parseMarkdown('a\n#\ta' + '\t'.repeat(50_000) + 'x');
    assert.ok(Date.now() - started < 1_500, `took ${Date.now() - started} ms`);
    assert.equal(md.markdownToHtml('## Title ##  \n\n# C# '), '<h2>Title</h2>\n<h1>C#</h1>', 'closing hashes and trailing blanks are still stripped');
  });

  it('editor toolbar: list, heading and quote formats keep the text before the caret and the selection', async () => {
    const { applyFormat } = (await import(pathToFileURL(resolve(process.cwd(), '../web/src/components/bo/support/markdown-format.ts')).href)) as {
      applyFormat(text: string, start: number, end: number, kind: string): { text: string; start: number; end: number };
    };
    // caret at the end of a line of text: the line is prefixed, never replaced by the placeholder
    assert.equal(applyFormat('Intro\nSome text', 15, 15, 'ul').text, 'Intro\n- Some text');
    // a selection in the middle of a line keeps the words in front of it
    assert.equal(applyFormat('hello world', 6, 11, 'heading').text, '## hello world');
    // caret in the middle of a line, with text after it
    assert.equal(applyFormat('abc def\nnext', 3, 3, 'quote').text, '> abc def\nnext');
    // several selected lines are numbered
    assert.equal(applyFormat('a\nb\nc', 0, 3, 'ol').text, '1. a\n2. b\nc');
    // an empty line gets the placeholder
    assert.equal(applyFormat('', 0, 0, 'ul').text, '- Item');
    assert.equal(applyFormat('x\n\ny', 2, 2, 'heading').text, 'x\n## Heading\ny');
    // wrap formats still wrap the selection
    assert.equal(applyFormat('make bold', 5, 9, 'bold').text, 'make **bold**');
  });

  it('refuses "/\\host" and "\\/host": browsers read a slash-backslash prefix as a protocol-relative URL', () => {
    for (const url of ['/\\evil.example/x', '\\/evil.example/x', '/\\/evil.example']) {
      assert.equal(md.safeUrl(url, 'link'), null, JSON.stringify(url));
      assert.equal(md.safeUrl(url, 'image'), null, JSON.stringify(url));
    }
    assert.equal(md.safeUrl('/app/support/kb', 'link'), '/app/support/kb');
  });
});

// ================================================================== API

describe('support API', () => {
  let A: TestOrg;
  let B: TestOrg;
  const jsonAuth = (s: Actor | Session) => ('session' in s ? s.session.auth : s.auth);

  const policy = (priority: string, first: number, resolution: number, extra: object = {}) => ({ name: `${priority} ${RUN}`, priority, firstResponseMinutes: first, resolutionMinutes: resolution, ...extra });
  const mkTicket = async (org: TestOrg, body: Record<string, unknown> = {}, as: Actor = org.agent) =>
    (await t.http.post('/api/support/tickets').set(jsonAuth(as)).send({ subject: `Ticket ${RUN} ${uid()}`, message: 'Customer says hello', contactId: org.client.contactId, priority: 'MEDIUM', ...body }).expect(201)).body;
  const patch = (org: TestOrg, id: string, body: object, as: Actor = org.agent) => t.http.patch(`/api/support/tickets/${id}`).set(jsonAuth(as)).send(body);

  before(async () => {
    [A, B] = await Promise.all([createOrg('supa'), createOrg('supb')]);
    for (const [p, f, r] of [['LOW', 600, 4000], ['MEDIUM', 240, 1440], ['HIGH', 60, 480], ['URGENT', 15, 120]] as const) {
      await t.http.post('/api/support/sla').set(A.owner.session.auth).send(policy(p, f, r)).expect(201);
    }
  });

  // ---------------------------------------------------------------- SLA policies

  describe('SLA policies', () => {
    it('lists one policy per priority, rejects duplicates, bad targets and non-managers', async () => {
      const list = await t.http.get('/api/support/sla').set(A.agent.session.auth).expect(200);
      assert.deepEqual(list.body.items.map((p: { priority: string }) => p.priority), ['URGENT', 'HIGH', 'MEDIUM', 'LOW']);
      assert.equal(list.body.businessHours.start, '09:00');
      assert.equal((await t.http.post('/api/support/sla').set(A.owner.session.auth).send(policy('HIGH', 10, 20)).expect(409)).body.code, 'SLA_PRIORITY_EXISTS');
      await t.http.post('/api/support/sla').set(B.owner.session.auth).send(policy('HIGH', 10, 20, { resolutionMinutes: 5 })).expect(400);
      await t.http.post('/api/support/sla').set(B.owner.session.auth).send(policy('HIGH', 0, 20)).expect(400);
      await t.http.post('/api/support/sla').set(A.agent.session.auth).send(policy('HIGH', 10, 20)).expect(403);
      await t.http.post('/api/support/sla').set(A.staff.session.auth).send(policy('HIGH', 10, 20)).expect(403);
      await t.http.get('/api/support/sla').set(A.staff.session.auth).expect(403);
    });

    it('updates and deletes policies inside the organization only', async () => {
      const mine = await t.http.post('/api/support/sla').set(B.owner.session.auth).send(policy('LOW', 100, 200)).expect(201);
      await t.http.patch(`/api/support/sla/${mine.body.id}`).set(A.owner.session.auth).send({ firstResponseMinutes: 5 }).expect(404);
      await t.http.patch(`/api/support/sla/${mine.body.id}`).set(B.owner.session.auth).send({ firstResponseMinutes: 300 }).expect(409); // would exceed resolution
      const ok = await t.http.patch(`/api/support/sla/${mine.body.id}`).set(B.owner.session.auth).send({ firstResponseMinutes: 50, businessHoursOnly: true }).expect(200);
      assert.equal(ok.body.businessHoursOnly, true);
      await t.http.delete(`/api/support/sla/${mine.body.id}`).set(A.owner.session.auth).expect(404);
      await t.http.delete(`/api/support/sla/${mine.body.id}`).set(B.owner.session.auth).expect(204);
    });
  });

  // ---------------------------------------------------------------- tickets: creation, numbering, SLA math

  describe('ticket creation and SLA due dates', () => {
    it('numbers tickets via the shared TICKET sequence and computes both due dates from the creation time', async () => {
      const tk = await mkTicket(A, { priority: 'HIGH' });
      assert.match(tk.number, /^TCK-\d+$/);
      assert.equal(tk.status, 'OPEN');
      const created = new Date(tk.createdAt).getTime();
      assert.equal(new Date(tk.firstResponseDueAt).getTime(), created + 60 * MIN);
      assert.equal(new Date(tk.resolutionDueAt).getTime(), created + 480 * MIN);
      assert.equal(tk.slaPolicy.priority, 'HIGH');
      assert.equal(tk.sla.firstResponse.state === 'ok' || tk.sla.firstResponse.state === 'atRisk', true);
      assert.equal(tk.messages.length, 1);
      assert.equal(tk.messages[0].authorType, 'CONTACT');
      const second = await mkTicket(A);
      assert.notEqual(second.number, tk.number);
    });

    it('recomputes due dates (from creation) when the priority changes and records the change', async () => {
      const tk = await mkTicket(A, { priority: 'LOW' });
      const created = new Date(tk.createdAt).getTime();
      assert.equal(new Date(tk.resolutionDueAt).getTime(), created + 4000 * MIN);
      const up = (await patch(A, tk.id, { priority: 'URGENT' }).expect(200)).body;
      assert.equal(up.priority, 'URGENT');
      assert.equal(new Date(up.firstResponseDueAt).getTime(), created + 15 * MIN);
      assert.equal(new Date(up.resolutionDueAt).getTime(), created + 120 * MIN);
      assert.equal(up.slaPolicy.priority, 'URGENT');
      const ev = up.messages.find((m: { event: { event: string } | null }) => m.event?.event === 'priority');
      assert.deepEqual([ev.event.from, ev.event.to, ev.isInternal, ev.authorType], ['LOW', 'URGENT', true, 'SYSTEM']);
      const down = (await patch(A, tk.id, { priority: 'MEDIUM' }).expect(200)).body;
      assert.equal(new Date(down.resolutionDueAt).getTime(), created + 1440 * MIN);
    });

    it('priority change re-judges a breach: a longer target clears it, a shorter one raises it', async () => {
      const tk = await mkTicket(A, { priority: 'MEDIUM' });
      await t.prisma.ticket.update({ where: { id: tk.id }, data: { createdAt: new Date(Date.now() - 100 * MIN) } }); // 100 min old
      const hi = (await patch(A, tk.id, { priority: 'HIGH' }).expect(200)).body; // 60 min first response -> overdue
      assert.equal(hi.sla.breached, true);
      assert.equal(hi.slaBreached, true);
      const low = (await patch(A, tk.id, { priority: 'LOW' }).expect(200)).body; // 600 min -> fine again
      assert.equal(low.sla.breached, false);
      assert.equal((await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id } })).slaBreached, false);
    });

    it('no active policy for a priority means no targets; validation and reference checks fail cleanly', async () => {
      const bare = await mkTicket(B, { priority: 'URGENT' }, B.owner);
      assert.equal(bare.firstResponseDueAt, null);
      assert.equal(bare.slaPolicy, null);
      assert.equal(bare.sla.firstResponse.state, 'none');
      await t.http.post('/api/support/tickets').set(A.agent.session.auth).send({ subject: 'No requester at all', message: 'x' }).expect(400);
      await t.http.post('/api/support/tickets').set(A.agent.session.auth).send({ subject: 'ab', requesterEmail: 'a@b.co' }).expect(400);
      await t.http.post('/api/support/tickets').set(A.agent.session.auth).send({ subject: 'Bad contact', contactId: B.client.contactId }).expect(404);
      await t.http.post('/api/support/tickets').set(A.agent.session.auth).send({ subject: 'Bad invoice link', contactId: A.client.contactId, relatedInvoiceId: 'nope' }).expect(404);
      await t.http.post('/api/support/tickets').set(A.agent.session.auth).send({ subject: 'Bad assignee', contactId: A.client.contactId, assigneeId: A.client.userId }).expect(400);
      const byEmail = await t.http.post('/api/support/tickets').set(A.agent.session.auth).send({ subject: `By email ${RUN}`, requesterEmail: 'walkin@example.test', requesterName: 'Walk In', source: 'PHONE', tags: ['vip', 'vip', 'phone'] }).expect(201);
      assert.deepEqual(byEmail.body.tags, ['vip', 'phone']);
      assert.equal(byEmail.body.contact, null);
    });
  });

  // ---------------------------------------------------------------- status timestamps

  describe('status changes keep the timestamps consistent', () => {
    it('resolved / closed / reopened set and clear resolvedAt and closedAt on the server', async () => {
      const tk = await mkTicket(A);
      assert.deepEqual([tk.resolvedAt, tk.closedAt], [null, null]);
      const r = (await patch(A, tk.id, { status: 'RESOLVED' }).expect(200)).body;
      assert.ok(r.resolvedAt);
      assert.equal(r.closedAt, null);
      const c = (await patch(A, tk.id, { status: 'CLOSED' }).expect(200)).body;
      assert.equal(c.resolvedAt, r.resolvedAt, 'the first resolution time is kept');
      assert.ok(c.closedAt);
      const o = (await patch(A, tk.id, { status: 'IN_PROGRESS' }).expect(200)).body;
      assert.deepEqual([o.resolvedAt, o.closedAt], [null, null]);
      const direct = await mkTicket(A);
      const closed = (await patch(A, direct.id, { status: 'CLOSED' }).expect(200)).body;
      assert.ok(closed.resolvedAt && closed.closedAt);
      assert.ok(closed.messages.some((m: { event: { event: string; to?: string } | null }) => m.event?.event === 'status' && m.event.to === 'CLOSED'));
      await patch(A, tk.id, { status: 'NOPE' }).expect(400);
    });

    it('pending pauses the SLA clock and resuming extends the due dates by the paused time', async () => {
      const tk = await mkTicket(A, { priority: 'HIGH' });
      const pending = (await patch(A, tk.id, { status: 'PENDING' }).expect(200)).body;
      assert.equal(pending.sla.paused, true);
      assert.equal(pending.sla.firstResponse.state, 'paused');
      // pretend the ticket has been waiting for the customer for 3 hours
      const row = await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id } });
      const cf = row.customFields as { _sla: { pausedAt: string; pausedMs: number } };
      await t.prisma.ticket.update({ where: { id: tk.id }, data: { customFields: { ...cf, _sla: { ...cf._sla, pausedAt: new Date(Date.now() - 3 * HOUR).toISOString() } } } });
      const resumed = (await patch(A, tk.id, { status: 'IN_PROGRESS' }).expect(200)).body;
      assert.equal(resumed.sla.paused, false);
      const shiftFirst = new Date(resumed.firstResponseDueAt).getTime() - new Date(tk.firstResponseDueAt).getTime();
      const shiftRes = new Date(resumed.resolutionDueAt).getTime() - new Date(tk.resolutionDueAt).getTime();
      assert.ok(Math.abs(shiftFirst - 3 * HOUR) < 10_000, `first response shifted by ${shiftFirst}`);
      assert.ok(Math.abs(shiftRes - 3 * HOUR) < 10_000);
      // the accumulated pause survives a later priority change
      const re = (await patch(A, tk.id, { priority: 'URGENT' }).expect(200)).body;
      const expected = new Date(tk.createdAt).getTime() + 15 * MIN + 3 * HOUR;
      assert.ok(Math.abs(new Date(re.firstResponseDueAt).getTime() - expected) < 10_000);
    });

    it('breach flag: computed on read, persisted by the sweep, and kept when the late answer arrives', async () => {
      const tk = await mkTicket(A, { priority: 'HIGH' });
      await t.prisma.ticket.update({ where: { id: tk.id }, data: { firstResponseDueAt: new Date(Date.now() - HOUR) } });
      const view = (await t.http.get(`/api/support/tickets/${tk.id}`).set(A.agent.session.auth).expect(200)).body;
      assert.equal(view.sla.breached, true, 'breach is visible on read before any job ran');
      assert.equal(view.sla.firstResponse.state, 'breached');
      const sweep = (await t.http.post('/api/support/sla/sweep').set(A.owner.session.auth).expect(200)).body;
      assert.ok(sweep.flagged >= 0);
      assert.equal((await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id } })).slaBreached, true);
      const breachedList = (await t.http.get('/api/support/tickets?sla=breached&pageSize=100').set(A.agent.session.auth).expect(200)).body;
      assert.ok(breachedList.items.some((x: { id: string }) => x.id === tk.id));
      const answered = (await t.http.post(`/api/support/tickets/${tk.id}/messages`).set(A.agent.session.auth).send({ body: 'Sorry for the wait' }).expect(201)).body;
      assert.equal(answered.ticket.sla.firstResponse.stopped, true);
      assert.equal(answered.ticket.sla.breached, true, 'a late first response stays a breach');
      await t.http.post('/api/support/sla/sweep').set(A.agent.session.auth).expect(403);
    });

    it('tickets created without targets (Client Hub) get the policy of their priority when first read', async () => {
      const hub = (await t.http.post('/api/client-hub/tickets').set(A.client.session.auth).send({ subject: `Hub ticket ${RUN}`, message: 'Please help me', priority: 'HIGH' }).expect(201)).body;
      const raw = await t.prisma.ticket.findUniqueOrThrow({ where: { id: hub.id } });
      assert.equal(raw.slaPolicyId, null);
      const view = (await t.http.get(`/api/support/tickets/${hub.id}`).set(A.agent.session.auth).expect(200)).body;
      assert.ok(view.slaPolicy);
      assert.equal(new Date(view.firstResponseDueAt).getTime(), new Date(view.createdAt).getTime() + 60 * MIN);
      assert.equal(view.contact.id, A.client.contactId);
    });
  });

  // ---------------------------------------------------------------- messages, e-mail and customer visibility

  describe('conversation, e-mail and the Client Hub', () => {
    let tk: { id: string; number: string };
    const SECRET = `internal-secret-${RUN}`;

    before(async () => {
      tk = await mkTicket(A, { priority: 'MEDIUM', subject: `Conversation ${RUN}` });
    });

    it('an internal note never counts as the first response and is never e-mailed', async () => {
      const note = (await t.http.post(`/api/support/tickets/${tk.id}/messages`).set(A.agent.session.auth).send({ body: SECRET, isInternal: true }).expect(201)).body;
      assert.equal(note.emailed, false);
      assert.equal(note.isInternal, true);
      const row = await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id } });
      assert.equal(row.firstRespondedAt, null);
      assert.equal(await t.prisma.emailLog.count({ where: { entityType: 'Ticket', entityId: tk.id } }), 0);
    });

    it('a public reply sets firstRespondedAt once and queues an e-mail to the requester', async () => {
      const r1 = (await t.http.post(`/api/support/tickets/${tk.id}/messages`).set(A.agent.session.auth).send({ body: 'We are looking into it' }).expect(201)).body;
      assert.equal(r1.emailed, true);
      const first = (await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id } })).firstRespondedAt;
      assert.ok(first);
      await t.http.post(`/api/support/tickets/${tk.id}/messages`).set(A.owner.session.auth).send({ body: 'Second public reply' }).expect(201);
      assert.equal((await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id } })).firstRespondedAt?.getTime(), first.getTime(), 'only the first public reply counts');
      const logs = await t.prisma.emailLog.findMany({ where: { entityType: 'Ticket', entityId: tk.id } });
      assert.equal(logs.length, 2);
      assert.ok(logs.every((l) => l.toEmail === A.client.email && l.subject.includes(tk.number)));
      const msgs = (await t.http.get(`/api/support/tickets/${tk.id}`).set(A.agent.session.auth).expect(200)).body.messages;
      assert.ok(msgs.find((m: { body: string }) => m.body === 'We are looking into it').emailLogId);
    });

    it('the Client Hub shows public messages only: internal notes and system events never leak', async () => {
      const view = (await t.http.get(`/api/client-hub/tickets/${tk.id}`).set(A.client.session.auth).expect(200)).body;
      const raw = JSON.stringify(view);
      assert.ok(!raw.includes(SECRET), 'internal note text must not appear');
      assert.ok(!/isInternal|authorUserId|organizationId|assigneeId|customFields|slaBreached/.test(raw), 'no internal fields are exposed');
      assert.deepEqual(view.messages.map((m: { body: string }) => m.body), ['Customer says hello', 'We are looking into it', 'Second public reply']);
      assert.deepEqual(view.messages.map((m: { fromCustomer: boolean }) => m.fromCustomer), [true, false, false]);
      // status/priority changes create internal SYSTEM events: still invisible to the customer
      await patch(A, tk.id, { priority: 'HIGH' }).expect(200);
      await t.http.post(`/api/support/tickets/${tk.id}/messages`).set(A.agent.session.auth).send({ body: `${SECRET}-2`, isInternal: true }).expect(201);
      const again = JSON.stringify((await t.http.get(`/api/client-hub/tickets/${tk.id}`).set(A.client.session.auth).expect(200)).body);
      assert.ok(!again.includes(SECRET) && !again.includes('"event"'));
      const list = JSON.stringify((await t.http.get('/api/client-hub/tickets').set(A.client.session.auth).expect(200)).body);
      assert.ok(!list.includes(SECRET));
    });

    it('a customer reply is appended and reopens a resolved ticket (and clears resolvedAt)', async () => {
      await patch(A, tk.id, { status: 'RESOLVED' }).expect(200);
      assert.ok((await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id } })).resolvedAt);
      const res = (await t.http.post(`/api/client-hub/tickets/${tk.id}/messages`).set(A.client.session.auth).send({ body: 'It is still broken' }).expect(201)).body;
      assert.equal(res.reopened, true);
      assert.equal(res.status, 'OPEN');
      const row = await t.prisma.ticket.findUniqueOrThrow({ where: { id: tk.id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
      assert.equal(row.status, 'OPEN');
      assert.equal(row.resolvedAt, null);
      const last = row.messages.filter((m) => m.authorType === 'CONTACT').at(-1)!;
      assert.deepEqual([last.body, last.isInternal, last.channel], ['It is still broken', false, 'PORTAL']);
      // the agent sees it, with the reopening recorded as an event
      const agentView = (await t.http.get(`/api/support/tickets/${tk.id}`).set(A.agent.session.auth).expect(200)).body;
      assert.ok(agentView.messages.some((m: { body: string; authorType: string }) => m.body === 'It is still broken' && m.authorType === 'CONTACT'));
      assert.ok(agentView.messages.some((m: { event: { event: string; by?: string } | null }) => m.event?.event === 'status' && m.event.by === 'customer'));
    });

    it('a reply on a pending ticket moves it back to open and resumes the SLA clock; closed tickets refuse replies', async () => {
      const p = await mkTicket(A, { priority: 'HIGH' });
      await patch(A, p.id, { status: 'PENDING' }).expect(200);
      const r = (await t.http.post(`/api/client-hub/tickets/${p.id}/messages`).set(A.client.session.auth).send({ body: 'Here is the info you asked for' }).expect(201)).body;
      assert.equal(r.reopened, true);
      const row = await t.prisma.ticket.findUniqueOrThrow({ where: { id: p.id } });
      assert.equal(row.status, 'OPEN');
      assert.equal((row.customFields as { _sla: { pausedAt: string | null } })._sla.pausedAt, null);
      await patch(A, p.id, { status: 'CLOSED' }).expect(200);
      assert.equal((await t.http.post(`/api/client-hub/tickets/${p.id}/messages`).set(A.client.session.auth).send({ body: 'one more thing' }).expect(409)).body.code, 'TICKET_CLOSED');
      assert.equal((await t.http.post(`/api/support/tickets/${p.id}/messages`).set(A.agent.session.auth).send({ body: 'public reply' }).expect(409)).body.code, 'TICKET_CLOSED');
      await t.http.post(`/api/support/tickets/${p.id}/messages`).set(A.agent.session.auth).send({ body: 'post-mortem note', isInternal: true }).expect(201);
    });

    it('CSAT rating: only for resolved tickets, 1-5, shown to the agent', async () => {
      const r = await mkTicket(A);
      await t.http.post(`/api/client-hub/tickets/${r.id}/rating`).set(A.client.session.auth).send({ rating: 5 }).expect(409);
      await patch(A, r.id, { status: 'RESOLVED' }).expect(200);
      await t.http.post(`/api/client-hub/tickets/${r.id}/rating`).set(A.client.session.auth).send({ rating: 6 }).expect(400);
      await t.http.post(`/api/client-hub/tickets/${r.id}/rating`).set(A.client.session.auth).send({ rating: 4 }).expect(200);
      assert.equal((await t.http.get(`/api/support/tickets/${r.id}`).set(A.agent.session.auth).expect(200)).body.satisfactionRating, 4);
    });

    it('status can be set together with a reply (needs ticket:update)', async () => {
      const x = await mkTicket(A);
      const done = (await t.http.post(`/api/support/tickets/${x.id}/messages`).set(A.agent.session.auth).send({ body: 'Fixed, closing this', status: 'RESOLVED' }).expect(201)).body;
      assert.equal(done.ticket.status, 'RESOLVED');
      assert.ok(done.ticket.resolvedAt);
      await t.http.post(`/api/support/tickets/${x.id}/messages`).set(A.staff.session.auth).send({ body: 'staff tries to resolve', status: 'CLOSED' }).expect(403);
    });
  });

  // ---------------------------------------------------------------- permissions, assignment, isolation

  describe('permissions and tenant isolation', () => {
    it('STAFF can read, create and reply; SUPPORT_AGENT can also update and assign; only owners delete; customers have no back-office access', async () => {
      const tk = await mkTicket(A, {}, A.staff);
      await t.http.get(`/api/support/tickets/${tk.id}`).set(A.staff.session.auth).expect(200);
      await t.http.post(`/api/support/tickets/${tk.id}/messages`).set(A.staff.session.auth).send({ body: 'staff note', isInternal: true }).expect(201);
      await patch(A, tk.id, { priority: 'LOW' }, A.staff).expect(403);
      await t.http.post(`/api/support/tickets/${tk.id}/assign`).set(A.staff.session.auth).send({ assigneeId: A.agent.userId }).expect(403);
      await t.http.post('/api/support/tickets').set(A.staff.session.auth).send({ subject: 'Staff assigns on create', contactId: A.client.contactId, assigneeId: A.agent.userId }).expect(403);
      const assigned = (await t.http.post(`/api/support/tickets/${tk.id}/assign`).set(A.agent.session.auth).send({ assigneeId: A.agent.userId }).expect(200)).body;
      assert.equal(assigned.assignee.id, A.agent.userId);
      assert.ok(assigned.messages.some((m: { event: { event: string } | null }) => m.event?.event === 'assignee'));
      assert.equal((await t.http.post(`/api/support/tickets/${tk.id}/assign`).set(A.agent.session.auth).send({ assigneeId: A.client.userId }).expect(400)).body.code, 'INVALID_ASSIGNEE');
      assert.equal((await t.http.post(`/api/support/tickets/${tk.id}/assign`).set(A.agent.session.auth).send({ assigneeId: B.agent.userId }).expect(400)).body.code, 'INVALID_ASSIGNEE');
      const unassigned = (await t.http.post(`/api/support/tickets/${tk.id}/assign`).set(A.agent.session.auth).send({ assigneeId: null }).expect(200)).body;
      assert.equal(unassigned.assignee, null);
      await t.http.delete(`/api/support/tickets/${tk.id}`).set(A.agent.session.auth).expect(403);
      await t.http.delete(`/api/support/tickets/${tk.id}`).set(A.owner.session.auth).expect(204);
      await t.http.get(`/api/support/tickets/${tk.id}`).set(A.owner.session.auth).expect(404);
      await t.http.get('/api/support/tickets').set(A.client.session.auth).expect(403);
      await t.http.post('/api/support/tickets').set(A.client.session.auth).send({ subject: 'nope nope', requesterEmail: 'a@b.co' }).expect(403);
      await t.http.get('/api/support/tickets').expect(401);
    });

    it('the list filters by status, priority, assignee (mine / unassigned), customer and search', async () => {
      const mine = await mkTicket(A, { priority: 'URGENT', subject: `Findme ${RUN}` });
      await t.http.post(`/api/support/tickets/${mine.id}/assign`).set(A.agent.session.auth).send({ assigneeId: A.agent.userId }).expect(200);
      const list = async (q: string, as: Actor = A.agent) => (await t.http.get(`/api/support/tickets?pageSize=100&${q}`).set(as.session.auth).expect(200)).body;
      assert.ok((await list('assignee=mine')).items.some((x: { id: string }) => x.id === mine.id));
      assert.ok(!(await list('assignee=mine', A.owner)).items.some((x: { id: string }) => x.id === mine.id));
      assert.ok(!(await list('assignee=unassigned')).items.some((x: { id: string }) => x.id === mine.id));
      assert.ok((await list(`priority=URGENT&status=active&q=Findme+${RUN}`)).items.some((x: { id: string }) => x.id === mine.id));
      assert.ok((await list(`contactId=${A.client.contactId}&q=${mine.number}`)).items.length === 1);
      assert.equal((await list('q=no-such-ticket-' + RUN)).items.length, 0);
      assert.ok((await list(`assignee=${A.agent.userId}&sort=priority:desc`)).meta.total >= 1);
      await t.http.get('/api/support/tickets?sort=password:asc').set(A.agent.session.auth).expect(400);
      const stats = (await t.http.get('/api/support/tickets/stats').set(A.agent.session.auth).expect(200)).body;
      assert.ok(stats.open >= 1 && stats.mine >= 1);
    });

    it('a second organization cannot see or touch the tickets, messages, policies or lookups of the first', async () => {
      const tk = await mkTicket(A);
      const foreign = B.owner.session.auth;
      await t.http.get(`/api/support/tickets/${tk.id}`).set(foreign).expect(404);
      await t.http.patch(`/api/support/tickets/${tk.id}`).set(foreign).send({ priority: 'LOW' }).expect(404);
      await t.http.post(`/api/support/tickets/${tk.id}/messages`).set(foreign).send({ body: 'intruder' }).expect(404);
      await t.http.post(`/api/support/tickets/${tk.id}/assign`).set(foreign).send({ assigneeId: null }).expect(404);
      await t.http.delete(`/api/support/tickets/${tk.id}`).set(foreign).expect(404);
      const list = (await t.http.get('/api/support/tickets?pageSize=100').set(foreign).expect(200)).body;
      assert.ok(!list.items.some((x: { id: string }) => x.id === tk.id));
      const look = (await t.http.get('/api/support/lookups').set(foreign).expect(200)).body;
      assert.ok(!look.agents.some((a: { id: string }) => a.id === A.agent.userId));
      // hub: a customer of another org (or another customer of the same org) cannot reach the ticket
      await t.http.get(`/api/client-hub/tickets/${tk.id}`).set(B.client.session.auth).expect(404);
      await t.http.post(`/api/client-hub/tickets/${tk.id}/messages`).set(B.client.session.auth).send({ body: 'intruder' }).expect(404);
      const other = await t.prisma.user.create({ data: { email: `other-${uid()}@example.test`, name: 'Other customer', passwordHash: await passwordHash() } });
      userIds.push(other.id);
      await t.prisma.membership.create({ data: { userId: other.id, organizationId: A.orgId, roleId: await roleId('CLIENT'), status: 'ACTIVE' } });
      const otherContact = await t.prisma.contact.create({ data: { organizationId: A.orgId, name: `Other ${RUN}`, isCustomer: true } });
      await t.prisma.portalAccess.create({ data: { organizationId: A.orgId, contactId: otherContact.id, userId: other.id } });
      const otherSession = await login(t, (await t.prisma.user.findUniqueOrThrow({ where: { id: other.id } })).email, PASSWORD, A.slug);
      await t.http.get(`/api/client-hub/tickets/${tk.id}`).set(otherSession.auth).expect(404);
      await t.http.post(`/api/client-hub/tickets/${tk.id}/rating`).set(otherSession.auth).send({ rating: 1 }).expect(404);
      // staff accounts have no customer scope on the hub
      await t.http.get(`/api/client-hub/tickets/${tk.id}`).set(A.owner.session.auth).expect(403);
    });
  });

  // ---------------------------------------------------------------- departments + canned replies

  describe('departments and canned replies', () => {
    it('departments: CRUD, members must be able to work tickets, names unique, in-use departments cannot be deleted', async () => {
      const dep = (await t.http.post('/api/support/departments').set(A.owner.session.auth).send({ name: `Billing ${RUN}`, email: 'billing@example.test', memberIds: [A.agent.userId] }).expect(201)).body;
      assert.deepEqual(dep.members.map((m: { id: string }) => m.id), [A.agent.userId]);
      assert.equal((await t.http.post('/api/support/departments').set(A.owner.session.auth).send({ name: `billing ${RUN}` }).expect(409)).body.code, 'DEPARTMENT_EXISTS');
      assert.equal((await t.http.post('/api/support/departments').set(A.owner.session.auth).send({ name: `Bad ${RUN}`, memberIds: [A.client.userId] }).expect(400)).body.code, 'INVALID_MEMBER');
      await t.http.post('/api/support/departments').set(A.agent.session.auth).send({ name: `Nope ${RUN}` }).expect(403);
      await t.http.get('/api/support/departments').set(A.agent.session.auth).expect(200);
      await t.http.patch(`/api/support/departments/${dep.id}`).set(B.owner.session.auth).send({ name: 'Hijack' }).expect(404);

      // auto-assign picks the department member; the lookups list it
      const auto = await mkTicket(A, { departmentId: dep.id, autoAssign: true });
      assert.equal(auto.assignee.id, A.agent.userId);
      assert.equal(auto.department.id, dep.id);
      assert.ok((await t.http.get('/api/support/lookups').set(A.staff.session.auth).expect(200)).body.departments.some((d: { id: string }) => d.id === dep.id));
      const moved = (await patch(A, auto.id, { departmentId: null }).expect(200)).body;
      assert.equal(moved.department, null);
      await patch(A, auto.id, { departmentId: dep.id }).expect(200);
      assert.equal((await t.http.delete(`/api/support/departments/${dep.id}`).set(A.owner.session.auth).expect(409)).body.code, 'DEPARTMENT_IN_USE');
      const empty = (await t.http.post('/api/support/departments').set(A.owner.session.auth).send({ name: `Empty ${RUN}` }).expect(201)).body;
      await t.http.patch(`/api/support/departments/${empty.id}`).set(A.owner.session.auth).send({ isActive: false, memberIds: [] }).expect(200);
      await t.http.delete(`/api/support/departments/${empty.id}`).set(A.owner.session.auth).expect(204);
      await t.http.post('/api/support/tickets').set(A.agent.session.auth).send({ subject: 'Inactive dept', contactId: A.client.contactId, departmentId: empty.id }).expect(404);
    });

    it('{{date.today}} is the calendar date in the organization time zone, not in UTC', async () => {
      const today = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const original = (await t.prisma.organization.findUniqueOrThrow({ where: { id: A.orgId }, select: { timezone: true } })).timezone;
      try {
        // UTC+14 and UTC-11 can never both share the UTC date: one of them exposes a UTC-based implementation.
        for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
          await t.prisma.organization.update({ where: { id: A.orgId }, data: { timezone: tz } });
          const before = today(tz);
          const res = (await t.http.post('/api/support/canned-replies/render').set(A.agent.session.auth).send({ body: 'Today is {{date.today}}' }).expect(200)).body;
          const after = today(tz);
          assert.ok(res.body === `Today is ${before}` || res.body === `Today is ${after}`, `${tz}: ${res.body} (expected ${before})`);
        }
      } finally {
        await t.prisma.organization.update({ where: { id: A.orgId }, data: { timezone: original } });
      }
    });

    it('canned replies: unique shortcut, private replies stay private, variables are filled from the ticket and unknown ones kept', async () => {
      const make = (b: object, as = A.owner) => t.http.post('/api/support/canned-replies').set(as.session.auth).send(b);
      const shortcut = `refund${uid()}`;
      const cr = (await make({ title: `Refund ${RUN}`, shortcut, body: 'Hi {{contact.name}}, regarding {{ticket.number}} ({{ticket.subject}}): {{unknown.thing}}. -- {{agent.name}}, {{org.name}}' }).expect(201)).body;
      assert.equal(cr.shortcut, `/${shortcut}`);
      assert.equal((await make({ title: 'dup', shortcut: `/${shortcut.toUpperCase()}`, body: 'x' }).expect(409)).body.code, 'SHORTCUT_EXISTS');
      await make({ title: 'bad', shortcut: 'has space', body: 'x' }).expect(400);
      await make({ title: 'no rights', body: 'x' }, A.agent).expect(403);

      const tk = await mkTicket(A, { subject: `Order ${RUN}` });
      const view = (await t.http.post('/api/support/canned-replies/render').set(A.agent.session.auth).send({ id: cr.id, ticketId: tk.id }).expect(200)).body;
      assert.ok(view.body.includes(`Hi Customer ${RUN} supa`));
      assert.ok(view.body.includes(tk.number) && view.body.includes(`Order ${RUN}`));
      assert.ok(view.body.includes(`agent ${RUN}`) && view.body.includes(`supa Co ${RUN}`));
      assert.ok(view.body.includes('{{unknown.thing}}'));
      assert.deepEqual(view.unknown, ['unknown.thing']);
      const draft = (await t.http.post('/api/support/canned-replies/render').set(A.agent.session.auth).send({ body: 'Hello {{contact.name}}' }).expect(200)).body;
      assert.equal(draft.sample, true);
      await t.http.post('/api/support/canned-replies/render').set(A.agent.session.auth).send({ id: cr.id, ticketId: (await mkTicket(B, {}, B.owner)).id }).expect(404);
      await t.http.post('/api/support/canned-replies/render').set(B.owner.session.auth).send({ id: cr.id }).expect(404);

      const priv = (await make({ title: `Private ${RUN}`, body: 'secret macro', isShared: false }).expect(201)).body;
      const ownerList = (await t.http.get(`/api/support/canned-replies?q=${RUN}&pageSize=100`).set(A.owner.session.auth).expect(200)).body;
      const agentList = (await t.http.get(`/api/support/canned-replies?q=${RUN}&pageSize=100`).set(A.agent.session.auth).expect(200)).body;
      assert.ok(ownerList.items.some((x: { id: string }) => x.id === priv.id));
      assert.ok(!agentList.items.some((x: { id: string }) => x.id === priv.id), 'private replies are invisible to other agents');
      assert.ok(agentList.items.some((x: { id: string }) => x.id === cr.id));
      await t.http.patch(`/api/support/canned-replies/${priv.id}`).set(A.agent.session.auth).send({ title: 'x' }).expect(403); // agents cannot manage
      await t.http.delete(`/api/support/canned-replies/${cr.id}`).set(B.owner.session.auth).expect(404);
      await t.http.delete(`/api/support/canned-replies/${cr.id}`).set(A.owner.session.auth).expect(204);
    });
  });

  // ---------------------------------------------------------------- knowledge base

  describe('knowledge base', () => {
    const art = (org: TestOrg, body: object, as: Actor = org.agent) => t.http.post('/api/support/kb/articles').set(as.session.auth).send(body);

    it('categories: slug unique per organization, ordering, cycles refused, deletion guarded', async () => {
      const a = (await t.http.post('/api/support/kb/categories').set(A.agent.session.auth).send({ name: `Billing ${RUN}`, slug: `billing-${RUN}` }).expect(201)).body;
      assert.equal((await t.http.post('/api/support/kb/categories').set(A.agent.session.auth).send({ name: 'Other', slug: `billing-${RUN}` }).expect(409)).body.code, 'SLUG_EXISTS');
      await t.http.post('/api/support/kb/categories').set(B.agent.session.auth).send({ name: 'Billing in B', slug: `billing-${RUN}` }).expect(201); // another org may reuse it
      const auto = (await t.http.post('/api/support/kb/categories').set(A.agent.session.auth).send({ name: `Spëcial Çategory ${RUN}`, parentId: a.id }).expect(201)).body;
      assert.match(auto.slug, /^special-category-/);
      const child = auto;
      await t.http.patch(`/api/support/kb/categories/${a.id}`).set(A.agent.session.auth).send({ parentId: child.id }).expect(400); // cycle
      const reordered = (await t.http.post('/api/support/kb/categories/reorder').set(A.agent.session.auth).send({ ids: [child.id, a.id] }).expect(200)).body;
      const pos = (id: string) => reordered.findIndex((c: { id: string }) => c.id === id);
      assert.ok(pos(child.id) < pos(a.id));
      await t.http.post('/api/support/kb/categories/reorder').set(B.agent.session.auth).send({ ids: [a.id] }).expect(404);
      await t.http.delete(`/api/support/kb/categories/${a.id}`).set(A.owner.session.auth).expect(409); // has a child
      await t.http.delete(`/api/support/kb/categories/${a.id}`).set(A.agent.session.auth).expect(403); // no delete permission
      await t.http.delete(`/api/support/kb/categories/${child.id}`).set(A.owner.session.auth).expect(204);
      await t.http.delete(`/api/support/kb/categories/${a.id}`).set(A.owner.session.auth).expect(204);
    });

    it('articles: slug uniqueness per organization and language, permissions, translations, counters', async () => {
      const slug = `reset-password-${RUN}`;
      const a = (await art(A, { title: 'Reset your password', slug, body: '## Steps\n\n1. Click **Forgot password**' }).expect(201)).body;
      assert.equal(a.status, 'DRAFT');
      assert.equal(a.authorId, A.agent.userId);
      assert.equal((await art(A, { title: 'Again', slug }).expect(409)).body.code, 'SLUG_EXISTS');
      const auto = (await art(A, { title: 'Reset your password', body: 'x' }).expect(201)).body;
      assert.equal(auto.slug, 'reset-your-password');
      const auto2 = (await art(A, { title: 'Reset your password', body: 'x' }).expect(201)).body;
      assert.equal(auto2.slug, 'reset-your-password-2');
      await art(B, { title: 'Reset', slug, body: 'x' }, B.agent).expect(201); // same slug in another organization
      await art(A, { title: 'Bad slug', slug: 'Not A Slug' }).expect(400);
      await art(A, { title: 'Staff cannot', body: 'x' }, A.staff).expect(403);
      await t.http.get('/api/support/kb/articles').set(A.staff.session.auth).expect(200);
      await t.http.get(`/api/support/kb/articles/${a.id}`).set(B.owner.session.auth).expect(404);

      // translation: same slug allowed in another language, one version per language
      const pt = (await art(A, { title: 'Repor a palavra-passe', locale: 'pt', translationOfId: a.id, body: 'Passos' }).expect(201)).body;
      assert.equal(pt.slug, slug);
      assert.equal(pt.locale, 'pt');
      assert.ok(pt.translationGroupId);
      assert.equal((await art(A, { title: 'Again pt', locale: 'pt', translationOfId: a.id }).expect(409)).body.code, 'TRANSLATION_EXISTS');
      assert.equal((await art(A, { title: 'Clash', locale: 'pt', slug }).expect(409)).body.code, 'SLUG_EXISTS');
      const detail = (await t.http.get(`/api/support/kb/articles/${a.id}`).set(A.agent.session.auth).expect(200)).body;
      assert.deepEqual(detail.translations.map((x: { locale: string }) => x.locale), ['pt']);
      await t.http.patch(`/api/support/kb/articles/${pt.id}`).set(A.agent.session.auth).send({ locale: 'en' }).expect(409);

      // draft -> published needs kb_article:publish (agents have it); filters and search
      const pub = (await t.http.patch(`/api/support/kb/articles/${a.id}`).set(A.agent.session.auth).send({ status: 'PUBLISHED', tags: ['Password', 'password', 'login'] }).expect(200)).body;
      assert.ok(pub.publishedAt);
      assert.deepEqual(pub.tags, ['password', 'login']);
      const found = (await t.http.get(`/api/support/kb/articles?q=Forgot&status=PUBLISHED&locale=en&pageSize=100`).set(A.staff.session.auth).expect(200)).body;
      assert.ok(found.items.some((x: { id: string }) => x.id === a.id));
      assert.ok(!found.items.some((x: { id: string }) => x.id === pt.id));

      // counters
      await t.http.post(`/api/support/kb/articles/${a.id}/view`).set(A.staff.session.auth).send({}).expect(200);
      const fb = (await t.http.post(`/api/support/kb/articles/${a.id}/feedback`).set(A.staff.session.auth).send({ helpful: true }).expect(200)).body;
      assert.equal(fb.helpfulYes, 1);
      assert.equal((await t.http.post(`/api/support/kb/articles/${a.id}/feedback`).set(A.staff.session.auth).send({ helpful: false }).expect(200)).body.helpfulNo, 1);
      assert.equal((await t.prisma.kbArticle.findUniqueOrThrow({ where: { id: a.id } })).viewCount, 1);
      await t.http.post(`/api/support/kb/articles/${a.id}/view`).set(B.owner.session.auth).send({}).expect(404);

      await t.http.delete(`/api/support/kb/articles/${auto2.id}`).set(A.agent.session.auth).expect(403);
      await t.http.delete(`/api/support/kb/articles/${auto2.id}`).set(A.owner.session.auth).expect(204);
    });

    it('a role without the publish permission cannot publish (custom role check via permission overrides)', async () => {
      const staffMembership = await t.prisma.membership.findFirstOrThrow({ where: { userId: A.agent.userId, organizationId: A.orgId } });
      await t.prisma.membership.update({ where: { id: staffMembership.id }, data: { permissionOverrides: { deny: ['kb_article:publish'] } } });
      const { AccessService } = await import('../src/common/access.service.js');
      t.app.get(AccessService).invalidate(A.orgId);
      try {
        const draft = (await art(A, { title: `Needs review ${RUN}`, body: 'x' }).expect(201)).body;
        assert.equal((await art(A, { title: `Direct publish ${RUN}`, status: 'PUBLISHED' }).expect(403)).body.code, 'MISSING_PERMISSION');
        await t.http.patch(`/api/support/kb/articles/${draft.id}`).set(A.agent.session.auth).send({ status: 'PUBLISHED' }).expect(403);
        await t.http.patch(`/api/support/kb/articles/${draft.id}`).set(A.agent.session.auth).send({ body: 'edited' }).expect(200);
      } finally {
        await t.prisma.membership.update({ where: { id: staffMembership.id }, data: { permissionOverrides: {} } });
        t.app.get(AccessService).invalidate(A.orgId);
      }
    });

    it('a role without the publish permission cannot expose a published internal article by making it public', async () => {
      const live = (await art(A, { title: `Internal how-to ${RUN}`, body: 'staff only', status: 'PUBLISHED', visibility: 'INTERNAL' }).expect(201)).body;
      const draftPublic = (await art(A, { title: `Draft public ${RUN}`, body: 'x', visibility: 'INTERNAL' }).expect(201)).body;
      const membership = await t.prisma.membership.findFirstOrThrow({ where: { userId: A.agent.userId, organizationId: A.orgId } });
      await t.prisma.membership.update({ where: { id: membership.id }, data: { permissionOverrides: { deny: ['kb_article:publish'] } } });
      const { AccessService } = await import('../src/common/access.service.js');
      t.app.get(AccessService).invalidate(A.orgId);
      try {
        const res = await t.http.patch(`/api/support/kb/articles/${live.id}`).set(A.agent.session.auth).send({ visibility: 'PUBLIC' });
        assert.equal(res.status, 403, 'visibility PUBLIC on a published article is a publication');
        assert.equal(res.body.code, 'MISSING_PERMISSION');
        assert.equal((await t.prisma.kbArticle.findUniqueOrThrow({ where: { id: live.id } })).visibility, 'INTERNAL');
        await t.http.get(`/api/public/kb/${A.slug}/${live.slug}`).expect(404);
        // drafts and plain edits stay possible
        await t.http.patch(`/api/support/kb/articles/${draftPublic.id}`).set(A.agent.session.auth).send({ visibility: 'PUBLIC' }).expect(200);
        await t.http.patch(`/api/support/kb/articles/${live.id}`).set(A.agent.session.auth).send({ body: 'still internal' }).expect(200);
      } finally {
        await t.prisma.membership.update({ where: { id: membership.id }, data: { permissionOverrides: {} } });
        t.app.get(AccessService).invalidate(A.orgId);
      }
    });

    it('the public endpoint exposes only published, public articles (no internal fields) and is throttled', async () => {
      const mk = async (body: Record<string, unknown>) => (await art(A, { body: 'Public body text', ...body }).expect(201)).body;
      const visible = await mk({ title: `Visible ${RUN}`, slug: `visible-${RUN}`, status: 'PUBLISHED', excerpt: 'Seen by all' });
      const draft = await mk({ title: `Draft ${RUN}`, slug: `draft-${RUN}`, status: 'DRAFT' });
      const internal = await mk({ title: `Internal ${RUN}`, slug: `internal-${RUN}`, status: 'PUBLISHED', visibility: 'INTERNAL', body: 'refund over 500 needs approval' });
      const archived = await mk({ title: `Archived ${RUN}`, slug: `archived-${RUN}`, status: 'ARCHIVED' });
      const hiddenCat = (await t.http.post('/api/support/kb/categories').set(A.agent.session.auth).send({ name: `Staff only ${RUN}`, visibility: 'INTERNAL' }).expect(201)).body;
      const inHidden = await mk({ title: `In hidden ${RUN}`, slug: `hidden-${RUN}`, status: 'PUBLISHED', categoryId: hiddenCat.id });
      const ptVisible = await mk({ title: `Visível ${RUN}`, slug: `visible-${RUN}`, locale: 'pt', status: 'PUBLISHED', translationOfId: visible.id });

      const list = (await t.http.get(`/api/public/kb/${A.slug}?pageSize=50`).expect(200)).body;
      const slugs = list.items.map((x: { slug: string; locale: string }) => `${x.slug}:${x.locale}`);
      assert.ok(slugs.includes(`visible-${RUN}:en`) && slugs.includes(`visible-${RUN}:pt`));
      for (const hidden of [draft, internal, archived, inHidden]) assert.ok(!slugs.some((s: string) => s.startsWith(hidden.slug)), `${hidden.slug} must not be public`);
      assert.ok(!list.categories.some((c: { name: string }) => c.name.includes('Staff only')));
      const raw = JSON.stringify(list);
      assert.ok(!/organizationId|authorId|viewCount|helpful|"id"|translationGroupId|visibility|status/.test(raw), `no internal fields: ${raw.slice(0, 300)}`);
      assert.ok(!raw.includes('refund over 500'));
      assert.equal(list.organization.slug, A.slug);

      const one = (await t.http.get(`/api/public/kb/${A.slug}/visible-${RUN}`).expect(200)).body;
      assert.equal(one.title, `Visible ${RUN}`);
      assert.equal(one.body, 'Public body text');
      assert.deepEqual(one.translations.map((x: { locale: string }) => x.locale), ['pt']);
      assert.ok(!/organizationId|authorId|"id"|helpful|viewCount/.test(JSON.stringify(one)));
      assert.equal((await t.http.get(`/api/public/kb/${A.slug}/visible-${RUN}?locale=pt`).expect(200)).body.locale, 'pt');
      for (const s of [`draft-${RUN}`, `internal-${RUN}`, `archived-${RUN}`, `hidden-${RUN}`, 'does-not-exist']) await t.http.get(`/api/public/kb/${A.slug}/${s}`).expect(404);
      assert.equal((await t.prisma.kbArticle.findUniqueOrThrow({ where: { id: visible.id } })).viewCount, 1, 'public reads count as views');
      assert.equal((await t.http.get(`/api/public/kb/${A.slug}?q=Visible+${RUN}`).expect(200)).body.items.length >= 1, true);
      assert.equal((await t.http.get(`/api/public/kb/${A.slug}?q=refund`).expect(200)).body.items.length, 0);
      await t.http.get(`/api/public/kb/no-such-org-${RUN}`).expect(404);
      await t.http.get(`/api/public/kb/${A.slug}?pageSize=9999`).expect(400);
      void ptVisible;

      // another organization's articles are never served under this slug, and a disabled module hides the help center
      await art(B, { title: `B only ${RUN}`, slug: `b-only-${RUN}`, status: 'PUBLISHED' }, B.agent).expect(201);
      await t.http.get(`/api/public/kb/${A.slug}/b-only-${RUN}`).expect(404);
      await t.http.get(`/api/public/kb/${B.slug}/b-only-${RUN}`).expect(200);
      await t.prisma.organizationModule.updateMany({ where: { organizationId: B.orgId, module: 'KNOWLEDGE_BASE' }, data: { enabled: false } });
      await t.http.get(`/api/public/kb/${B.slug}`).expect(404);
      await t.prisma.organizationModule.updateMany({ where: { organizationId: B.orgId, module: 'KNOWLEDGE_BASE' }, data: { enabled: true } });

      const { PublicKbController } = await import('../src/support/kb.controller.js');
      for (const handler of [PublicKbController.prototype.list, PublicKbController.prototype.article]) {
        const keys = Reflect.getMetadataKeys(handler) as string[];
        assert.ok(keys.some((k) => k.startsWith('THROTTLER:LIMIT')), 'public KB routes carry a throttle');
        assert.equal(Reflect.getMetadata('isPublic', handler), true);
        assert.equal(Reflect.getMetadata('THROTTLER:LIMITdefault', handler), 60);
      }
    });
  });
});
