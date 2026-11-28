import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
const RUN = `zw${uid()}`;
const orgIds: string[] = [];

interface TestUser {
  email: string;
  userId: string;
  session: Session;
}
interface TestOrg extends TestUser {
  orgId: string;
  slug: string;
}

let cachedHash: string | undefined;
const passwordHash = async () => (cachedHash ??= (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!);
const roleId = async (key: string) => (await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: key as never } })).id;

async function addUser(orgId: string, slug: string, role: string, label: string): Promise<TestUser> {
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} ${RUN}`, passwordHash: await passwordHash() } });
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: orgId, roleId: await roleId(role), status: 'ACTIVE' } });
  return { email, userId: user.id, session: await login(t, email, PASSWORD, slug) };
}

async function createOrg(label: string): Promise<TestOrg> {
  const slug = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} Co ${RUN}`, slug } });
  orgIds.push(org.id);
  await t.prisma.organizationModule.createMany({ data: ['ACCOUNTING', 'SALES', 'CRM', 'WORK'].map((module) => ({ organizationId: org.id, module: module as never })) });
  return { ...(await addUser(org.id, slug, 'OWNER', label)), orgId: org.id, slug };
}

const dec = (v: unknown) => new Prisma.Decimal(v as string);
const auth = (s: Session) => s.auth;

let A: TestOrg; // main tenant
let B: TestOrg; // other tenant
let staff: TestUser;
let accountant: TestUser;
let client: TestUser;

const get = (s: Session, path: string) => t.http.get(`/api${path}`).set(auth(s));
const post = (s: Session, path: string, body: unknown = {}) => t.http.post(`/api${path}`).set(auth(s)).send(body as object);
const patch = (s: Session, path: string, body: unknown) => t.http.patch(`/api${path}`).set(auth(s)).send(body as object);
const del = (s: Session, path: string) => t.http.delete(`/api${path}`).set(auth(s));

async function newTask(s: Session, body: Record<string, unknown>) {
  return (await post(s, '/work/tasks', body).expect(201)).body;
}
async function newContact(s: Session, name: string) {
  return (await post(s, '/crm/contacts', { name: `${RUN} ${name}` }).expect(201)).body;
}

before(async () => {
  t = await boot();
  A = await createOrg('worka');
  B = await createOrg('workb');
  staff = await addUser(A.orgId, A.slug, 'STAFF', 'staff');
  accountant = await addUser(A.orgId, A.slug, 'ACCOUNTANT', 'acct');
  client = await addUser(A.orgId, A.slug, 'CLIENT', 'client');
});

after(async () => {
  // Best-effort cleanup of the throw-away tenants this suite created.
  for (const orgId of orgIds) {
    try {
      await t.prisma.timeEntry.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.invoice.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.contract.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.project.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.task.deleteMany({ where: { organizationId: orgId, parentTaskId: { not: null } } });
      await t.prisma.task.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.contact.deleteMany({ where: { organizationId: orgId } });
      await t.prisma.organization.delete({ where: { id: orgId } });
    } catch {
      /* best effort: leftovers are namespaced by RUN */
    }
  }
  await t.close();
});

// =====================================================================================================
describe('Work: projects', () => {
  let customerId: string;
  let projectId: string;
  const code = `P-${RUN}`.toUpperCase();

  it('creates a project (manager + creator become members), enforces unique codes and validates input', async () => {
    customerId = (await newContact(A.session, 'Customer')).id;
    const res = await post(A.session, '/work/projects', { code: code.toLowerCase(), name: `${RUN} Website`, contactId: customerId, billingType: 'TIME_AND_MATERIAL', hourlyRate: '85.25', budgetHours: '120', managerId: staff.userId, startDate: '2025-01-01', endDate: '2025-06-30' }).expect(201);
    projectId = res.body.id;
    assert.equal(res.body.code, code, 'code is normalised to upper case');
    assert.equal(res.body.status, 'PLANNING');
    assert.equal(res.body.hourlyRate, '85.2500', 'money is a 4-dp string');
    assert.equal(res.body.budgetHours, '120.0000');
    const memberIds = res.body.members.map((m: { userId: string }) => m.userId).sort();
    assert.deepEqual(memberIds, [A.userId, staff.userId].sort());
    assert.equal(res.body.members.find((m: { userId: string }) => m.userId === staff.userId).role, 'manager');

    const dup = await post(A.session, '/work/projects', { code, name: 'dup' }).expect(409);
    assert.equal(dup.body.code, 'DUPLICATE');
    // the same code is free in another tenant
    await post(B.session, '/work/projects', { code, name: `${RUN} other tenant` }).expect(201);

    assert.equal((await post(A.session, '/work/projects', { name: '' }).expect(400)).body.code, 'VALIDATION_ERROR');
    await post(A.session, '/work/projects', { name: 'x', code: 'bad code!' }).expect(400);
    await post(A.session, '/work/projects', { name: 'x', hourlyRate: '-5' }).expect(400);
    await post(A.session, '/work/projects', { name: 'x', hourlyRate: '1.23456' }).expect(400);
    await post(A.session, '/work/projects', { name: 'x', status: 'NOPE' }).expect(400);
    assert.equal((await post(A.session, '/work/projects', { name: 'x', startDate: '2025-05-01', endDate: '2025-04-01' }).expect(400)).body.code, 'INVALID_DATES');
    assert.equal((await post(A.session, '/work/projects', { name: 'x', billingType: 'FIXED_PRICE' }).expect(400)).body.code, 'FIXED_PRICE_REQUIRED');
    assert.equal((await post(A.session, '/work/projects', { name: 'x', contactId: 'nobody' }).expect(400)).body.code, 'CONTACT_NOT_FOUND');
    assert.equal((await post(A.session, '/work/projects', { name: 'x', managerId: B.userId }).expect(400)).body.code, 'USER_NOT_IN_ORGANIZATION');
  });

  it('auto-numbers a project when no code is given', async () => {
    const res = await post(A.session, '/work/projects', { name: `${RUN} auto` }).expect(201);
    assert.match(res.body.code, /^PROJECT-\d+$/);
  });

  it('lists with filters, search and pagination; hides archived by default', async () => {
    const find = async (qs: string) => (await get(A.session, `/work/projects?${qs}`).expect(200)).body;
    assert.ok((await find(`q=${RUN}`)).items.some((p: { id: string }) => p.id === projectId));
    assert.equal((await find(`q=${RUN}&billingType=FIXED_PRICE`)).meta.total, 0);
    assert.ok((await find(`q=${RUN}&contactId=${customerId}`)).items.some((p: { id: string }) => p.id === projectId));
    await get(A.session, '/work/projects?status=NOPE').expect(400);
    const p1 = await find(`q=${RUN}&pageSize=1&page=1`);
    assert.equal(p1.items.length, 1);
    assert.ok(p1.meta.total >= 2);
  });

  it('updates, changes status, archives (hidden from the default list) and reads detail stats', async () => {
    const upd = await patch(A.session, `/work/projects/${projectId}`, { status: 'ACTIVE', budgetAmount: '10000' }).expect(200);
    assert.equal(upd.body.status, 'ACTIVE');
    assert.equal(upd.body.hourlyRate, '85.2500', 'omitted fields are untouched');
    assert.equal(upd.body.budgetAmount, '10000.0000');
    await patch(A.session, `/work/projects/${projectId}`, { endDate: '2024-01-01' }).expect(400);

    const t1 = await newTask(A.session, { title: 'one', projectId, status: 'DONE' });
    await newTask(A.session, { title: 'two', projectId, status: 'TODO' });
    const detail = (await get(A.session, `/work/projects/${projectId}`).expect(200)).body;
    assert.equal(detail.stats.tasks.total, 2);
    assert.equal(detail.stats.tasks.DONE, 1);
    assert.equal(detail.stats.progress, 50);
    assert.ok(t1.completedAt);

    await patch(A.session, `/work/projects/${projectId}`, { isArchived: true }).expect(200);
    assert.ok(!(await get(A.session, `/work/projects?q=${RUN}`).expect(200)).body.items.some((p: { id: string }) => p.id === projectId));
    assert.ok((await get(A.session, `/work/projects?q=${RUN}&archived=true`).expect(200)).body.items.some((p: { id: string }) => p.id === projectId));
    await patch(A.session, `/work/projects/${projectId}`, { isArchived: false }).expect(200);
  });

  it('manages members (unique, manager cannot be removed) and milestones (completion, invoice link validation)', async () => {
    const add = await post(A.session, `/work/projects/${projectId}/members`, { userId: accountant.userId, role: 'viewer', hourlyRate: '50' }).expect(201);
    assert.equal(add.body.members.find((m: { userId: string }) => m.userId === accountant.userId).hourlyRate, '50.0000');
    assert.equal((await post(A.session, `/work/projects/${projectId}/members`, { userId: accountant.userId }).expect(409)).body.code, 'DUPLICATE');
    assert.equal((await post(A.session, `/work/projects/${projectId}/members`, { userId: B.userId }).expect(400)).body.code, 'USER_NOT_IN_ORGANIZATION');
    await patch(A.session, `/work/projects/${projectId}/members/${accountant.userId}`, { role: 'member' }).expect(200);
    assert.equal((await del(A.session, `/work/projects/${projectId}/members/${staff.userId}`).expect(409)).body.code, 'MEMBER_IS_MANAGER');
    await del(A.session, `/work/projects/${projectId}/members/${accountant.userId}`).expect(204);

    const ms = (await post(A.session, `/work/projects/${projectId}/milestones`, { name: 'Design', dueDate: '2025-02-01', billAmount: '1500' }).expect(201)).body;
    assert.equal(ms.status, 'PENDING');
    assert.equal(ms.billAmount, '1500.0000');
    const done = (await patch(A.session, `/work/projects/${projectId}/milestones/${ms.id}`, { status: 'COMPLETED' }).expect(200)).body;
    assert.ok(done.completedAt);
    const back = (await patch(A.session, `/work/projects/${projectId}/milestones/${ms.id}`, { status: 'PENDING' }).expect(200)).body;
    assert.equal(back.completedAt, null);
    assert.equal((await patch(A.session, `/work/projects/${projectId}/milestones/${ms.id}`, { invoiceId: 'nope' }).expect(400)).body.code, 'INVOICE_NOT_FOUND');
    const list = (await get(A.session, `/work/projects/${projectId}/milestones`).expect(200)).body;
    assert.equal(list.items.length, 1);
    await del(A.session, `/work/projects/${projectId}/milestones/${ms.id}`).expect(204);
  });

  it('refuses to delete a project that has time; deletes an empty one', async () => {
    const empty = (await post(A.session, '/work/projects', { name: `${RUN} empty` }).expect(201)).body;
    await del(A.session, `/work/projects/${empty.id}`).expect(204);
    await get(A.session, `/work/projects/${empty.id}`).expect(404);

    const used = (await post(A.session, '/work/projects', { name: `${RUN} used` }).expect(201)).body;
    await post(staff.session, '/work/time-entries', { workDate: '2025-02-03', durationMinutes: 30, projectId: used.id }).expect(201);
    assert.equal((await del(A.session, `/work/projects/${used.id}`).expect(409)).body.code, 'PROJECT_IN_USE');
  });

  it('STAFF can read projects but not create / update / delete; CLIENT and anonymous are denied', async () => {
    await get(staff.session, '/work/projects').expect(200);
    await get(staff.session, `/work/projects/${projectId}`).expect(200);
    assert.equal((await post(staff.session, '/work/projects', { name: 'nope' }).expect(403)).body.code, 'MISSING_PERMISSION');
    await patch(staff.session, `/work/projects/${projectId}`, { name: 'x' }).expect(403);
    await del(staff.session, `/work/projects/${projectId}`).expect(403);
    await get(client.session, '/work/projects').expect(403);
    await get(client.session, '/work/tasks').expect(403);
    await t.http.get('/api/work/projects').expect(401);
  });

  it('lists project invoices only for callers who can read invoices', async () => {
    await get(A.session, `/work/projects/${projectId}/invoices`).expect(200);
    await get(staff.session, `/work/projects/${projectId}/invoices`).expect(403);
  });
});

// =====================================================================================================
describe('Work: tasks', () => {
  it('maintains completedAt exactly when status is DONE (create, patch, move)', async () => {
    const done = await newTask(A.session, { title: `${RUN} born done`, status: 'DONE' });
    assert.ok(done.completedAt, 'created as DONE: completedAt set');
    const reopened = (await patch(A.session, `/work/tasks/${done.id}`, { status: 'IN_PROGRESS' }).expect(200)).body;
    assert.equal(reopened.completedAt, null);
    const again = (await patch(A.session, `/work/tasks/${done.id}`, { status: 'DONE' }).expect(200)).body;
    assert.ok(again.completedAt);
    const stamp = again.completedAt;
    const same = (await patch(A.session, `/work/tasks/${done.id}`, { status: 'DONE', title: 'renamed' }).expect(200)).body;
    assert.equal(same.completedAt, stamp, 'staying DONE keeps the original completion time');
    const moved = (await post(A.session, `/work/tasks/${done.id}/move`, { status: 'REVIEW' }).expect(200)).body;
    assert.equal(moved.status, 'REVIEW');
    assert.equal(moved.completedAt, null);
    const back = (await post(A.session, `/work/tasks/${done.id}/move`, { status: 'DONE' }).expect(200)).body;
    assert.ok(back.completedAt);
    const row = await t.prisma.task.findUniqueOrThrow({ where: { id: done.id } });
    assert.equal(row.status, 'DONE');
    assert.ok(row.completedAt);
  });

  it('orders a column by fractional position, including thousands of halvings (renormalisation)', async () => {
    const proj = (await post(A.session, '/work/projects', { name: `${RUN} order` }).expect(201)).body;
    const col = `${RUN}-col`;
    const a = await newTask(A.session, { title: 'a', projectId: proj.id, status: 'BACKLOG', labels: [col] });
    const b = await newTask(A.session, { title: 'b', projectId: proj.id, status: 'BACKLOG', labels: [col] });
    const c = await newTask(A.session, { title: 'c', projectId: proj.id, status: 'BACKLOG', labels: [col] });
    const order = async () => (await get(A.session, `/work/tasks/board?projectId=${proj.id}`).expect(200)).body.columns.BACKLOG as { id: string; title: string; position: number }[];

    assert.deepEqual((await order()).map((x) => x.title), ['a', 'b', 'c']);
    await post(A.session, `/work/tasks/${c.id}/move`, { status: 'BACKLOG', afterId: a.id, beforeId: b.id }).expect(200);
    assert.deepEqual((await order()).map((x) => x.title), ['a', 'c', 'b'], 'moved between a and b');
    await post(A.session, `/work/tasks/${c.id}/move`, { status: 'BACKLOG', beforeId: a.id }).expect(200);
    assert.deepEqual((await order()).map((x) => x.title), ['c', 'a', 'b'], 'moved to the top');
    await post(A.session, `/work/tasks/${c.id}/move`, { status: 'BACKLOG' }).expect(200);
    assert.deepEqual((await order()).map((x) => x.title), ['a', 'b', 'c'], 'no anchor = bottom');

    // 45 inserts right after `a`: the gap halves each time and must trigger a re-spacing without losing order.
    const ids: string[] = [];
    for (let i = 0; i < 45; i++) {
      const n = await newTask(A.session, { title: `n${i}`, projectId: proj.id, status: 'BACKLOG' });
      await post(A.session, `/work/tasks/${n.id}/move`, { status: 'BACKLOG', afterId: a.id }).expect(200);
      ids.push(n.id);
    }
    const final = await order();
    assert.deepEqual(final.slice(0, 1).map((x) => x.title), ['a']);
    assert.deepEqual(final.slice(1, 46).map((x) => x.id), [...ids].reverse(), 'each new task sits directly after a');
    assert.deepEqual(final.slice(46).map((x) => x.title), ['b', 'c']);
    for (let i = 1; i < final.length; i++) assert.ok(final[i]!.position > final[i - 1]!.position, 'positions are strictly increasing');
  });

  it('moves between columns: status changes, goes to the anchor position, stale anchors fall back to the bottom', async () => {
    const proj = (await post(A.session, '/work/projects', { name: `${RUN} cols` }).expect(201)).body;
    const x = await newTask(A.session, { title: 'x', projectId: proj.id, status: 'TODO' });
    const y1 = await newTask(A.session, { title: 'y1', projectId: proj.id, status: 'IN_PROGRESS' });
    const y2 = await newTask(A.session, { title: 'y2', projectId: proj.id, status: 'IN_PROGRESS' });
    const m = (await post(A.session, `/work/tasks/${x.id}/move`, { status: 'IN_PROGRESS', afterId: y1.id }).expect(200)).body;
    assert.equal(m.status, 'IN_PROGRESS');
    const board = (await get(A.session, `/work/tasks/board?projectId=${proj.id}`).expect(200)).body;
    assert.deepEqual(board.columns.IN_PROGRESS.map((r: { title: string }) => r.title), ['y1', 'x', 'y2']);
    assert.equal(board.totals.TODO, 0);
    await post(A.session, `/work/tasks/${x.id}/move`, { status: 'TODO', afterId: y2.id }).expect(200); // y2 is not in TODO: bottom
    await post(A.session, `/work/tasks/${x.id}/move`, { status: 'NOPE' }).expect(400);
    await post(A.session, `/work/tasks/${x.id}/move`, { status: 'DONE', afterId: y1.id, beforeId: y1.id }).expect(400);
  });

  it('supports subtasks (one level), labels, estimate, assignee validation, comments and logged time', async () => {
    const proj = (await post(A.session, '/work/projects', { name: `${RUN} subs` }).expect(201)).body;
    const parent = await newTask(A.session, { title: 'parent', projectId: proj.id, labels: ['a', 'a', 'b'], estimateMinutes: 90, assigneeId: staff.userId });
    assert.deepEqual(parent.labels, ['a', 'b'], 'labels are de-duplicated');
    assert.equal(parent.estimateMinutes, 90);
    const sub = await newTask(A.session, { title: 'sub', parentTaskId: parent.id });
    assert.equal(sub.projectId, proj.id, 'subtask inherits the parent project');
    assert.equal((await post(A.session, '/work/tasks', { title: 'deep', parentTaskId: sub.id }).expect(400)).body.code, 'SUBTASK_DEPTH');
    assert.equal((await patch(A.session, `/work/tasks/${sub.id}`, { projectId: null }).expect(400)).body.code, 'SUBTASK_LOCKED');
    await patch(A.session, `/work/tasks/${sub.id}`, { status: 'DONE' }).expect(200);
    const detail = (await get(A.session, `/work/tasks/${parent.id}`).expect(200)).body;
    assert.equal(detail.subtasks.length, 1);
    assert.equal(detail.subtaskCount, 1);
    assert.equal(detail.doneSubtaskCount, 1);
    // top-level lists hide subtasks unless asked
    assert.ok(!(await get(A.session, `/work/tasks?projectId=${proj.id}`).expect(200)).body.items.some((r: { id: string }) => r.id === sub.id));
    assert.ok((await get(A.session, `/work/tasks?projectId=${proj.id}&includeSubtasks=true`).expect(200)).body.items.some((r: { id: string }) => r.id === sub.id));

    assert.equal((await post(A.session, '/work/tasks', { title: 'x', assigneeId: B.userId }).expect(400)).body.code, 'USER_NOT_IN_ORGANIZATION');
    assert.equal((await post(A.session, '/work/tasks', { title: 'x', projectId: 'nope' }).expect(400)).body.code, 'PROJECT_NOT_FOUND');
    await post(A.session, '/work/tasks', { title: 'x', dueDate: '2025-05-01', startDate: '2025-06-01' }).expect(400);
    await post(A.session, '/work/tasks', { title: '' }).expect(400);
    await post(A.session, '/work/tasks', { title: 'x', priority: 'WHENEVER' }).expect(400);
    await post(A.session, '/work/tasks', { title: 'x', estimateMinutes: -1 }).expect(400);

    const c = (await post(staff.session, `/work/tasks/${parent.id}/comments`, { body: 'looks good' }).expect(201)).body;
    assert.equal(c.userId, staff.userId);
    await post(staff.session, `/work/tasks/${parent.id}/comments`, { body: '' }).expect(400);
    await del(A.session, `/work/tasks/${parent.id}/comments/${c.id}`).expect(204); // OWNER may delete others' comments
    const c2 = (await post(A.session, `/work/tasks/${parent.id}/comments`, { body: 'mine' }).expect(201)).body;
    await del(staff.session, `/work/tasks/${parent.id}/comments/${c2.id}`).expect(204); // STAFF holds task:delete

    await post(staff.session, '/work/time-entries', { workDate: '2025-03-03', durationMinutes: 45, taskId: parent.id }).expect(201);
    const withTime = (await get(A.session, `/work/tasks/${parent.id}`).expect(200)).body;
    assert.equal(withTime.loggedMinutes, 45);
    // deleting a task with only draft time detaches the time; the parent takes its subtasks along
    await del(A.session, `/work/tasks/${parent.id}`).expect(204);
    await get(A.session, `/work/tasks/${sub.id}`).expect(404);
  });

  it('filters by assignee (me), status list, priority, due window and search', async () => {
    const proj = (await post(A.session, '/work/projects', { name: `${RUN} filters` }).expect(201)).body;
    const late = await newTask(A.session, { title: `${RUN} late`, projectId: proj.id, dueDate: '2020-01-01', priority: 'URGENT', assigneeId: A.userId });
    await newTask(A.session, { title: `${RUN} nodue`, projectId: proj.id, assigneeId: staff.userId, status: 'IN_PROGRESS' });
    const q = async (qs: string) => (await get(A.session, `/work/tasks?projectId=${proj.id}&${qs}`).expect(200)).body;
    assert.deepEqual((await q('due=overdue')).items.map((r: { id: string }) => r.id), [late.id]);
    assert.equal((await q('due=none')).meta.total, 1);
    assert.deepEqual((await q('assigneeId=me')).items.map((r: { id: string }) => r.id), [late.id]);
    assert.equal((await q('status=IN_PROGRESS,REVIEW')).meta.total, 1);
    assert.equal((await q('priority=URGENT')).meta.total, 1);
    assert.equal((await q(`q=${RUN}%20nodue`)).meta.total, 1);
    assert.equal((await q('unassigned=true')).meta.total, 0);
    await get(A.session, `/work/tasks?projectId=${proj.id}&status=BOGUS`).expect(400);
    await get(A.session, `/work/tasks?projectId=${proj.id}&due=someday`).expect(400);
    assert.equal((await get(staff.session, `/work/tasks?projectId=${proj.id}&assigneeId=me`).expect(200)).body.items.length, 1, 'STAFF "my tasks"');
  });

  it('STAFF can work tasks; ACCOUNTANT (no task permissions) cannot', async () => {
    const tk = await newTask(staff.session, { title: `${RUN} staff task` });
    await patch(staff.session, `/work/tasks/${tk.id}`, { priority: 'HIGH' }).expect(200);
    await post(staff.session, `/work/tasks/${tk.id}/move`, { status: 'REVIEW' }).expect(200);
    await del(staff.session, `/work/tasks/${tk.id}`).expect(204);
    await get(accountant.session, '/work/tasks').expect(403);
    await post(accountant.session, '/work/tasks', { title: 'x' }).expect(403);
  });
});

// =====================================================================================================
describe('Work: timer, entries and approval', () => {
  it('allows only ONE running timer per user even under a race', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => post(A.session, '/work/timer/start', { description: 'race' })));
    const ok = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    assert.equal(ok.length, 1, 'exactly one start wins');
    assert.deepEqual(results.filter((r) => r.status !== 201 && r.status !== 409).map((r) => [r.status, r.body]), [], 'only 201 / 409 are acceptable outcomes');
    assert.equal(conflicts.length, 7);
    assert.ok(conflicts.every((r) => r.body.code === 'TIMER_ALREADY_RUNNING'));
    const running = await t.prisma.timeEntry.count({ where: { organizationId: A.orgId, userId: A.userId, startedAt: { not: null }, endedAt: null } });
    assert.equal(running, 1);

    // another user runs their own timer independently
    await post(staff.session, '/work/timer/start', {}).expect(201);
    const cur = (await get(A.session, '/work/timer').expect(200)).body;
    assert.equal(cur.timer.running, true);

    const stopped = (await post(A.session, '/work/timer/stop').expect(200)).body;
    assert.ok(stopped.durationMinutes >= 1, 'at least one minute is recorded');
    assert.equal(stopped.running, false);
    assert.ok(stopped.endedAt);
    assert.equal((await post(A.session, '/work/timer/stop').expect(404)).body.code, 'NOT_FOUND');
    assert.equal((await get(A.session, '/work/timer').expect(200)).body.timer, null);
    await post(A.session, '/work/timer/start', {}).expect(201); // can start again after stopping
    await del(A.session, '/work/timer').expect(204);
    await del(A.session, '/work/timer').expect(404);
    await post(staff.session, '/work/timer/stop').expect(200);
    assert.equal((await post(A.session, '/work/timer/start', { projectId: 'nope' }).expect(400)).body.code, 'PROJECT_NOT_FOUND');
  });

  it('logs, edits and deletes own entries with validation; the 24h/day cap holds; others cannot edit', async () => {
    const proj = (await post(A.session, '/work/projects', { name: `${RUN} timeproj`, billingType: 'TIME_AND_MATERIAL', hourlyRate: '60' }).expect(201)).body;
    const task = await newTask(A.session, { title: 'timed', projectId: proj.id });
    const e = (await post(staff.session, '/work/time-entries', { workDate: '2025-04-01', durationMinutes: 90, taskId: task.id, description: 'dev' }).expect(201)).body;
    assert.equal(e.projectId, proj.id, "the task's project is used");
    assert.equal(e.isBillable, true, 'T&M project defaults to billable');
    assert.equal(e.status, 'DRAFT');
    const nb = (await post(staff.session, '/work/time-entries', { workDate: '2025-04-01', durationMinutes: 10 }).expect(201)).body;
    assert.equal(nb.isBillable, false, 'no project: not billable');

    await post(staff.session, '/work/time-entries', { workDate: '2025-04-01', durationMinutes: 0 }).expect(400);
    await post(staff.session, '/work/time-entries', { workDate: '2025-04-01', durationMinutes: 1.5 }).expect(400);
    await post(staff.session, '/work/time-entries', { workDate: '2025-04-01', durationMinutes: 1441 }).expect(400);
    await post(staff.session, '/work/time-entries', { workDate: '2025-13-40', durationMinutes: 5 }).expect(400);
    assert.equal((await post(staff.session, '/work/time-entries', { workDate: '2025-04-01', durationMinutes: 1400 }).expect(422)).body.code, 'DAY_OVER_24H');
    assert.equal((await post(staff.session, '/work/time-entries', { workDate: '2025-04-02', durationMinutes: 5, taskId: task.id, projectId: 'x' }).expect(400)).body.code, 'PROJECT_TASK_MISMATCH');

    const upd = (await patch(staff.session, `/work/time-entries/${e.id}`, { durationMinutes: 120, description: 'more dev' }).expect(200)).body;
    assert.equal(upd.durationMinutes, 120);
    assert.equal((await patch(A.session, `/work/time-entries/${e.id}`, { durationMinutes: 5 }).expect(403)).body.code, 'NOT_YOUR_ENTRY');
    await del(staff.session, `/work/time-entries/${nb.id}`).expect(204);

    // visibility: STAFF only ever sees their own; an approver sees everyone's
    const mine = (await get(staff.session, '/work/time-entries?pageSize=100').expect(200)).body;
    assert.ok(mine.items.every((r: { userId: string }) => r.userId === staff.userId));
    await get(staff.session, `/work/time-entries?userId=${A.userId}`).expect(403);
    const all = (await get(A.session, `/work/time-entries?projectId=${proj.id}`).expect(200)).body;
    assert.ok(all.items.some((r: { id: string }) => r.id === e.id));
    assert.equal(all.totals.minutes, 120);
  });

  it('submit -> approve / reject workflow locks periods; only approvers may approve', async () => {
    const proj = (await post(A.session, '/work/projects', { name: `${RUN} wf`, billingType: 'TIME_AND_MATERIAL', hourlyRate: '40' }).expect(201)).body;
    const e1 = (await post(staff.session, '/work/time-entries', { workDate: '2025-05-05', durationMinutes: 60, projectId: proj.id }).expect(201)).body;
    const e2 = (await post(staff.session, '/work/time-entries', { workDate: '2025-05-06', durationMinutes: 30, projectId: proj.id }).expect(201)).body;
    const e3 = (await post(staff.session, '/work/time-entries', { workDate: '2025-05-20', durationMinutes: 30, projectId: proj.id }).expect(201)).body;

    assert.deepEqual((await post(staff.session, '/work/time-entries/submit', { from: '2025-05-05', to: '2025-05-11' }).expect(200)).body, { submitted: 2 });
    assert.equal((await patch(staff.session, `/work/time-entries/${e1.id}`, { durationMinutes: 5 }).expect(409)).body.code, 'ENTRY_LOCKED', 'submitted = locked');
    assert.equal((await t.prisma.timeEntry.findUniqueOrThrow({ where: { id: e3.id } })).status, 'DRAFT', 'outside the period');
    await post(staff.session, '/work/time-entries/submit', { from: '2025-05-11', to: '2025-05-05' }).expect(400);

    assert.equal((await post(staff.session, '/work/time-entries/approve', { ids: [e1.id] }).expect(403)).body.code, 'MISSING_PERMISSION');
    assert.equal((await post(staff.session, '/work/time-entries/reject', { ids: [e1.id] }).expect(403)).body.code, 'MISSING_PERMISSION');
    await post(A.session, '/work/time-entries/approve', { ids: [] }).expect(400);

    const rej = (await post(A.session, '/work/time-entries/reject', { ids: [e2.id] }).expect(200)).body;
    assert.deepEqual(rej, { rejected: 1, skipped: 0 });
    const app = (await post(A.session, '/work/time-entries/approve', { ids: [e1.id, e2.id, e3.id] }).expect(200)).body;
    assert.deepEqual(app, { approved: 1, skipped: 2 }, 'only SUBMITTED entries can be approved');
    const approved = await t.prisma.timeEntry.findUniqueOrThrow({ where: { id: e1.id } });
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.approvedById, A.userId);
    assert.equal(dec(approved.hourlyRate).toFixed(4), '40.0000', 'rate snapshot taken at approval');
    assert.equal((await patch(staff.session, `/work/time-entries/${e1.id}`, { durationMinutes: 5 }).expect(409)).body.code, 'ENTRY_LOCKED');
    assert.equal((await del(staff.session, `/work/time-entries/${e1.id}`).expect(409)).body.code, 'ENTRY_LOCKED');

    // a rejected entry is editable again and returns to DRAFT
    const fixed = (await patch(staff.session, `/work/time-entries/${e2.id}`, { durationMinutes: 45 }).expect(200)).body;
    assert.equal(fixed.status, 'DRAFT');
    assert.equal(fixed.durationMinutes, 45);

    const week = (await get(staff.session, '/work/timesheets/week?weekStart=2025-05-07').expect(200)).body;
    assert.equal(week.weekStart, '2025-05-05', 'any day maps to its Monday');
    assert.equal(week.weekEnd, '2025-05-11');
    assert.equal(week.days.length, 7);
    assert.equal(week.entries.length, 2);
    assert.equal(week.totalMinutes, 105);
    assert.equal(week.submittable, 1);
    await get(staff.session, `/work/timesheets/week?userId=${A.userId}`).expect(403);
    await get(A.session, `/work/timesheets/week?userId=${staff.userId}&weekStart=2025-05-05`).expect(200);
  });
});

// =====================================================================================================
describe('Work: invoice from time (idempotent, race-safe, exact decimals)', () => {
  let customerId: string;
  let projectId: string;
  let taskId: string;

  async function approvedEntry(minutes: number, opts: { workDate: string; taskId?: string; projectId: string; billable?: boolean }) {
    const e = (await post(staff.session, '/work/time-entries', { workDate: opts.workDate, durationMinutes: minutes, projectId: opts.projectId, taskId: opts.taskId, isBillable: opts.billable ?? true }).expect(201)).body;
    return e.id as string;
  }
  async function approveAll(from: string, to: string, ids: string[]) {
    await post(staff.session, '/work/time-entries/submit', { from, to }).expect(200);
    await post(A.session, '/work/time-entries/approve', { ids }).expect(200);
  }

  it('previews and creates ONE draft invoice with exact amounts, marks entries BILLED, and never bills twice', async () => {
    customerId = (await newContact(A.session, 'Billed customer')).id;
    projectId = (await post(A.session, '/work/projects', { name: `${RUN} Billing`, contactId: customerId, billingType: 'TIME_AND_MATERIAL', hourlyRate: '85.25' }).expect(201)).body.id;
    taskId = (await newTask(A.session, { title: 'Build', projectId })).id;

    const e1 = await approvedEntry(90, { workDate: '2025-01-07', taskId, projectId });
    const e2 = await approvedEntry(15, { workDate: '2025-01-07', taskId, projectId });
    const e3 = await approvedEntry(45, { workDate: '2025-01-07', projectId });
    const nonBillable = await approvedEntry(30, { workDate: '2025-01-07', projectId, billable: false });
    await approveAll('2025-01-07', '2025-01-07', [e1, e2, e3, nonBillable]);
    const draft = await approvedEntry(60, { workDate: '2025-01-08', projectId }); // never submitted

    const pre = (await get(accountant.session, `/work/projects/${projectId}/unbilled`).expect(200)).body;
    assert.equal(pre.entryCount, 3);
    assert.equal(pre.minutes, 150);
    assert.equal(pre.estimatedAmount, '213.1250');
    assert.equal(pre.pendingApprovalMinutes, 60);

    const res = (await post(accountant.session, `/work/projects/${projectId}/bill-time`, { reference: 'PO-1' }).expect(201)).body;
    assert.equal(res.status, 'DRAFT');
    assert.equal(res.source, 'PROJECT_BILLING');
    assert.equal(res.projectId, projectId);
    assert.equal(res.contactId, customerId);
    assert.equal(res.lines.length, 2, 'one line per task/rate');
    const byQty = Object.fromEntries(res.lines.map((l: { quantity: string; unitPrice: string; lineTotal: string }) => [dec(l.quantity).toFixed(4), l]));
    assert.equal(dec(byQty['1.7500'].unitPrice).toFixed(4), '85.2500');
    assert.equal(dec(byQty['1.7500'].lineTotal).toFixed(4), '149.1875');
    assert.equal(dec(byQty['0.7500'].lineTotal).toFixed(4), '63.9375');
    assert.equal(dec(res.total).toFixed(4), '213.1250', 'total is exact, no float drift');
    assert.equal(dec(res.balanceDue).toFixed(4), '213.1250');
    assert.equal(res.billed.entries, 3);
    assert.equal(res.billed.minutes, 150);

    const rows = await t.prisma.timeEntry.findMany({ where: { id: { in: [e1, e2, e3, nonBillable, draft] } } });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    for (const id of [e1, e2, e3]) {
      assert.equal(by[id]!.status, 'BILLED');
      assert.ok(by[id]!.invoiceLineId);
    }
    assert.equal(by[e1]!.invoiceLineId, by[e2]!.invoiceLineId, 'same task + rate share a line');
    assert.notEqual(by[e1]!.invoiceLineId, by[e3]!.invoiceLineId);
    assert.equal(by[nonBillable]!.status, 'APPROVED');
    assert.equal(by[nonBillable]!.invoiceLineId, null);
    assert.equal(by[draft]!.status, 'DRAFT');

    // idempotent: the same request again finds nothing to bill and creates nothing
    const again = await post(accountant.session, `/work/projects/${projectId}/bill-time`, {}).expect(409);
    assert.equal(again.body.code, 'NOTHING_TO_BILL');
    assert.equal(await t.prisma.invoice.count({ where: { organizationId: A.orgId, projectId } }), 1);
    // billed entries are locked
    assert.equal((await patch(staff.session, `/work/time-entries/${e1}`, { durationMinutes: 1 }).expect(409)).body.code, 'ENTRY_LOCKED');
    // listed on the project's invoices tab
    const list = (await get(A.session, `/work/projects/${projectId}/invoices`).expect(200)).body;
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].id, res.id);
  });

  it('is safe under concurrent double-submit: exactly one invoice, every entry billed exactly once', async () => {
    const pid = (await post(A.session, '/work/projects', { name: `${RUN} Race`, contactId: customerId, billingType: 'TIME_AND_MATERIAL', hourlyRate: '100' }).expect(201)).body.id;
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(await approvedEntry(60, { workDate: '2025-02-10', projectId: pid }));
    await approveAll('2025-02-10', '2025-02-10', ids);

    const results = await Promise.all(Array.from({ length: 6 }, () => post(accountant.session, `/work/projects/${pid}/bill-time`, {})));
    const created = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status === 409);
    assert.equal(created.length, 1, 'exactly one request creates the invoice');
    assert.equal(refused.length, 5);
    assert.ok(refused.every((r) => r.body.code === 'NOTHING_TO_BILL'));
    const invoices = await t.prisma.invoice.findMany({ where: { organizationId: A.orgId, projectId: pid }, include: { lines: true } });
    assert.equal(invoices.length, 1);
    assert.equal(dec(invoices[0]!.total).toFixed(4), '400.0000');
    assert.equal(invoices[0]!.lines.reduce((s, l) => s.plus(l.quantity), dec(0)).toFixed(4), '4.0000');
    const entries = await t.prisma.timeEntry.findMany({ where: { id: { in: ids } } });
    assert.ok(entries.every((e) => e.status === 'BILLED' && e.invoiceLineId && invoices[0]!.lines.some((l) => l.id === e.invoiceLineId)));
  });

  it('a subset of entries can be billed; ineligible ids are rejected; a date window is honoured', async () => {
    const pid = (await post(A.session, '/work/projects', { name: `${RUN} Subset`, contactId: customerId, billingType: 'TIME_AND_MATERIAL', hourlyRate: '30.5' }).expect(201)).body.id;
    const a = await approvedEntry(120, { workDate: '2025-03-03', projectId: pid });
    const b = await approvedEntry(60, { workDate: '2025-03-20', projectId: pid });
    const notApproved = await approvedEntry(10, { workDate: '2025-03-21', projectId: pid });
    await post(staff.session, '/work/time-entries/submit', { from: '2025-03-03', to: '2025-03-20' }).expect(200);
    await post(A.session, '/work/time-entries/approve', { ids: [a, b] }).expect(200);

    const bad = await post(A.session, `/work/projects/${pid}/bill-time`, { entryIds: [a, notApproved] }).expect(422);
    assert.equal(bad.body.code, 'ENTRIES_NOT_BILLABLE');
    assert.deepEqual(bad.body.details.entryIds, [notApproved]);
    assert.equal(await t.prisma.invoice.count({ where: { organizationId: A.orgId, projectId: pid } }), 0, 'a refused request leaves nothing behind');

    const first = (await post(A.session, `/work/projects/${pid}/bill-time`, { from: '2025-03-01', to: '2025-03-10' }).expect(201)).body;
    assert.equal(dec(first.total).toFixed(4), '61.0000'); // 2h x 30.50
    const second = (await post(A.session, `/work/projects/${pid}/bill-time`, { entryIds: [b] }).expect(201)).body;
    assert.equal(dec(second.total).toFixed(4), '30.5000');
    assert.notEqual(first.id, second.id);
  });

  it('refuses unbillable situations with clear codes', async () => {
    const noRate = (await post(A.session, '/work/projects', { name: `${RUN} NoRate`, contactId: customerId, billingType: 'TIME_AND_MATERIAL' }).expect(201)).body.id;
    const e = await approvedEntry(30, { workDate: '2025-04-07', projectId: noRate });
    await approveAll('2025-04-07', '2025-04-07', [e]);
    assert.equal((await post(A.session, `/work/projects/${noRate}/bill-time`, {}).expect(422)).body.code, 'RATE_MISSING');
    assert.equal((await t.prisma.timeEntry.findUniqueOrThrow({ where: { id: e } })).status, 'APPROVED', 'rolled back');
    // a member rate makes it billable
    await post(A.session, `/work/projects/${noRate}/members`, { userId: staff.userId, hourlyRate: '20' }).expect(201);
    await post(A.session, `/work/projects/${noRate}/bill-time`, {}).expect(201);

    const fixed = (await post(A.session, '/work/projects', { name: `${RUN} Fixed`, contactId: customerId, billingType: 'FIXED_PRICE', fixedPrice: '5000' }).expect(201)).body.id;
    assert.equal((await post(A.session, `/work/projects/${fixed}/bill-time`, {}).expect(422)).body.code, 'PROJECT_NOT_TIME_AND_MATERIAL');
    const noCust = (await post(A.session, '/work/projects', { name: `${RUN} NoCust`, billingType: 'TIME_AND_MATERIAL', hourlyRate: '10' }).expect(201)).body.id;
    assert.equal((await post(A.session, `/work/projects/${noCust}/bill-time`, {}).expect(422)).body.code, 'PROJECT_NO_CUSTOMER');
    await post(A.session, `/work/projects/${noCust}/bill-time`, { from: '2025-05-02', to: '2025-05-01' }).expect(422);
    await post(A.session, `/work/projects/${noCust}/bill-time`, { from: 'yesterday' }).expect(400);
  });

  it('requires timesheet:bill and invoice:create; STAFF is denied', async () => {
    assert.equal((await post(staff.session, `/work/projects/${projectId}/bill-time`, {}).expect(403)).body.code, 'MISSING_PERMISSION');
    await get(staff.session, `/work/projects/${projectId}/unbilled`).expect(403);
    await get(client.session, `/work/projects/${projectId}/unbilled`).expect(403);
  });
});

// =====================================================================================================
describe('Work: calendar', () => {
  it('stores instants in UTC, answers range queries in org-local days (Asia/Dili, UTC+9)', async () => {
    // 2025-03-10T23:30Z is 2025-03-11 08:30 in Dili.
    const ev = (await post(A.session, '/work/calendar/events', { title: `${RUN} sync`, type: 'MEETING', startsAt: '2025-03-10T23:30:00Z', endsAt: '2025-03-11T00:30:00Z', location: 'HQ', attendeeUserIds: [staff.userId] }).expect(201)).body;
    assert.equal(ev.startDate, '2025-03-11');
    assert.equal(ev.startTime, '08:30');
    assert.equal(ev.endTime, '09:30');
    assert.equal(ev.timezone, 'Asia/Dili');
    const row = await t.prisma.calendarEvent.findUniqueOrThrow({ where: { id: ev.id } });
    assert.equal(row.startsAt.toISOString(), '2025-03-10T23:30:00.000Z');
    assert.equal(row.organizerId, A.userId);

    const ids = async (from: string, to: string, extra = '') => (await get(A.session, `/work/calendar?from=${from}&to=${to}${extra}`).expect(200)).body.events.map((e: { id: string }) => e.id);
    assert.ok((await ids('2025-03-11', '2025-03-11')).includes(ev.id));
    assert.ok(!(await ids('2025-03-10', '2025-03-10')).includes(ev.id), 'it is already the 11th in Dili');
    assert.ok(!(await ids('2025-03-12', '2025-03-20')).includes(ev.id));
    assert.ok((await ids('2025-03-01', '2025-03-31')).includes(ev.id));
    assert.ok((await ids('2025-03-01', '2025-03-31', '&mine=true')).includes(ev.id), 'the organizer sees it under "mine"');
    assert.ok((await get(staff.session, '/work/calendar?from=2025-03-01&to=2025-03-31&mine=true').expect(200)).body.events.some((e: { id: string }) => e.id === ev.id), 'attendees see it under "mine"');
  });

  it('handles all-day and multi-day events (inclusive end date) and updates / deletes', async () => {
    const ad = (await post(A.session, '/work/calendar/events', { title: `${RUN} offsite`, allDay: true, startDate: '2025-04-14', endDate: '2025-04-16', type: 'OTHER' }).expect(201)).body;
    assert.equal(ad.startDate, '2025-04-14');
    assert.equal(ad.endDate, '2025-04-16');
    assert.equal(ad.startTime, null);
    const row = await t.prisma.calendarEvent.findUniqueOrThrow({ where: { id: ad.id } });
    assert.equal(row.startsAt.toISOString(), '2025-04-13T15:00:00.000Z', 'local midnight in UTC');
    assert.equal(row.endsAt.toISOString(), '2025-04-16T15:00:00.000Z', 'exclusive end');
    const ids = async (from: string, to: string) => (await get(A.session, `/work/calendar?from=${from}&to=${to}&layers=events`).expect(200)).body.events.map((e: { id: string }) => e.id);
    assert.ok((await ids('2025-04-15', '2025-04-15')).includes(ad.id), 'middle day');
    assert.ok((await ids('2025-04-16', '2025-04-16')).includes(ad.id), 'last day');
    assert.ok(!(await ids('2025-04-17', '2025-04-17')).includes(ad.id));
    assert.ok(!(await ids('2025-04-13', '2025-04-13')).includes(ad.id));

    const moved = (await patch(A.session, `/work/calendar/events/${ad.id}`, { startDate: '2025-04-20', endDate: '2025-04-20' }).expect(200)).body;
    assert.equal(moved.startDate, '2025-04-20');
    assert.equal(moved.endDate, '2025-04-20');
    const timed = (await patch(A.session, `/work/calendar/events/${ad.id}`, { allDay: false, startsAt: '2025-04-20T01:00:00Z', endsAt: '2025-04-20T02:00:00Z', title: 'renamed' }).expect(200)).body;
    assert.equal(timed.allDay, false);
    assert.equal(timed.startTime, '10:00');
    assert.equal((await patch(A.session, `/work/calendar/events/${ad.id}`, { allDay: true, startDate: '2025-05-02', endDate: '2025-05-01' }).expect(400)).body.code, 'INVALID_EVENT_TIME');
    await del(A.session, `/work/calendar/events/${ad.id}`).expect(204);
    await get(A.session, `/work/calendar/events/${ad.id}`).expect(404);
    await del(A.session, `/work/calendar/events/${ad.id}`).expect(404);
  });

  it('validates events and ranges', async () => {
    await post(A.session, '/work/calendar/events', { title: 'x', startsAt: '2025-03-10T10:00:00Z', endsAt: '2025-03-10T09:00:00Z' }).expect(400);
    assert.equal((await post(A.session, '/work/calendar/events', { title: 'x' }).expect(400)).body.code, 'EVENT_TIMES_REQUIRED');
    assert.equal((await post(A.session, '/work/calendar/events', { title: 'x', allDay: true }).expect(400)).body.code, 'EVENT_DATES_REQUIRED');
    await post(A.session, '/work/calendar/events', { title: '', startsAt: '2025-03-10T10:00:00Z', endsAt: '2025-03-10T11:00:00Z' }).expect(400);
    await post(A.session, '/work/calendar/events', { title: 'x', startsAt: 'next tuesday', endsAt: 'later' }).expect(400);
    await post(A.session, '/work/calendar/events', { title: 'x', type: 'PARTY', startsAt: '2025-03-10T10:00:00Z', endsAt: '2025-03-10T11:00:00Z' }).expect(400);
    assert.equal((await post(A.session, '/work/calendar/events', { title: 'x', startsAt: '2025-03-10T10:00:00Z', endsAt: '2025-03-10T11:00:00Z', attendeeUserIds: [B.userId] }).expect(400)).body.code, 'USER_NOT_IN_ORGANIZATION');
    assert.equal((await get(A.session, '/work/calendar?from=2025-01-01&to=2025-06-01').expect(400)).body.code, 'RANGE_TOO_LARGE');
    assert.equal((await get(A.session, '/work/calendar?from=2025-02-01&to=2025-01-01').expect(400)).body.code, 'INVALID_RANGE');
    await get(A.session, '/work/calendar?from=2025-02-01').expect(400);
    await get(A.session, '/work/calendar?from=2025-02-01&to=2025-02-10&layers=bogus').expect(400);
  });

  it('adds task due dates and milestone dates as toggleable layers', async () => {
    const proj = (await post(A.session, '/work/projects', { name: `${RUN} cal` }).expect(201)).body;
    const task = await newTask(A.session, { title: `${RUN} due`, projectId: proj.id, dueDate: '2025-06-10' });
    const ms = (await post(A.session, `/work/projects/${proj.id}/milestones`, { name: 'Launch', dueDate: '2025-06-12' }).expect(201)).body;
    const all = (await get(A.session, '/work/calendar?from=2025-06-01&to=2025-06-30').expect(200)).body;
    assert.ok(all.tasks.some((x: { id: string; dueDate: string }) => x.id === task.id && x.dueDate === '2025-06-10'));
    assert.ok(all.milestones.some((x: { id: string }) => x.id === ms.id));
    const only = (await get(A.session, '/work/calendar?from=2025-06-01&to=2025-06-30&layers=events').expect(200)).body;
    assert.equal(only.tasks.length, 0);
    assert.equal(only.milestones.length, 0);
    assert.equal(only.layers.tasks, false);
    const win = (await get(A.session, '/work/calendar?from=2025-06-11&to=2025-06-11&layers=tasks,milestones').expect(200)).body;
    assert.equal(win.tasks.length, 0);
    // STAFF lacks nothing here (task:read, project:read), HR-less roles lose the layers they cannot read
    assert.ok((await get(staff.session, '/work/calendar?from=2025-06-01&to=2025-06-30').expect(200)).body.tasks.some((x: { id: string }) => x.id === task.id));
  });

  it('STAFF manage events; CLIENT is denied', async () => {
    const e = (await post(staff.session, '/work/calendar/events', { title: `${RUN} staff`, startsAt: '2025-07-01T01:00:00Z', endsAt: '2025-07-01T02:00:00Z' }).expect(201)).body;
    await patch(staff.session, `/work/calendar/events/${e.id}`, { title: 'x' }).expect(200);
    await del(staff.session, `/work/calendar/events/${e.id}`).expect(204);
    await get(client.session, '/work/calendar?from=2025-07-01&to=2025-07-02').expect(403);
    await get(accountant.session, '/work/calendar?from=2025-07-01&to=2025-07-02').expect(403);
  });
});

// =====================================================================================================
describe('Work: contracts', () => {
  let customerId: string;
  let contractId: string;
  const today = new Date();
  const inDays = (n: number) => new Date(today.getTime() + n * 86_400_000).toISOString().slice(0, 10);

  it('creates a numbered contract with an exact decimal value and validates input', async () => {
    customerId = (await newContact(A.session, 'Contract customer')).id;
    const c = (await post(A.session, '/work/contracts', { title: `${RUN} MSA`, contactId: customerId, value: '12345.6', startDate: inDays(-10), endDate: inDays(10), renewalDate: inDays(5), autoRenew: true, body: 'Terms and conditions.' }).expect(201)).body;
    contractId = c.id;
    assert.match(c.number, /^CTR-\d+$/);
    assert.equal(c.status, 'DRAFT');
    assert.equal(c.value, '12345.6000');
    assert.equal(c.currencyCode, 'USD');
    assert.equal(c.autoRenew, true);
    assert.deepEqual(c.allowedTransitions, ['SENT', 'ACTIVE', 'TERMINATED']);
    await post(A.session, '/work/contracts', { title: 'x', contactId: customerId, value: '12.12345' }).expect(400);
    await post(A.session, '/work/contracts', { title: 'x', contactId: customerId, value: '-1' }).expect(400);
    await post(A.session, '/work/contracts', { title: '', contactId: customerId }).expect(400);
    assert.equal((await post(A.session, '/work/contracts', { title: 'x', contactId: 'nope' }).expect(400)).body.code, 'CONTACT_NOT_FOUND');
    assert.equal((await post(A.session, '/work/contracts', { title: 'x', contactId: customerId, projectId: 'nope' }).expect(400)).body.code, 'PROJECT_NOT_FOUND');
    assert.equal((await post(A.session, '/work/contracts', { title: 'x', contactId: customerId, startDate: '2025-02-01', endDate: '2025-01-01' }).expect(400)).body.code, 'INVALID_DATES');
  });

  it('enforces the status workflow, signer name and locks terms once signed', async () => {
    const st = (s: string, extra: object = {}) => post(A.session, `/work/contracts/${contractId}/status`, { status: s, ...extra });
    const bad = await st('SIGNED').expect(409);
    assert.equal(bad.body.code, 'INVALID_STATUS_TRANSITION');
    await st('NOPE').expect(400);
    assert.equal((await st('SENT').expect(200)).body.status, 'SENT');
    assert.equal((await st('SIGNED').expect(400)).body.code, 'SIGNER_REQUIRED');
    const signed = (await st('SIGNED', { signedByName: 'Jane Customer' }).expect(200)).body;
    assert.equal(signed.status, 'SIGNED');
    assert.equal(signed.signedByName, 'Jane Customer');
    assert.ok(signed.signedAt);
    assert.equal((await patch(A.session, `/work/contracts/${contractId}`, { value: '1' }).expect(409)).body.code, 'CONTRACT_TERMS_LOCKED');
    assert.equal((await patch(A.session, `/work/contracts/${contractId}`, { body: 'changed' }).expect(409)).body.code, 'CONTRACT_TERMS_LOCKED');
    await patch(A.session, `/work/contracts/${contractId}`, { endDate: inDays(12) }).expect(200); // dates remain editable (renewal)
    assert.equal((await st('ACTIVE').expect(200)).body.status, 'ACTIVE');
    assert.equal((await del(A.session, `/work/contracts/${contractId}`).expect(409)).body.code, 'CONTRACT_NOT_DRAFT');
  });

  it('flags expiring-soon contracts and filters by them', async () => {
    const expiring = (await get(A.session, '/work/contracts?expiring=true').expect(200)).body;
    const mine = expiring.items.find((c: { id: string }) => c.id === contractId);
    assert.ok(mine, 'ACTIVE with an end date in 12 days is expiring soon');
    assert.equal(mine.expiringSoon, true);
    assert.equal(mine.daysToExpiry, 12);
    assert.equal((await get(A.session, '/work/contracts?expiring=true&days=5').expect(200)).body.items.some((c: { id: string }) => c.id === contractId), false);

    const far = (await post(A.session, '/work/contracts', { title: `${RUN} far`, contactId: customerId, endDate: inDays(200) }).expect(201)).body;
    await post(A.session, `/work/contracts/${far.id}/status`, { status: 'ACTIVE' }).expect(200);
    const past = (await post(A.session, '/work/contracts', { title: `${RUN} past`, contactId: customerId, endDate: inDays(-3) }).expect(201)).body;
    await post(A.session, `/work/contracts/${past.id}/status`, { status: 'ACTIVE' }).expect(200);
    const list = (await get(A.session, `/work/contracts?q=${RUN}&pageSize=100`).expect(200)).body.items as { id: string; expiringSoon: boolean; pastEnd: boolean }[];
    assert.equal(list.find((c) => c.id === far.id)!.expiringSoon, false);
    assert.equal(list.find((c) => c.id === past.id)!.pastEnd, true, 'active past its end date is flagged');
    assert.ok(!(await get(A.session, '/work/contracts?expiring=true').expect(200)).body.items.some((c: { id: string }) => c.id === past.id));

    // workflow tail: expire, renew, terminate (final)
    await post(A.session, `/work/contracts/${past.id}/status`, { status: 'EXPIRED' }).expect(200);
    await post(A.session, `/work/contracts/${past.id}/status`, { status: 'ACTIVE' }).expect(200);
    await post(A.session, `/work/contracts/${past.id}/status`, { status: 'TERMINATED' }).expect(200);
    assert.equal((await post(A.session, `/work/contracts/${past.id}/status`, { status: 'ACTIVE' }).expect(409)).body.code, 'INVALID_STATUS_TRANSITION');
    assert.equal((await patch(A.session, `/work/contracts/${past.id}`, { title: 'x' }).expect(409)).body.code, 'CONTRACT_CLOSED');
  });

  it('filters by status / customer, deletes drafts, and denies STAFF and CLIENT', async () => {
    assert.ok((await get(A.session, '/work/contracts?status=ACTIVE').expect(200)).body.items.every((c: { status: string }) => c.status === 'ACTIVE'));
    assert.ok((await get(A.session, `/work/contracts?contactId=${customerId}`).expect(200)).body.items.length >= 3);
    const draft = (await post(A.session, '/work/contracts', { title: `${RUN} disposable`, contactId: customerId }).expect(201)).body;
    await del(A.session, `/work/contracts/${draft.id}`).expect(204);
    await get(A.session, `/work/contracts/${draft.id}`).expect(404);
    assert.equal((await get(staff.session, '/work/contracts').expect(403)).body.code, 'MISSING_PERMISSION');
    await post(staff.session, '/work/contracts', { title: 'x', contactId: customerId }).expect(403);
    await get(client.session, '/work/contracts').expect(403);
    await get(accountant.session, '/work/contracts').expect(200); // ACCOUNTANT reads contracts
    await post(accountant.session, '/work/contracts', { title: 'x', contactId: customerId }).expect(403);
  });
});

// =====================================================================================================
describe('Work: vault (encryption at rest, reveal audit)', () => {
  const SECRET = `s3cr3t-${RUN}-p@ssw0rd!`;
  let itemId: string;

  it('encrypts at rest: the database never holds the plaintext and responses never carry it', async () => {
    const res = await post(A.session, '/work/vault', { name: `${RUN} prod db`, type: 'LOGIN', url: 'https://db.example.test', username: 'admin', secret: SECRET }).expect(201);
    itemId = res.body.id;
    assert.ok(!JSON.stringify(res.body).includes(SECRET), 'create response has no secret');
    assert.equal(res.body.ciphertext, undefined);
    assert.equal(res.body.iv, undefined);
    assert.equal(res.body.authTag, undefined);
    assert.equal(res.body.username, 'admin');
    assert.equal(res.body.hasSecret, true);

    const row = await t.prisma.vaultItem.findUniqueOrThrow({ where: { id: itemId } });
    const raw = JSON.stringify(row);
    assert.ok(!raw.includes(SECRET), 'plaintext absent from the raw row');
    assert.ok(!raw.includes(Buffer.from(SECRET).toString('base64')), 'base64 of the plaintext absent');
    assert.ok(!raw.includes(Buffer.from(SECRET).toString('base64url')), 'base64url of the plaintext absent');
    assert.ok(row.ciphertext.length > 0 && row.iv.length > 0 && row.authTag.length > 0);
    assert.equal(Buffer.from(row.iv, 'base64url').length, 12, '96-bit GCM nonce');
    assert.equal(Buffer.from(row.authTag, 'base64url').length, 16, '128-bit GCM tag');
    assert.ok(row.keyVersion >= 1);
    // also check the full-table text so nothing (e.g. a log column) leaked it
    const likeRows = await t.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM "VaultItem" WHERE "organizationId" = ${A.orgId} AND ("ciphertext" LIKE ${`%${SECRET}%`} OR "name" LIKE ${`%${SECRET}%`})`;
    assert.equal(Number(likeRows[0]!.n), 0);

    // a second item with the same secret gets a different nonce and ciphertext
    const twin = (await post(A.session, '/work/vault', { name: `${RUN} twin`, secret: SECRET }).expect(201)).body;
    const twinRow = await t.prisma.vaultItem.findUniqueOrThrow({ where: { id: twin.id } });
    assert.notEqual(twinRow.ciphertext, row.ciphertext);
    assert.notEqual(twinRow.iv, row.iv);
  });

  it('list and detail return metadata only', async () => {
    const list = await get(A.session, `/work/vault?q=${RUN}&pageSize=100`).expect(200);
    assert.ok(list.body.items.some((i: { id: string }) => i.id === itemId));
    assert.ok(!JSON.stringify(list.body).includes(SECRET));
    assert.ok(!/ciphertext|authTag|"iv"|"secret"/.test(JSON.stringify(list.body)), 'no secret-bearing field names in list');
    const one = await get(A.session, `/work/vault/${itemId}`).expect(200);
    assert.ok(!/ciphertext|authTag|"iv"|"secret"/.test(JSON.stringify(one.body)));
    assert.deepEqual(one.body.shares, []);
    assert.equal((await get(A.session, `/work/vault?q=${RUN}&type=SERVER`).expect(200)).body.meta.total, 0);
  });

  it('reveal returns the secret with no-store, and EVERY reveal is audited', async () => {
    const before = await t.prisma.activityLog.count({ where: { organizationId: A.orgId, action: 'vault.reveal', entityId: itemId } });
    const r = await post(A.session, `/work/vault/${itemId}/reveal`).expect(200);
    assert.equal(r.body.secret, SECRET);
    assert.equal(r.body.id, itemId);
    assert.match(String(r.headers['cache-control']), /no-store/);
    await post(A.session, `/work/vault/${itemId}/reveal`).expect(200);
    const logs = await t.prisma.activityLog.findMany({ where: { organizationId: A.orgId, action: 'vault.reveal', entityId: itemId }, orderBy: { createdAt: 'asc' } });
    assert.equal(logs.length, before + 2, 'one audit row per reveal');
    assert.equal(logs.at(-1)!.userId, A.userId);
    assert.equal(logs.at(-1)!.entityType, 'VaultItem');
    assert.ok(!JSON.stringify(logs).includes(SECRET), 'the audit trail never contains the secret');
    await t.http.post(`/api/work/vault/${itemId}/reveal`).expect(401);
  });

  it('visibility and permissions: STAFF reads only owned/shared items and cannot manage; sharing grants reveal', async () => {
    assert.equal((await get(staff.session, `/work/vault?q=${RUN}`).expect(200)).body.meta.total, 0, 'unshared items are invisible');
    await get(staff.session, `/work/vault/${itemId}`).expect(404);
    await post(staff.session, `/work/vault/${itemId}/reveal`).expect(404);
    assert.equal((await post(staff.session, '/work/vault', { name: 'x', secret: 'y' }).expect(403)).body.code, 'MISSING_PERMISSION');
    await patch(staff.session, `/work/vault/${itemId}`, { name: 'x' }).expect(403);
    await del(staff.session, `/work/vault/${itemId}`).expect(403);
    await t.http.put(`/api/work/vault/${itemId}/shares`).set(staff.session.auth).send({ userIds: [staff.userId] }).expect(403);
    await get(client.session, '/work/vault').expect(403);
    await get(accountant.session, '/work/vault').expect(403);

    const shared = await t.http.put(`/api/work/vault/${itemId}/shares`).set(A.session.auth).send({ userIds: [staff.userId] }).expect(200);
    assert.equal(shared.body.shares.length, 1);
    assert.equal((await get(staff.session, `/work/vault?q=${RUN}`).expect(200)).body.meta.total, 1);
    const rev = await post(staff.session, `/work/vault/${itemId}/reveal`).expect(200);
    assert.equal(rev.body.secret, SECRET);
    const log = await t.prisma.activityLog.findFirst({ where: { organizationId: A.orgId, action: 'vault.reveal', entityId: itemId, userId: staff.userId } });
    assert.ok(log, "the shared user's reveal is audited under their id");
    await t.http.put(`/api/work/vault/${itemId}/shares`).set(A.session.auth).send({ userIds: [B.userId] }).expect(400);
    await t.http.put(`/api/work/vault/${itemId}/shares`).set(A.session.auth).send({ userIds: [] }).expect(200);
    await post(staff.session, `/work/vault/${itemId}/reveal`).expect(404);
  });

  it('rotates a secret (new ciphertext, rotation audited) and detects tampering', async () => {
    const before = await t.prisma.vaultItem.findUniqueOrThrow({ where: { id: itemId } });
    await patch(A.session, `/work/vault/${itemId}`, { secret: 'rotated-value' }).expect(200);
    const after = await t.prisma.vaultItem.findUniqueOrThrow({ where: { id: itemId } });
    assert.notEqual(after.ciphertext, before.ciphertext);
    assert.equal((await post(A.session, `/work/vault/${itemId}/reveal`).expect(200)).body.secret, 'rotated-value');
    assert.ok(await t.prisma.activityLog.findFirst({ where: { organizationId: A.orgId, action: 'vault.secret_rotate', entityId: itemId } }));
    await patch(A.session, `/work/vault/${itemId}`, { name: `${RUN} renamed` }).expect(200);
    assert.equal((await post(A.session, `/work/vault/${itemId}/reveal`).expect(200)).body.secret, 'rotated-value', 'metadata edits keep the secret');

    const flipped = Buffer.from(after.ciphertext, 'base64url');
    flipped[0] = flipped[0]! ^ 0xff;
    await t.prisma.vaultItem.update({ where: { id: itemId }, data: { ciphertext: flipped.toString('base64url') } });
    assert.equal((await post(A.session, `/work/vault/${itemId}/reveal`).expect(422)).body.code, 'VAULT_DECRYPT_FAILED');

    await post(A.session, '/work/vault', { name: '', secret: 'x' }).expect(400);
    await post(A.session, '/work/vault', { name: 'x', secret: '' }).expect(400);
    await post(A.session, '/work/vault', { name: 'x', secret: 'x', type: 'PASSPORT' }).expect(400);
    await del(A.session, `/work/vault/${itemId}`).expect(204);
    await post(A.session, `/work/vault/${itemId}/reveal`).expect(404);
  });
});

// =====================================================================================================
describe('Work: tenant isolation (a second organization cannot touch your data)', () => {
  let projectId: string;
  let taskId: string;
  let entryId: string;
  let eventId: string;
  let contractId: string;
  let vaultId: string;
  let milestoneId: string;

  before(async () => {
    const cust = await newContact(A.session, 'Isolation customer');
    projectId = (await post(A.session, '/work/projects', { name: `${RUN} secret project`, contactId: cust.id, billingType: 'TIME_AND_MATERIAL', hourlyRate: '10' }).expect(201)).body.id;
    taskId = (await newTask(A.session, { title: `${RUN} secret task`, projectId })).id;
    milestoneId = (await post(A.session, `/work/projects/${projectId}/milestones`, { name: 'm', dueDate: '2025-08-01' }).expect(201)).body.id;
    entryId = (await post(staff.session, '/work/time-entries', { workDate: '2025-08-04', durationMinutes: 20, projectId }).expect(201)).body.id;
    eventId = (await post(A.session, '/work/calendar/events', { title: `${RUN} private`, startsAt: '2025-08-05T01:00:00Z', endsAt: '2025-08-05T02:00:00Z' }).expect(201)).body.id;
    contractId = (await post(A.session, '/work/contracts', { title: `${RUN} contract`, contactId: cust.id }).expect(201)).body.id;
    vaultId = (await post(A.session, '/work/vault', { name: `${RUN} vault`, secret: 'topsecret' }).expect(201)).body.id;
    // make B's side non-empty
    await newTask(B.session, { title: `${RUN} b task` });
  });

  it('B gets 404 for every A resource (read, write, move, delete)', async () => {
    await get(B.session, `/work/projects/${projectId}`).expect(404);
    await patch(B.session, `/work/projects/${projectId}`, { name: 'hijack' }).expect(404);
    await del(B.session, `/work/projects/${projectId}`).expect(404);
    await get(B.session, `/work/projects/${projectId}/milestones`).expect(404);
    await post(B.session, `/work/projects/${projectId}/milestones`, { name: 'x' }).expect(404);
    await patch(B.session, `/work/projects/${projectId}/milestones/${milestoneId}`, { name: 'x' }).expect(404);
    await post(B.session, `/work/projects/${projectId}/members`, { userId: B.userId }).expect(404);
    await get(B.session, `/work/projects/${projectId}/activity`).expect(404);
    await get(B.session, `/work/projects/${projectId}/invoices`).expect(404);
    await get(B.session, `/work/projects/${projectId}/unbilled`).expect(404);
    await post(B.session, `/work/projects/${projectId}/bill-time`, {}).expect(404);

    await get(B.session, `/work/tasks/${taskId}`).expect(404);
    await patch(B.session, `/work/tasks/${taskId}`, { title: 'hijack' }).expect(404);
    await post(B.session, `/work/tasks/${taskId}/move`, { status: 'DONE' }).expect(404);
    await post(B.session, `/work/tasks/${taskId}/comments`, { body: 'hi' }).expect(404);
    await del(B.session, `/work/tasks/${taskId}`).expect(404);
    assert.equal((await t.prisma.task.findUniqueOrThrow({ where: { id: taskId } })).status, 'TODO', 'A task untouched');

    await patch(B.session, `/work/time-entries/${entryId}`, { durationMinutes: 1 }).expect(404);
    await del(B.session, `/work/time-entries/${entryId}`).expect(404);
    await get(B.session, `/work/calendar/events/${eventId}`).expect(404);
    await patch(B.session, `/work/calendar/events/${eventId}`, { title: 'x' }).expect(404);
    await del(B.session, `/work/calendar/events/${eventId}`).expect(404);
    await get(B.session, `/work/contracts/${contractId}`).expect(404);
    await post(B.session, `/work/contracts/${contractId}/status`, { status: 'SENT' }).expect(404);
    await del(B.session, `/work/contracts/${contractId}`).expect(404);
    await get(B.session, `/work/vault/${vaultId}`).expect(404);
    await post(B.session, `/work/vault/${vaultId}/reveal`).expect(404);
    await patch(B.session, `/work/vault/${vaultId}`, { name: 'x' }).expect(404);
    await del(B.session, `/work/vault/${vaultId}`).expect(404);
  });

  it("B's lists never include A's rows", async () => {
    const has = (body: { items: { id: string }[] }, id: string) => body.items.some((i) => i.id === id);
    assert.ok(!has((await get(B.session, `/work/projects?q=${RUN}&pageSize=100`).expect(200)).body, projectId));
    assert.ok(!has((await get(B.session, '/work/tasks?pageSize=100').expect(200)).body, taskId));
    assert.ok(!has((await get(B.session, '/work/time-entries?pageSize=100').expect(200)).body, entryId));
    assert.ok(!has((await get(B.session, '/work/contracts?pageSize=100').expect(200)).body, contractId));
    assert.ok(!has((await get(B.session, '/work/vault?pageSize=100').expect(200)).body, vaultId));
    const board = (await get(B.session, '/work/tasks/board').expect(200)).body;
    assert.ok(!Object.values(board.columns as Record<string, { id: string }[]>).flat().some((x) => x.id === taskId));
    const cal = (await get(B.session, '/work/calendar?from=2025-08-01&to=2025-08-31').expect(200)).body;
    assert.ok(!cal.events.some((e: { id: string }) => e.id === eventId));
    assert.ok(!cal.milestones.some((m: { id: string }) => m.id === milestoneId));
    assert.equal((await get(B.session, `/work/timesheets/week?userId=${staff.userId}&weekStart=2025-08-04`).expect(200)).body.entries.length, 0, "B's owner can ask for any user id but only sees their own org's rows");
    const people = (await get(B.session, '/work/people').expect(200)).body.items.map((p: { id: string }) => p.id);
    assert.ok(!people.includes(A.userId) && !people.includes(staff.userId));
  });

  it("B cannot reference A's records from its own resources", async () => {
    assert.equal((await post(B.session, '/work/tasks', { title: 'x', projectId }).expect(400)).body.code, 'PROJECT_NOT_FOUND');
    assert.equal((await post(B.session, '/work/time-entries', { workDate: '2025-08-04', durationMinutes: 5, taskId }).expect(400)).body.code, 'TASK_NOT_FOUND');
    assert.equal((await post(B.session, '/work/time-entries', { workDate: '2025-08-04', durationMinutes: 5, projectId }).expect(400)).body.code, 'PROJECT_NOT_FOUND');
    const bTask = await newTask(B.session, { title: 'b2' });
    assert.equal((await post(B.session, '/work/tasks', { title: 'x', parentTaskId: taskId }).expect(400)).body.code, 'PARENT_NOT_FOUND');
    assert.equal((await patch(B.session, `/work/tasks/${bTask.id}`, { milestoneId }).expect(400)).body.code, 'MILESTONE_NEEDS_PROJECT');
    const bCustomer = await newContact(B.session, 'B customer');
    assert.equal((await post(B.session, '/work/contracts', { title: 'x', contactId: (await t.prisma.contact.findFirstOrThrow({ where: { organizationId: A.orgId } })).id }).expect(400)).body.code, 'CONTACT_NOT_FOUND');
    assert.equal((await post(B.session, '/work/contracts', { title: 'x', contactId: bCustomer.id, projectId }).expect(400)).body.code, 'PROJECT_NOT_FOUND');
    assert.equal((await post(B.session, '/work/calendar/events', { title: 'x', startsAt: '2025-08-05T01:00:00Z', endsAt: '2025-08-05T02:00:00Z', attendeeUserIds: [A.userId] }).expect(400)).body.code, 'USER_NOT_IN_ORGANIZATION');
    assert.equal((await post(B.session, '/work/projects', { name: 'x', contactId: (await t.prisma.contact.findFirstOrThrow({ where: { organizationId: A.orgId } })).id }).expect(400)).body.code, 'CONTACT_NOT_FOUND');
  });
});
