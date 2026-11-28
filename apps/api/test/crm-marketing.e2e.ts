import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { escapeHtml, renderHtml, renderText } from '../src/marketing/render.js';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
const RUN = `zm${uid()}`;

interface TestUser {
  email: string;
  userId: string;
  session: Session;
}
interface TestOrg extends TestUser {
  orgId: string;
  slug: string;
}
const createdUsers: string[] = [];
const createdOrgs: string[] = [];

let cachedHash: string | undefined;
const passwordHash = async () => (cachedHash ??= (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!);
const roleId = async (key: string) => (await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: key as never } })).id;

async function addUser(orgId: string, slug: string, role: string, label: string): Promise<TestUser> {
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} user`, passwordHash: await passwordHash() } });
  createdUsers.push(user.id);
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: orgId, roleId: await roleId(role), status: 'ACTIVE' } });
  return { email, userId: user.id, session: await login(t, email, PASSWORD, slug) };
}

async function createOrg(label: string, modules = ['CRM', 'MARKETING']): Promise<TestOrg> {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} Co ${RUN}`, slug } });
  createdOrgs.push(org.id);
  await t.prisma.organizationModule.createMany({ data: modules.map((module) => ({ organizationId: org.id, module: module as never })) });
  return { ...(await addUser(org.id, slug, 'OWNER', label)), orgId: org.id, slug };
}

async function mailJob(recipientId: string) {
  const { QueueService } = await import('../src/queues/queue.service.js');
  const job = await t.app.get(QueueService).queue('mail').getJob(`campaign-rcpt-${recipientId}`);
  assert.ok(job, `a mail job was queued for recipient ${recipientId}`);
  return job.data as { to: string; subject: string; text: string; html: string };
}

before(async () => {
  t = await boot();
});

after(async () => {
  try {
    for (const orgId of createdOrgs) {
      await t.prisma.messageSuppression.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.emailLog.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.campaign.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.interaction.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.lead.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.leadStage.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.contact.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.messageTemplate.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.customerGroup.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.activityLog.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.membership.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.organizationModule.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.organization.delete({ where: { id: orgId } });
    }
    await t.prisma.refreshToken.deleteMany({ where: { userId: { in: createdUsers } } }).catch(() => undefined);
    await t.prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
  } catch {
    /* best effort: unique RUN-suffixed rows in throwaway orgs never affect other suites */
  }
  await t.close();
});

// =============================================================================================================
describe('template rendering', () => {
  it('escapes HTML in values and in the template text, never in the plain-text part', () => {
    const vars = { contact: { name: '<script>alert(1)</script> & "Co"' }, org: { name: 'Acme' } };
    const html = renderHtml('Hi {{contact.name}}\nvisit https://example.com/a?b=1&c=2 <b>now</b>', vars);
    assert.ok(!html.includes('<script>'), 'values are escaped');
    assert.ok(!html.includes('<b>'), 'literal template markup is escaped too');
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('&amp; &quot;Co&quot;'));
    assert.ok(html.includes('<br>'), 'line breaks become <br>');
    assert.match(html, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2">/);
    assert.equal(renderText('Hi {{contact.name}}', vars), 'Hi <script>alert(1)</script> & "Co"');
  });

  it('unknown variables render empty and prototype properties are not reachable', () => {
    assert.equal(renderText('a{{nope.x}}b{{contact.constructor}}c{{__proto__.x}}d', { contact: { name: 'x' } }), 'abcd');
    assert.equal(escapeHtml(`'"<>&`), '&#39;&quot;&lt;&gt;&amp;');
  });
});

// =============================================================================================================
describe('templates API', () => {
  let org: TestOrg;
  let other: TestOrg;
  let staff: TestUser;
  let templateId: string;
  before(async () => {
    org = await createOrg('tpl');
    other = await createOrg('tpl2');
    staff = await addUser(org.orgId, org.slug, 'STAFF', 'tplstaff');
  });

  it('creates, previews with escaping, updates and deletes a template', async () => {
    const created = await t.http.post('/api/marketing/templates').set(org.session.auth).send({ name: `${RUN} welcome`, subject: 'Hello {{contact.firstName}}', body: 'Dear {{contact.name}},\nWelcome to {{org.name}}' }).expect(201);
    templateId = created.body.id;
    assert.equal(created.body.channel, 'EMAIL');
    assert.equal(created.body.isSystem, false);

    const contact = await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `<img src=x onerror=alert(1)> ${RUN}`, email: `p-${RUN}@example.test` }).expect(201);
    const preview = await t.http.post('/api/marketing/templates/preview').set(org.session.auth).send({ channel: 'EMAIL', subject: 'Hi {{contact.name}}', body: 'Dear {{contact.name}}', contactId: contact.body.id }).expect(200);
    assert.ok(!preview.body.html.includes('<img'), 'html preview is escaped');
    assert.ok(preview.body.html.includes('&lt;img'));
    assert.ok(preview.body.text.includes('<img'), 'text preview keeps the raw value');

    await t.http.patch(`/api/marketing/templates/${templateId}`).set(org.session.auth).send({ body: 'Updated {{contact.name}}' }).expect(200);
    const list = await t.http.get('/api/marketing/templates').query({ q: RUN }).set(org.session.auth).expect(200);
    assert.equal(list.body.items.length, 1);
    await t.http.delete(`/api/marketing/templates/${templateId}`).set(org.session.auth).expect(204);
    await t.http.get(`/api/marketing/templates/${templateId}`).set(org.session.auth).expect(404);
  });

  it('validates: e-mail templates need a subject, SMS length is limited', async () => {
    const noSubject = await t.http.post('/api/marketing/templates').set(org.session.auth).send({ name: `${RUN} x`, body: 'b' }).expect(400);
    assert.equal(noSubject.body.code, 'VALIDATION_ERROR');
    await t.http.post('/api/marketing/templates').set(org.session.auth).send({ name: `${RUN} sms`, channel: 'SMS', body: 'x'.repeat(1601) }).expect(400);
    await t.http.post('/api/marketing/templates').set(org.session.auth).send({ name: `${RUN} sms ok`, channel: 'SMS', body: 'Hi {{contact.firstName}}' }).expect(201);
  });

  it('test send goes to the signed-in user only (queued mail); SMS test send is refused clearly', async () => {
    const res = await t.http.post('/api/marketing/templates/test-send').set(org.session.auth).send({ channel: 'EMAIL', subject: 'Subj <b>', body: 'Body {{contact.name}}' }).expect(200);
    assert.equal(res.body.to, org.email);
    const log = await t.prisma.emailLog.findUniqueOrThrow({ where: { id: res.body.emailLogId } });
    assert.equal(log.toEmail, org.email);
    assert.equal(log.organizationId, org.orgId);
    const sms = await t.http.post('/api/marketing/templates/test-send').set(org.session.auth).send({ channel: 'SMS', body: 'hi' }).expect(422);
    assert.equal(sms.body.code, 'SMS_NOT_CONFIGURED');
  });

  it('system templates cannot be deleted; a template used by a campaign cannot be deleted', async () => {
    const sys = await t.prisma.messageTemplate.create({ data: { organizationId: org.orgId, key: `sys.${RUN}`, name: `${RUN} system`, subject: 's', body: 'b', isSystem: true } });
    const del = await t.http.delete(`/api/marketing/templates/${sys.id}`).set(org.session.auth).expect(409);
    assert.equal(del.body.code, 'SYSTEM_TEMPLATE');
    const tpl = await t.http.post('/api/marketing/templates').set(org.session.auth).send({ name: `${RUN} used`, subject: 's', body: 'b' }).expect(201);
    await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} uses template`, templateId: tpl.body.id, audience: { scope: 'CUSTOMERS' } }).expect(201);
    const inUse = await t.http.delete(`/api/marketing/templates/${tpl.body.id}`).set(org.session.auth).expect(409);
    assert.equal(inUse.body.code, 'TEMPLATE_IN_USE');
  });

  it('tenant isolation and permissions', async () => {
    const mine = await t.http.post('/api/marketing/templates').set(org.session.auth).send({ name: `${RUN} private`, subject: 's', body: 'b' }).expect(201);
    await t.http.get(`/api/marketing/templates/${mine.body.id}`).set(other.session.auth).expect(404);
    await t.http.patch(`/api/marketing/templates/${mine.body.id}`).set(other.session.auth).send({ name: 'hijack' }).expect(404);
    await t.http.delete(`/api/marketing/templates/${mine.body.id}`).set(other.session.auth).expect(404);
    const otherList = await t.http.get('/api/marketing/templates').query({ q: RUN }).set(other.session.auth).expect(200);
    assert.equal(otherList.body.items.length, 0);
    // STAFF: no template permissions at all
    await t.http.get('/api/marketing/templates').set(staff.session.auth).expect(403);
    await t.http.post('/api/marketing/templates').set(staff.session.auth).send({ name: 'x', subject: 's', body: 'b' }).expect(403);
    await t.http.post('/api/marketing/templates/test-send').set(staff.session.auth).send({ body: 'b', subject: 's' }).expect(403);
    await t.http.get('/api/marketing/templates').expect(401);
  });
});

// =============================================================================================================
describe('campaigns: targeting, idempotent sending, delivery status, unsubscribe', () => {
  let org: TestOrg;
  let other: TestOrg;
  let staff: TestUser;
  let client: TestUser;
  let groupVip: string;
  let groupOther: string;
  const emails = (s: string) => `${s}-${RUN}@example.test`;
  const ids: Record<string, string> = {};

  const mk = async (key: string, body: Record<string, unknown>) => {
    const res = await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} ${key}`, ...body }).expect(201);
    ids[key] = res.body.id;
    return res.body.id as string;
  };

  before(async () => {
    org = await createOrg('camp');
    other = await createOrg('camp2');
    staff = await addUser(org.orgId, org.slug, 'STAFF', 'campstaff');
    client = await addUser(org.orgId, org.slug, 'CLIENT', 'campclient');
    groupVip = (await t.http.post('/api/crm/customer-groups').set(org.session.auth).send({ name: `${RUN} VIP`, discountPercent: '10' }).expect(201)).body.id;
    groupOther = (await t.http.post('/api/crm/customer-groups').set(org.session.auth).send({ name: `${RUN} Other` }).expect(201)).body.id;
    await mk('alice', { email: emails('alice'), customerGroupId: groupVip, tags: ['vip'] });
    await mk('bob', { email: emails('bob'), customerGroupId: groupVip, marketingOptOut: true }); // opted out
    await mk('carol', { customerGroupId: groupVip }); // no e-mail address
    await mk('dave', { email: emails('dave'), customerGroupId: groupOther });
    await mk('alice-dup', { email: emails('alice').toUpperCase(), customerGroupId: groupVip }); // same address as alice
    await mk('eve', { email: emails('eve'), customerGroupId: groupVip, status: 'INACTIVE' });
    await mk('evil', { email: emails('evil'), customerGroupId: groupOther, tags: ['x'] });
    // a lead with the same address as an unrelated contact in the OTHER org: must never appear in this org's audience
    await t.http.post('/api/crm/contacts').set(other.session.auth).send({ name: `${RUN} foreign`, email: emails('foreign'), customerGroupId: undefined }).expect(201);
  });

  it('audience preview honours opt-out, missing address, duplicates, status and groups', async () => {
    const vip = await t.http.post('/api/marketing/campaigns/audience-preview').set(org.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS', customerGroupIds: [groupVip] } }).expect(200);
    // ACTIVE vip members: alice, bob (opted out), carol (no email), alice-dup (duplicate address). eve is INACTIVE.
    assert.equal(vip.body.candidates, 4);
    assert.equal(vip.body.eligible, 1);
    assert.equal(vip.body.excluded.optedOut, 1);
    assert.equal(vip.body.excluded.noAddress, 1);
    assert.equal(vip.body.excluded.duplicate, 1);
    assert.deepEqual(vip.body.sample.map((s: { id: string }) => s.id), [ids.alice]);

    const inactive = await t.http.post('/api/marketing/campaigns/audience-preview').set(org.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS', statuses: ['INACTIVE'] } }).expect(200);
    assert.equal(inactive.body.eligible, 1);
    const byTag = await t.http.post('/api/marketing/campaigns/audience-preview').set(org.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS', tags: ['x'] } }).expect(200);
    assert.deepEqual(byTag.body.sample.map((s: { id: string }) => s.id), [ids.evil]);
    const all = await t.http.post('/api/marketing/campaigns/audience-preview').set(org.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS' } }).expect(200);
    assert.equal(all.body.eligible, 3, 'alice, dave, evil; the other org contact is never counted');
    const badGroup = await t.http.post('/api/marketing/campaigns/audience-preview').set(org.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS', customerGroupIds: ['nope'] } }).expect(400);
    assert.equal(badGroup.body.code, 'INVALID_GROUP');
  });

  let campaignId: string;
  let recipientIds: string[];

  it('sends once: recipients created, mail queued with escaped HTML and an unsubscribe link', async () => {
    await t.prisma.contact.update({ where: { id: ids.evil }, data: { name: `<b>Evil</b>\r\nBcc: x@y.z ${RUN}` } });
    const draft = await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} spring`, subject: 'Hello {{contact.name}}', body: 'Dear {{contact.name}},\nBuy now.', audience: { scope: 'CUSTOMERS', customerGroupIds: [groupOther] } }).expect(201);
    campaignId = draft.body.id;
    assert.equal(draft.body.status, 'DRAFT');
    const sent = await t.http.post(`/api/marketing/campaigns/${campaignId}/send`).set(org.session.auth).send({}).expect(200);
    assert.equal(sent.body.status, 'SENDING', 'no worker runs in tests, so deliveries stay queued');
    assert.equal(sent.body.totalRecipients, 2);
    assert.equal(sent.body.stats.queued, 2);

    const recipients = await t.http.get(`/api/marketing/campaigns/${campaignId}/recipients`).set(org.session.auth).expect(200);
    recipientIds = recipients.body.items.map((r: { id: string }) => r.id);
    assert.equal(recipientIds.length, 2);
    const logs = await t.prisma.emailLog.findMany({ where: { organizationId: org.orgId, templateKey: `campaign:${campaignId}` } });
    assert.equal(logs.length, 2);

    const evilRecipient = recipients.body.items.find((r: { contact: { id: string } }) => r.contact.id === ids.evil);
    const job = await mailJob(evilRecipient.id);
    assert.ok(!job.html.includes('<b>Evil'), 'contact name is escaped in the HTML part');
    assert.ok(job.html.includes('&lt;b&gt;Evil'));
    assert.ok(!/[\r\n]/.test(job.subject), 'subject cannot carry header-injection line breaks');
    assert.match(job.text, /\/api\/public\/marketing\/unsubscribe\?token=/);
    assert.match(job.html, /<a href="[^"]+unsubscribe\?token=[^"]+">unsubscribe<\/a>/);
  });

  it('is idempotent: re-triggering never sends again', async () => {
    const again = await t.http.post(`/api/marketing/campaigns/${campaignId}/send`).set(org.session.auth).send({}).expect(409);
    assert.equal(again.body.code, 'CAMPAIGN_NOT_SENDABLE');
    // concurrent double-click
    const dup = await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} race`, subject: 's', body: 'b', audience: { scope: 'CUSTOMERS', customerGroupIds: [groupOther] } }).expect(201);
    const results = await Promise.all([1, 2, 3].map(() => t.http.post(`/api/marketing/campaigns/${dup.body.id}/send`).set(org.session.auth).send({})));
    assert.equal(results.filter((r) => r.status === 200).length, 1, 'exactly one trigger wins');
    assert.ok(results.every((r) => r.status === 200 || r.status === 409));
    assert.equal(await t.prisma.campaignRecipient.count({ where: { campaignId: dup.body.id } }), 2);
    assert.equal(await t.prisma.emailLog.count({ where: { organizationId: org.orgId, templateKey: `campaign:${dup.body.id}` } }), 2);

    // the dispatcher itself (used by the scheduler to resume) skips recipients that already have a log
    const { CampaignsService } = await import('../src/marketing/campaigns.service.js');
    const svc = t.app.get(CampaignsService);
    await svc.dispatch(org.orgId, campaignId);
    await svc.dispatch(org.orgId, campaignId);
    assert.equal(await t.prisma.emailLog.count({ where: { organizationId: org.orgId, templateKey: `campaign:${campaignId}` } }), 2);
    // and a sent campaign can no longer be edited or deleted
    await t.http.patch(`/api/marketing/campaigns/${campaignId}`).set(org.session.auth).send({ name: 'x' }).expect(409);
    await t.http.delete(`/api/marketing/campaigns/${campaignId}`).set(org.session.auth).expect(409);
  });

  it('per-recipient status follows what the mail worker recorded (SENT / FAILED) and the campaign completes', async () => {
    const [first, second] = recipientIds;
    await t.prisma.emailLog.updateMany({ where: { organizationId: org.orgId, entityType: 'CampaignRecipient', entityId: first! }, data: { status: 'SENT', sentAt: new Date() } });
    await t.prisma.emailLog.updateMany({ where: { organizationId: org.orgId, entityType: 'CampaignRecipient', entityId: second! }, data: { status: 'FAILED', error: 'mailbox full' } });
    const detail = await t.http.get(`/api/marketing/campaigns/${campaignId}`).set(org.session.auth).expect(200);
    assert.equal(detail.body.status, 'SENT');
    assert.equal(detail.body.sentCount, 1);
    assert.equal(detail.body.failedCount, 1);
    assert.equal(detail.body.stats.queued, 0);
    const failed = await t.http.get(`/api/marketing/campaigns/${campaignId}/recipients`).query({ status: 'FAILED' }).set(org.session.auth).expect(200);
    assert.equal(failed.body.items.length, 1);
    assert.equal(failed.body.items[0].error, 'mailbox full');
  });

  it('unsubscribe tokens: valid token opts out; forged / re-targeted tokens are rejected', async () => {
    const recipients = await t.prisma.campaignRecipient.findMany({ where: { campaignId } });
    const target = recipients.find((r) => r.contactId === ids.dave)!;
    const token = /token=([^\s"&]+)/.exec((await mailJob(target.id)).text)?.[1];
    assert.ok(token);
    const decoded = decodeURIComponent(token);

    // forgery attempts
    const [subject, camp, sig] = decoded.split('.');
    const flip = (s: string) => s.slice(0, -1) + (s.endsWith('0') ? '1' : '0');
    const forged = [`${subject}.${camp}.${flip(sig!)}`, `${ids.alice}.${camp}.${sig}`, `${subject}.other-campaign.${sig}`, `${subject}.${camp}.`, 'garbage', `${subject}.${camp}.${'0'.repeat(64)}`];
    for (const bad of forged) {
      await t.http.get('/api/public/marketing/unsubscribe').query({ token: bad }).expect(400);
      await t.http.post('/api/public/marketing/unsubscribe').query({ token: bad }).expect(400);
    }
    assert.equal((await t.prisma.contact.findUniqueOrThrow({ where: { id: ids.dave } })).marketingOptOut, false, 'forged tokens changed nothing');
    assert.equal((await t.prisma.contact.findUniqueOrThrow({ where: { id: ids.alice } })).marketingOptOut, false);

    // GET only shows a confirmation form (link scanners cannot unsubscribe anyone)
    const page = await t.http.get('/api/public/marketing/unsubscribe').query({ token: decoded }).expect(200);
    assert.match(String(page.headers['content-type']), /text\/html/);
    assert.equal((await t.prisma.contact.findUniqueOrThrow({ where: { id: ids.dave } })).marketingOptOut, false, 'GET has no side effect');

    await t.http.post('/api/public/marketing/unsubscribe').query({ token: decoded }).expect(200);
    await t.http.post('/api/public/marketing/unsubscribe').query({ token: decoded }).expect(200); // idempotent
    assert.equal((await t.prisma.contact.findUniqueOrThrow({ where: { id: ids.dave } })).marketingOptOut, true);
    assert.equal((await t.prisma.campaignRecipient.findUniqueOrThrow({ where: { id: target.id } })).status, 'UNSUBSCRIBED');
    assert.equal((await t.prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } })).unsubscribedCount, 1);
    const note = await t.prisma.interaction.count({ where: { organizationId: org.orgId, contactId: ids.dave, subject: 'Unsubscribed from marketing' } });
    assert.equal(note, 1, 'recorded once on the contact timeline');

    // the next campaign no longer reaches dave
    const preview = await t.http.post('/api/marketing/campaigns/audience-preview').set(org.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS', customerGroupIds: [groupOther] } }).expect(200);
    assert.deepEqual(preview.body.sample.map((s: { id: string }) => s.id), [ids.evil]);
    assert.equal(preview.body.excluded.optedOut, 1);
  });

  it('the public unsubscribe routes are public and rate limited', async () => {
    const { PublicMarketingController } = await import('../src/marketing/public-marketing.controller.js');
    for (const name of ['confirmPage', 'perform']) {
      const fn = (PublicMarketingController.prototype as unknown as Record<string, object>)[name]!;
      assert.equal(Reflect.getMetadata('isPublic', fn), true);
      const keys = Reflect.getMetadataKeys(fn) as string[];
      assert.ok(keys.some((k) => k.startsWith('THROTTLER:LIMIT')), `${name} has a throttle`);
      assert.match(`/${Reflect.getMetadata('path', PublicMarketingController)}/${Reflect.getMetadata('path', fn)}`, /^\/public\//);
    }
  });

  it('scheduling: future sends are SCHEDULED, can be unscheduled, and the scheduler starts due ones exactly once', async () => {
    const draft = await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} later`, subject: 's', body: 'b', audience: { scope: 'CUSTOMERS', tags: ['x'] } }).expect(201);
    const when = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await t.http.post(`/api/marketing/campaigns/${draft.body.id}/send`).set(org.session.auth).send({ scheduledAt: when }).expect(200);
    assert.equal(scheduled.body.status, 'SCHEDULED');
    assert.equal(await t.prisma.campaignRecipient.count({ where: { campaignId: draft.body.id } }), 0, 'nothing is created until the send time');
    const back = await t.http.post(`/api/marketing/campaigns/${draft.body.id}/unschedule`).set(org.session.auth).expect(200);
    assert.equal(back.body.status, 'DRAFT');
    await t.http.post(`/api/marketing/campaigns/${draft.body.id}/send`).set(org.session.auth).send({ scheduledAt: new Date(Date.now() - 3_600_000).toISOString() }).expect(400);

    await t.http.post(`/api/marketing/campaigns/${draft.body.id}/send`).set(org.session.auth).send({ scheduledAt: when }).expect(200);
    await t.prisma.campaign.update({ where: { id: draft.body.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
    const { CampaignsService } = await import('../src/marketing/campaigns.service.js');
    const svc = t.app.get(CampaignsService);
    await svc.tick();
    await svc.tick();
    const after = await t.prisma.campaign.findUniqueOrThrow({ where: { id: draft.body.id } });
    assert.ok(['SENDING', 'SENT'].includes(after.status));
    assert.equal(await t.prisma.campaignRecipient.count({ where: { campaignId: draft.body.id } }), 1);
    assert.equal(await t.prisma.emailLog.count({ where: { organizationId: org.orgId, templateKey: `campaign:${draft.body.id}` } }), 1, 'two scheduler ticks still mail once');
  });

  it('SMS campaigns are blocked with a clear error; empty audiences and missing content are refused', async () => {
    const sms = await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} sms`, channel: 'SMS', body: 'Hi', audience: { scope: 'CUSTOMERS' } }).expect(201);
    const res = await t.http.post(`/api/marketing/campaigns/${sms.body.id}/send`).set(org.session.auth).send({}).expect(422);
    assert.equal(res.body.code, 'SMS_NOT_CONFIGURED');
    const caps = await t.http.get('/api/marketing/capabilities').set(org.session.auth).expect(200);
    assert.equal(caps.body.sms, false);

    const empty = await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} empty`, subject: 's', body: 'b', audience: { scope: 'CUSTOMERS', tags: ['no-such-tag'] } }).expect(201);
    const none = await t.http.post(`/api/marketing/campaigns/${empty.body.id}/send`).set(org.session.auth).send({}).expect(422);
    assert.equal(none.body.code, 'NO_RECIPIENTS');
    assert.equal((await t.prisma.campaign.findUniqueOrThrow({ where: { id: empty.body.id } })).status, 'DRAFT', 'a refused send leaves the draft untouched');
    const noBody = await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} nobody`, subject: 's', audience: { scope: 'CUSTOMERS' } }).expect(201);
    assert.equal((await t.http.post(`/api/marketing/campaigns/${noBody.body.id}/send`).set(org.session.auth).send({}).expect(400)).body.code, 'CONTENT_REQUIRED');
  });

  it('duplicates and deletes drafts', async () => {
    const orig = await t.http.post('/api/marketing/campaigns').set(org.session.auth).send({ name: `${RUN} orig`, subject: 's', body: 'b', audience: { scope: 'CUSTOMERS', customerGroupIds: [groupVip] } }).expect(201);
    const copy = await t.http.post(`/api/marketing/campaigns/${orig.body.id}/duplicate`).set(org.session.auth).expect(201);
    assert.equal(copy.body.name, `${RUN} orig (copy)`);
    assert.equal(copy.body.status, 'DRAFT');
    assert.deepEqual(copy.body.audienceFilter.customerGroupIds, [groupVip]);
    await t.http.delete(`/api/marketing/campaigns/${copy.body.id}`).set(org.session.auth).expect(204);
    await t.http.get(`/api/marketing/campaigns/${copy.body.id}`).set(org.session.auth).expect(404);
  });

  it('tenant isolation: another organization cannot read, edit, send or list campaigns', async () => {
    await t.http.get(`/api/marketing/campaigns/${campaignId}`).set(other.session.auth).expect(404);
    await t.http.get(`/api/marketing/campaigns/${campaignId}/recipients`).set(other.session.auth).expect(404);
    await t.http.patch(`/api/marketing/campaigns/${campaignId}`).set(other.session.auth).send({ name: 'x' }).expect(404);
    await t.http.post(`/api/marketing/campaigns/${campaignId}/send`).set(other.session.auth).send({}).expect(404);
    await t.http.post(`/api/marketing/campaigns/${campaignId}/duplicate`).set(other.session.auth).expect(404);
    await t.http.delete(`/api/marketing/campaigns/${campaignId}`).set(other.session.auth).expect(404);
    const list = await t.http.get('/api/marketing/campaigns').query({ q: RUN }).set(other.session.auth).expect(200);
    assert.equal(list.body.items.length, 0);
    // referencing another org's group / template is rejected
    const foreignGroup = await t.http.post('/api/marketing/campaigns').set(other.session.auth).send({ name: `${RUN} fg`, audience: { scope: 'CUSTOMERS', customerGroupIds: [groupVip] } }).expect(400);
    assert.equal(foreignGroup.body.code, 'INVALID_GROUP');
    const foreignAudience = await t.http.post('/api/marketing/campaigns/audience-preview').set(other.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS' } }).expect(200);
    assert.equal(foreignAudience.body.eligible, 1, 'only the other organization\'s own contact');
  });

  it('permissions: STAFF and CLIENT are denied; a role without campaign:send cannot send', async () => {
    for (const who of [staff, client]) {
      await t.http.get('/api/marketing/campaigns').set(who.session.auth).expect(403);
      await t.http.post('/api/marketing/campaigns').set(who.session.auth).send({ name: 'x', audience: { scope: 'CUSTOMERS' } }).expect(403);
      await t.http.post(`/api/marketing/campaigns/${campaignId}/send`).set(who.session.auth).send({}).expect(403);
      await t.http.post('/api/marketing/campaigns/audience-preview').set(who.session.auth).send({ channel: 'EMAIL', audience: { scope: 'CUSTOMERS' } }).expect(403);
      await t.http.get('/api/marketing/templates').set(who.session.auth).expect(403);
    }
    await t.http.get('/api/marketing/campaigns').expect(401);
    // module switched off: even an OWNER cannot use marketing
    const noModule = await createOrg('nomod', ['CRM']);
    await t.http.get('/api/marketing/campaigns').set(noModule.session.auth).expect(403);
    await t.http.get('/api/crm/contacts').set(noModule.session.auth).expect(200);
  });
});

// =============================================================================================================
describe('leads: stage moves keep stage and status consistent', () => {
  let org: TestOrg;
  let other: TestOrg;
  let staff: TestUser;
  let open: string;
  let open2: string;
  let won: string;
  let lost: string;
  let leadId: string;

  before(async () => {
    org = await createOrg('lead');
    other = await createOrg('lead2');
    staff = await addUser(org.orgId, org.slug, 'STAFF', 'leadstaff');
    const stage = async (name: string, type: string, probability: number) => (await t.http.post('/api/crm/lead-stages').set(org.session.auth).send({ name: `${RUN} ${name}`, type, probability }).expect(201)).body.id as string;
    open = await stage('New', 'OPEN', 10);
    open2 = await stage('Proposal', 'OPEN', 50);
    won = await stage('Won', 'WON', 0);
    lost = await stage('Lost', 'LOST', 90);
  });

  it('WON / LOST stages force probability 100 / 0', async () => {
    const stages = await t.http.get('/api/crm/lead-stages').set(org.session.auth).expect(200);
    assert.equal(stages.body.find((s: { id: string }) => s.id === won).probability, 100);
    assert.equal(stages.body.find((s: { id: string }) => s.id === lost).probability, 0);
  });

  it('moving between stages updates status, convertedAt and lostReason together', async () => {
    const created = await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: `${RUN} lead`, email: `lead-${RUN}@example.test`, stageId: open, expectedValue: '1000', score: 40 }).expect(201);
    leadId = created.body.id;
    assert.equal(created.body.status, 'OPEN');
    const toProposal = await t.http.post(`/api/crm/leads/${leadId}/move`).set(org.session.auth).send({ stageId: open2 }).expect(200);
    assert.equal(toProposal.body.status, 'OPEN');
    const toWon = await t.http.post(`/api/crm/leads/${leadId}/move`).set(org.session.auth).send({ stageId: won }).expect(200);
    assert.equal(toWon.body.status, 'CONVERTED');
    assert.ok(toWon.body.convertedAt);
    const toLost = await t.http.post(`/api/crm/leads/${leadId}/move`).set(org.session.auth).send({ stageId: lost }).expect(200);
    assert.equal(toLost.body.status, 'LOST');
    assert.equal(toLost.body.convertedAt, null);
    assert.ok(toLost.body.lostReason);
    const reopened = await t.http.post(`/api/crm/leads/${leadId}/move`).set(org.session.auth).send({ stageId: open }).expect(200);
    assert.equal(reopened.body.status, 'OPEN');
    assert.equal(reopened.body.lostReason, null);
    assert.equal(reopened.body.convertedAt, null);
    // DB agrees with the response
    const row = await t.prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { stage: true } });
    assert.equal(row.stage.type, 'OPEN');
    assert.equal(row.status, 'OPEN');
    await t.http.post(`/api/crm/leads/${leadId}/move`).set(org.session.auth).send({ stageId: 'unknown' }).expect(400);
  });

  it('mark lost with a reason, then convert is refused; convert freezes the stage', async () => {
    const lostRes = await t.http.post(`/api/crm/leads/${leadId}/lost`).set(org.session.auth).send({ reason: 'Chose a competitor' }).expect(200);
    assert.equal(lostRes.body.status, 'LOST');
    assert.equal(lostRes.body.stageId, lost);
    assert.equal((await t.http.post(`/api/crm/leads/${leadId}/convert`).set(org.session.auth).send({}).expect(409)).body.code, 'LEAD_LOST');
    await t.http.post(`/api/crm/leads/${leadId}/lost`).set(org.session.auth).send({ reason: '' }).expect(400);

    await t.http.post(`/api/crm/leads/${leadId}/move`).set(org.session.auth).send({ stageId: open }).expect(200);
    const conv = await t.http.post(`/api/crm/leads/${leadId}/convert`).set(org.session.auth).send({}).expect(200);
    assert.equal(conv.body.lead.status, 'CONVERTED');
    assert.equal(conv.body.lead.stageId, won);
    assert.equal((await t.http.post(`/api/crm/leads/${leadId}/move`).set(org.session.auth).send({ stageId: open }).expect(409)).body.code, 'LEAD_CONVERTED');
  });

  it('board returns every stage with count, value and weighted value; reorder is validated and atomic', async () => {
    const mkLead = async (name: string, stageId: string, value: string) => (await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: `${RUN} ${name}`, stageId, expectedValue: value }).expect(201)).body.id as string;
    await mkLead('b1', open2, '200.50');
    await mkLead('b2', open2, '100');
    const board = await t.http.get('/api/crm/leads/board').set(org.session.auth).expect(200);
    const col = board.body.stages.find((s: { stageId: string }) => s.stageId === open2);
    assert.equal(col.count, 2);
    assert.equal(col.totalValue, '300.5000');
    assert.equal(col.weightedValue, '150.2500', '50% of 300.50 (4-dp decimal strings, no float drift)');
    assert.equal(col.leads.length, 2);
    assert.deepEqual(board.body.stages.map((s: { stageId: string }) => s.stageId), [open, open2, won, lost]);
    const searched = await t.http.get('/api/crm/leads/board').query({ q: `${RUN} b1` }).set(org.session.auth).expect(200);
    assert.equal(searched.body.stages.find((s: { stageId: string }) => s.stageId === open2).count, 1);

    const reordered = await t.http.post('/api/crm/lead-stages/reorder').set(org.session.auth).send({ ids: [open2, open, won, lost] }).expect(200);
    assert.deepEqual(reordered.body.map((s: { id: string }) => s.id), [open2, open, won, lost]);
    assert.equal((await t.http.post('/api/crm/lead-stages/reorder').set(org.session.auth).send({ ids: [open, open] }).expect(400)).body.code, 'INVALID_ORDER');
    assert.equal((await t.http.post('/api/crm/lead-stages/reorder').set(org.session.auth).send({ ids: [open2, open, won] }).expect(400)).body.code, 'INVALID_ORDER');
  });

  it('lead stages and board are tenant isolated; STAFF cannot touch the pipeline; owners list is org-scoped', async () => {
    const otherBoard = await t.http.get('/api/crm/leads/board').set(other.session.auth).expect(200);
    assert.equal(otherBoard.body.stages.length, 0);
    await t.http.post(`/api/crm/leads/${leadId}/move`).set(other.session.auth).send({ stageId: open }).expect(404);
    await t.http.post('/api/crm/lead-stages/reorder').set(other.session.auth).send({ ids: [open] }).expect(400);
    await t.http.patch(`/api/crm/lead-stages/${open}`).set(other.session.auth).send({ name: 'x' }).expect(404);
    await t.http.get('/api/crm/leads/board').set(staff.session.auth).expect(403);
    await t.http.post('/api/crm/lead-stages/reorder').set(staff.session.auth).send({ ids: [open] }).expect(403);
    await t.http.get('/api/crm/lead-owners').set(staff.session.auth).expect(403);
    const owners = await t.http.get('/api/crm/lead-owners').set(org.session.auth).expect(200);
    const ids = owners.body.map((o: { id: string }) => o.id);
    assert.ok(ids.includes(org.userId));
    assert.ok(!ids.includes(other.userId), 'members of another organization are never offered as owners');
  });
});

// =============================================================================================================
describe('contacts: filters, CSV import validation and export', () => {
  let org: TestOrg;
  let other: TestOrg;
  let staff: TestUser;
  let groupId: string;

  before(async () => {
    org = await createOrg('imp');
    other = await createOrg('imp2');
    staff = await addUser(org.orgId, org.slug, 'STAFF', 'impstaff');
    groupId = (await t.http.post('/api/crm/customer-groups').set(org.session.auth).send({ name: `${RUN} Wholesale` }).expect(201)).body.id;
  });

  const em = (s: string) => `${s}-${RUN}@example.test`;

  it('dry run reports per-row errors, skipped duplicates and creates nothing', async () => {
    await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} existing`, email: em('existing'), code: `X-${RUN}` }).expect(201);
    const rows = [
      { name: `${RUN} ok one`, email: em('ok1'), tags: 'vip;wholesale', group: `${RUN} wholesale` },
      { name: '', email: em('noname') }, // row 2: name required
      { name: `${RUN} badmail`, email: 'not-an-email' }, // row 3
      { name: `${RUN} dup`, email: em('EXISTING') }, // row 4: duplicates an existing contact (case-insensitive)
      { name: `${RUN} ok two`, email: em('ok1') }, // row 5: duplicate inside the file
      { name: `${RUN} badgroup`, group: 'No such group' }, // row 6
      { name: `${RUN} badstatus`, status: 'WEIRD' }, // row 7
      { name: `${RUN} badterms`, paymentTermsDays: '9999' }, // row 8
      { name: `${RUN} badcredit`, creditLimit: '12,5' }, // row 9
      { name: `${RUN} code dup`, code: `X-${RUN}` }, // row 10
      { firstName: 'Ana', lastName: `${RUN} Person`, email: em('ana') }, // row 11: name derived, type PERSON
    ];
    const res = await t.http.post('/api/crm/contacts/import').set(org.session.auth).send({ rows, dryRun: true }).expect(200);
    assert.equal(res.body.dryRun, true);
    assert.equal(res.body.total, rows.length);
    assert.equal(res.body.created, 0);
    assert.equal(res.body.valid, 2);
    const errorRows = res.body.errors.map((e: { row: number }) => e.row).sort((a: number, b: number) => a - b);
    assert.deepEqual(errorRows, [2, 3, 6, 7, 8, 9]);
    assert.deepEqual(res.body.skipped.map((s: { row: number; reason: string }) => `${s.row}:${s.reason}`).sort(), ['10:DUPLICATE_CODE', '4:DUPLICATE_EMAIL', '5:DUPLICATE_EMAIL']);
    assert.equal(await t.prisma.contact.count({ where: { organizationId: org.orgId, name: { startsWith: `${RUN} ok` } } }), 0, 'dry run wrote nothing');
    assert.ok(res.body.errors.every((e: { field: string; message: string }) => e.field && e.message));
  });

  it('a real import creates only the valid rows, resolves groups and derives names', async () => {
    const res = await t.http
      .post('/api/crm/contacts/import')
      .set(org.session.auth)
      .send({
        dryRun: false,
        rows: [
          { name: `${RUN} imported`, email: em('imp1'), tags: 'vip;wholesale', group: `${RUN} WHOLESALE`, paymentTermsDays: '30', creditLimit: '1500.5', marketingOptOut: 'yes' },
          { firstName: 'Ana', lastName: `${RUN} Person`, email: em('ana') },
          { name: 'x', email: 'bad' },
        ],
      })
      .expect(200);
    assert.equal(res.body.created, 2);
    assert.equal(res.body.errors.length, 1);
    const c = await t.prisma.contact.findFirstOrThrow({ where: { organizationId: org.orgId, email: em('imp1') } });
    assert.equal(c.customerGroupId, groupId);
    assert.deepEqual(c.tags, ['vip', 'wholesale']);
    assert.equal(c.paymentTermsDays, 30);
    assert.equal(c.marketingOptOut, true);
    assert.equal(c.isSupplier, false);
    const ana = await t.prisma.contact.findFirstOrThrow({ where: { organizationId: org.orgId, email: em('ana') } });
    assert.equal(ana.name, `Ana ${RUN} Person`);
    assert.equal(ana.type, 'PERSON');
    // importing the same file again creates nothing (duplicates are skipped)
    const again = await t.http.post('/api/crm/contacts/import').set(org.session.auth).send({ dryRun: false, rows: [{ name: `${RUN} imported`, email: em('imp1') }] }).expect(200);
    assert.equal(again.body.created, 0);
    assert.equal(again.body.skipped.length, 1);
  });

  it('import validates the request itself (row cap, shape) and is tenant isolated', async () => {
    await t.http.post('/api/crm/contacts/import').set(org.session.auth).send({ rows: [] }).expect(400);
    await t.http.post('/api/crm/contacts/import').set(org.session.auth).send({ rows: Array.from({ length: 201 }, () => ({ name: 'x' })) }).expect(400);
    // the same address can be imported into another organization: duplicate checks never cross tenants
    const res = await t.http.post('/api/crm/contacts/import').set(other.session.auth).send({ dryRun: false, rows: [{ name: `${RUN} imported`, email: em('imp1') }, { name: `${RUN} grp`, group: `${RUN} wholesale` }] }).expect(200);
    assert.equal(res.body.created, 1);
    assert.equal(res.body.errors[0].field, 'group', 'another organization\'s group is not visible');
    assert.equal(await t.prisma.contact.count({ where: { organizationId: other.orgId, email: em('imp1') } }), 1);
  });

  it('import and export are permission gated', async () => {
    await t.http.post('/api/crm/contacts/import').set(staff.session.auth).send({ rows: [{ name: 'x' }] }).expect(403);
    await t.http.get('/api/crm/contacts/export').set(staff.session.auth).expect(403);
    await t.http.get('/api/crm/contacts/export').expect(401);
  });

  it('list filters: tag, owner, type, marketing consent; export is CSV, filtered, escaped and formula-safe', async () => {
    const boss = org.userId;
    const company = await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} Boss Inc`, type: 'COMPANY', ownerId: boss, tags: ['vip'], email: em('boss') }).expect(201);
    await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `=HYPERLINK("http://evil","x") ${RUN}, "quoted"`, type: 'PERSON', companyId: company.body.id, email: em('formula'), tags: ['vip'] }).expect(201);

    const byTag = await t.http.get('/api/crm/contacts').query({ tag: 'wholesale' }).set(org.session.auth).expect(200);
    assert.ok(byTag.body.items.length >= 1 && byTag.body.items.every((c: { tags: string[] }) => c.tags.includes('wholesale')));
    const byOwner = await t.http.get('/api/crm/contacts').query({ ownerId: boss }).set(org.session.auth).expect(200);
    assert.deepEqual(byOwner.body.items.map((c: { id: string }) => c.id), [company.body.id]);
    const people = await t.http.get('/api/crm/contacts').query({ type: 'PERSON', tag: 'vip' }).set(org.session.auth).expect(200);
    assert.ok(people.body.items.every((c: { type: string }) => c.type === 'PERSON'));
    const optedOut = await t.http.get('/api/crm/contacts').query({ marketingOptOut: 'true' }).set(org.session.auth).expect(200);
    assert.ok(optedOut.body.items.length >= 1 && optedOut.body.items.every((c: { marketingOptOut: boolean }) => c.marketingOptOut));

    const csv = await t.http.get('/api/crm/contacts/export').query({ tag: 'vip' }).set(org.session.auth).expect(200);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.match(String(csv.headers['content-disposition']), /attachment/);
    const text = csv.text;
    assert.ok(text.startsWith('code,type,name,'));
    assert.ok(text.includes(`${RUN} Boss Inc`));
    assert.ok(text.includes(`"'=HYPERLINK(""http://evil"",""x"") ${RUN}, ""quoted"""`), 'formula cell is neutralised and quoted per RFC 4180');
    assert.ok(!text.includes(em('ana')), 'the tag filter applies to the export');
    const otherCsv = await t.http.get('/api/crm/contacts/export').set(other.session.auth).expect(200);
    assert.ok(!otherCsv.text.includes('Boss Inc'), 'export never leaks another organization');
  });

  it('owners endpoint lists only active members of the caller\'s organization', async () => {
    const owners = await t.http.get('/api/crm/owners').set(org.session.auth).expect(200);
    const ids = owners.body.map((o: { id: string }) => o.id);
    assert.ok(ids.includes(org.userId) && ids.includes(staff.userId));
    assert.ok(!ids.includes(other.userId));
    await t.http.get('/api/crm/owners').expect(401);
  });
});

// =============================================================================================================
describe('review regressions: lead convert race, lead interactions, preview visibility, orphan custom fields', () => {
  let org: TestOrg;
  let support: TestUser;
  let sales: TestUser;
  let stageId: string;

  before(async () => {
    org = await createOrg('rev', ['CRM', 'MARKETING', 'PURCHASES']);
    support = await addUser(org.orgId, org.slug, 'SUPPORT_AGENT', 'revsupport');
    sales = await addUser(org.orgId, org.slug, 'SALES_CRM', 'revsales');
    stageId = (await t.http.post('/api/crm/lead-stages').set(org.session.auth).send({ name: `${RUN} rev new`, type: 'OPEN', probability: 10 }).expect(201)).body.id;
    await t.http.post('/api/crm/lead-stages').set(org.session.auth).send({ name: `${RUN} rev won`, type: 'WON' }).expect(201);
  });

  it('two simultaneous conversions of one lead create exactly one contact (the loser gets 409)', async () => {
    const email = `race-${RUN}@example.test`;
    const lead = await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: `${RUN} racer`, email, stageId }).expect(201);
    const results = await Promise.all([1, 2, 3].map(() => t.http.post(`/api/crm/leads/${lead.body.id}/convert`).set(org.session.auth).send({})));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409, 409], `got ${statuses.join(',')}`);
    const contacts = await t.prisma.contact.count({ where: { organizationId: org.orgId, email } });
    assert.equal(contacts, 1, 'a double click must not create duplicate customers');
    const row = await t.prisma.lead.findUniqueOrThrow({ where: { id: lead.body.id } });
    assert.ok(row.convertedContactId);
  });

  it('interactions on a lead need lead:read (interaction:read alone is not enough)', async () => {
    const lead = await t.http.post('/api/crm/leads').set(org.session.auth).send({ name: `${RUN} secret lead`, stageId }).expect(201);
    await t.http.post('/api/crm/interactions').set(org.session.auth).send({ leadId: lead.body.id, type: 'NOTE', body: 'private pipeline note' }).expect(201);
    await t.http.get('/api/crm/leads').set(support.session.auth).expect(403); // SUPPORT_AGENT has no lead permissions at all
    await t.http.get('/api/crm/interactions').query({ leadId: lead.body.id }).set(support.session.auth).expect(403);
    await t.http.post('/api/crm/interactions').set(support.session.auth).send({ leadId: lead.body.id, type: 'NOTE', body: 'x' }).expect(403);
    // the contact timeline is still available to support
    const contact = await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} support contact` }).expect(201);
    await t.http.get('/api/crm/interactions').query({ contactId: contact.body.id }).set(support.session.auth).expect(200);
  });

  it('template preview with a contactId respects the supplier-only visibility rule of the contact list', async () => {
    const supplier = await t.http.post('/api/crm/suppliers').set(org.session.auth).send({ name: `${RUN} only supplier`, email: `sup-${RUN}@example.test` }).expect(201);
    assert.equal(supplier.body.isCustomer, false);
    await t.http.post('/api/marketing/templates/preview').set(sales.session.auth).send({ body: 'Hi {{contact.name}} {{contact.email}}', contactId: supplier.body.id }).expect(404);
    const ok = await t.http.post('/api/marketing/templates/preview').set(org.session.auth).send({ body: 'Hi {{contact.name}}', contactId: supplier.body.id }).expect(200);
    assert.ok(ok.body.text.includes(`${RUN} only supplier`));
  });

  it('values of a deleted custom field are kept, and editing the record with them still works', async () => {
    const def = await t.http.post('/api/crm/custom-fields').set(org.session.auth).send({ entityType: 'CONTACT', key: 'region', label: 'Region', type: 'TEXT' }).expect(201);
    const contact = await t.http.post('/api/crm/contacts').set(org.session.auth).send({ name: `${RUN} cf`, customFields: { region: 'Dili' } }).expect(201);
    await t.http.delete(`/api/crm/custom-fields/${def.body.id}`).set(org.session.auth).expect(204);
    // the form sends back what it loaded, including the orphan value
    await t.http.patch(`/api/crm/contacts/${contact.body.id}`).set(org.session.auth).send({ name: `${RUN} cf renamed`, customFields: { region: 'Dili' } }).expect(200);
    // a client that omits it must not wipe it
    const again = await t.http.patch(`/api/crm/contacts/${contact.body.id}`).set(org.session.auth).send({ customFields: {} }).expect(200);
    assert.equal((again.body.customFields as Record<string, unknown>).region, 'Dili');
    // but a NEW value for an undefined key is still refused
    const bad = await t.http.patch(`/api/crm/contacts/${contact.body.id}`).set(org.session.auth).send({ customFields: { region: 'Baucau' } }).expect(400);
    assert.equal(bad.body.code, 'CUSTOM_FIELD_INVALID');
  });
});
