import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { addDays, countWeekdays, isoWeekday } from '../src/hr/hr-common.js';
import { calculatePayslip, progressiveTax } from '../src/hr/payroll-calc.js';
import { boot, DEMO, login, PASSWORD, uid, type Session, type TestApp } from './helpers.js';

let t: TestApp;
const RUN = `hr${uid()}`;
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const sumStr = (xs: string[]) => xs.reduce((s, x) => s.plus(x), D(0));

interface TestUser {
  email: string;
  userId: string;
  session: Session;
}
let owner: Session;
let orgId: string;
let slug: string;
let hr: TestUser;
let hrNoComp: TestUser;
let accountant: TestUser;
let staffA: TestUser;
let staffB: TestUser;
let staffC: TestUser;
let other: { orgId: string; session: Session; userId: string };
const accts: Record<string, string> = {};
let bankId: string;
const emp: Record<string, string> = {}; // employee ids by label
const createdUsers: string[] = [];
const createdOrgs: string[] = [];

let cachedHash: string | undefined;
const passwordHash = async () => (cachedHash ??= (await t.prisma.user.findUniqueOrThrow({ where: { email: DEMO.staff } })).passwordHash!);
const roleId = async (key: string) => (await t.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: key as never } })).id;

async function addUser(org: string, orgSlug: string, role: string, label: string, overrides?: object): Promise<TestUser> {
  const email = `${label}-${uid()}@example.test`;
  const user = await t.prisma.user.create({ data: { email, name: `${label} user`, passwordHash: await passwordHash() } });
  createdUsers.push(user.id);
  await t.prisma.membership.create({ data: { userId: user.id, organizationId: org, roleId: await roleId(role), status: 'ACTIVE', ...(overrides ? { permissionOverrides: overrides } : {}) } });
  return { email, userId: user.id, session: await login(t, email, PASSWORD, orgSlug) };
}

async function newOrg(label: string, modules: string[]) {
  const s = `${label}-${uid()}`;
  const org = await t.prisma.organization.create({ data: { name: `${label} Co ${RUN}`, slug: s } });
  createdOrgs.push(org.id);
  await t.prisma.organizationModule.createMany({ data: modules.map((module) => ({ organizationId: org.id, module: module as never })) });
  return { org, slug: s };
}

const mondayOnOrAfter = (d: string) => {
  let x = d;
  while (isoWeekday(x) !== 1) x = addDays(x, 1);
  return x;
};
const post = (s: Session, path: string, body: object = {}) => t.http.post(`/api${path}`).set(s.auth).send(body);
const get = (s: Session, path: string) => t.http.get(`/api${path}`).set(s.auth);
const patch = (s: Session, path: string, body: object) => t.http.patch(`/api${path}`).set(s.auth).send(body);

async function mkEmployee(label: string, extra: Record<string, unknown> = {}) {
  const res = await post(owner, '/hr/employees', { firstName: label, lastName: `${RUN}`, hireDate: '2020-01-01', baseSalary: '0', ...extra }).expect(201);
  emp[label] = res.body.id;
  return res.body;
}

async function entryLines(entryId: string) {
  const lines = await t.prisma.journalLine.findMany({ where: { entryId }, include: { account: true } });
  const debit = lines.reduce((s, l) => s.plus(l.debit), D(0));
  const credit = lines.reduce((s, l) => s.plus(l.credit), D(0));
  const byAccount = (code: string, side: 'debit' | 'credit') => lines.filter((l) => l.account.code === code).reduce((s, l) => s.plus(l[side]), D(0));
  return { lines, debit, credit, byAccount };
}

before(async () => {
  t = await boot();
  const { org, slug: s } = await newOrg('hrco', ['ACCOUNTING', 'HRM', 'PAYROLL']);
  orgId = org.id;
  slug = s;
  const mk = async (code: string, name: string, type: string, subtype?: string, systemKey?: string) => {
    const a = await t.prisma.account.create({ data: { organizationId: orgId, code, name, type: type as never, subtype: subtype as never, systemKey: systemKey as never } });
    accts[code] = a.id;
    return a;
  };
  const bankAcct = await mk('1020', 'Bank', 'ASSET', 'BANK');
  await mk('2200', 'Payroll Payable', 'LIABILITY', 'PAYROLL_LIABILITY', 'PAYROLL_PAYABLE');
  await mk('2210', 'Claims Payable', 'LIABILITY', 'CURRENT_LIABILITY', 'EXPENSE_CLAIMS_PAYABLE');
  await mk('2150', 'Social security payable', 'LIABILITY', 'CURRENT_LIABILITY');
  await mk('6010', 'Salaries', 'EXPENSE', 'PAYROLL_EXPENSE', 'PAYROLL_EXPENSE');
  await mk('6150', 'Travel', 'EXPENSE', 'OPERATING_EXPENSE');
  await mk('6900', 'Uncategorized', 'EXPENSE', 'OTHER_EXPENSE', 'UNCATEGORIZED_EXPENSE');
  const bank = await t.prisma.bankAccount.create({ data: { organizationId: orgId, accountId: bankAcct.id, name: 'Operating', currencyCode: 'USD', isDefault: true } });
  bankId = bank.id;

  owner = (await addUser(orgId, slug, 'OWNER', 'owner')).session;
  hr = await addUser(orgId, slug, 'HR_MANAGER', 'hr');
  hrNoComp = await addUser(orgId, slug, 'HR_MANAGER', 'hrnc', { deny: ['employee:read_compensation'] });
  accountant = await addUser(orgId, slug, 'ACCOUNTANT', 'acct');
  staffA = await addUser(orgId, slug, 'STAFF', 'staffa');
  staffB = await addUser(orgId, slug, 'STAFF', 'staffb');
  staffC = await addUser(orgId, slug, 'STAFF', 'staffc');

  const o2 = await newOrg('hrother', ['ACCOUNTING', 'HRM', 'PAYROLL']);
  const ou = await addUser(o2.org.id, o2.slug, 'OWNER', 'otherowner');
  other = { orgId: o2.org.id, session: ou.session, userId: ou.userId };
});

after(async () => {
  try {
    for (const id of createdOrgs) await t.prisma.organization.delete({ where: { id } }).catch(() => undefined);
    await t.prisma.user.deleteMany({ where: { id: { in: createdUsers } } }).catch(() => undefined);
  } catch {
    /* the ledger is append-only: orgs with postings cannot be removed; unique names keep reruns isolated */
  }
  await t.close();
});

// =============================================================================================================
describe('payroll maths (pure, to the cent)', () => {
  const wd = [1, 2, 3, 4, 5];
  const base = { workDays: wd, unpaidLeaveDays: D(0), terminationDate: null, incomeTax: { enabled: false, label: 'x', brackets: [] } };

  it('progressive tax is marginal and rounded half-up once', () => {
    const br = [{ upTo: '500', rate: '0' }, { upTo: '1000', rate: '10' }, { upTo: null, rate: '20' }];
    assert.equal(progressiveTax(D('400'), br).toFixed(2), '0.00');
    assert.equal(progressiveTax(D('1033.33'), br).toFixed(2), '56.67'); // 500*10% + 33.33*20% = 50 + 6.666
    assert.equal(progressiveTax(D('500.05'), [{ upTo: '500', rate: '0' }, { upTo: null, rate: '10' }]).toFixed(2), '0.01'); // 0.005 rounds half-up
  });

  it('full month: gross, social security, tax and net reconcile exactly', () => {
    const r = calculatePayslip({
      ...base,
      baseSalary: D('1000.00'),
      hireDate: '2020-01-01',
      periodStart: '2031-03-01',
      periodEnd: '2031-03-31',
      components: [
        { id: 'a', name: 'Allowance', type: 'EARNING', calcMethod: 'FIXED', value: D('33.33'), isTaxable: true, sortOrder: 1 },
        { id: 'b', name: 'SS employee', type: 'DEDUCTION', calcMethod: 'PERCENT_OF_BASE', value: D('4'), isTaxable: false, sortOrder: 2 },
        { id: 'c', name: 'SS employer', type: 'EMPLOYER_CONTRIBUTION', calcMethod: 'PERCENT_OF_BASE', value: D('6.3333'), isTaxable: false, sortOrder: 3 },
      ],
      incomeTax: { enabled: true, label: 'SAMPLE', brackets: [{ upTo: '500', rate: '0' }, { upTo: null, rate: '10' }] },
    });
    assert.equal(r.gross.toFixed(4), '1033.3300');
    assert.equal(r.incomeTax.toFixed(2), '53.33'); // (1033.33 - 500) x 10% = 53.333
    assert.equal(r.deductions.toFixed(2), '93.33'); // 40.00 + 53.33
    assert.equal(r.net.toFixed(2), '940.00');
    assert.equal(r.employer.toFixed(2), '63.33'); // 63.333
    assert.equal(r.paidDays.toFixed(2), '21.00');
  });

  it('proration by joining date and unpaid leave; thirds never leak a fraction of a cent', () => {
    const w = countWeekdays('2031-03-01', '2031-03-31', wd);
    assert.equal(w, 21);
    const joined = calculatePayslip({ ...base, baseSalary: D('1000'), hireDate: '2031-03-21', periodStart: '2031-03-01', periodEnd: '2031-03-31', components: [] });
    assert.equal(joined.paidDays.toFixed(2), '7.00');
    assert.equal(joined.base.toFixed(4), '333.3300'); // 1000 x 7 / 21
    const three = [joined, joined, joined];
    assert.equal(sumStr(three.map((x) => x.gross.toFixed(4))).toFixed(4), '999.9900', 'three thirds are 999.99, never 1000.0000: every line is cent-exact');

    const unpaid = calculatePayslip({ ...base, baseSalary: D('2100'), hireDate: '2020-01-01', unpaidLeaveDays: D(2), periodStart: '2031-03-01', periodEnd: '2031-03-31', components: [] });
    assert.equal(unpaid.base.toFixed(2), '1900.00'); // 2100 x 19 / 21
    const half = calculatePayslip({ ...base, baseSalary: D('2100'), hireDate: '2020-01-01', unpaidLeaveDays: D('0.5'), periodStart: '2031-03-01', periodEnd: '2031-03-31', components: [] });
    assert.equal(half.base.toFixed(2), '2050.00');

    const leaver = calculatePayslip({ ...base, baseSalary: D('2100'), hireDate: '2020-01-01', terminationDate: '2031-03-07', periodStart: '2031-03-01', periodEnd: '2031-03-31', components: [] });
    assert.equal(leaver.base.toFixed(2), '500.00'); // 5 of 21 days
  });

  it('rounding remainders: awkward percentages stay on the cent', () => {
    const r = calculatePayslip({
      ...base,
      baseSalary: D('999.99'),
      hireDate: '2020-01-01',
      periodStart: '2031-03-01',
      periodEnd: '2031-03-31',
      components: [{ id: 'x', name: 'Third', type: 'EARNING', calcMethod: 'PERCENT_OF_BASE', value: D('33.3333'), isTaxable: true, sortOrder: 1 }],
    });
    // 999.99 x 33.3333% = 333.33...: half-up on the cent
    assert.equal(r.items[1]!.amount.toFixed(2), r.items[1]!.amount.toDecimalPlaces(2).toFixed(2));
    assert.equal(r.gross.toFixed(4), r.items.reduce((s, i) => s.plus(i.amount), D(0)).toFixed(4));
    assert.equal(r.net.toFixed(4), r.gross.minus(r.deductions).toFixed(4));
  });
});

// =============================================================================================================
describe('employees, departments, sensitive fields', () => {
  let deptId: string;
  let childDept: string;

  it('HR creates departments (tree, cycle and in-use guards)', async () => {
    const d = await post(hr.session, '/hr/departments', { name: `Ops ${RUN}`, code: 'OPS' }).expect(201);
    deptId = d.body.id;
    const c = await post(hr.session, '/hr/departments', { name: `Field ${RUN}`, parentId: deptId }).expect(201);
    childDept = c.body.id;
    const cyc = await patch(hr.session, `/hr/departments/${deptId}`, { parentId: childDept }).expect(400);
    assert.equal(cyc.body.code, 'DEPARTMENT_CYCLE');
    await post(hr.session, '/hr/departments', { name: `Ops ${RUN}` }).expect(409);
    await post(staffA.session, '/hr/departments', { name: 'nope' }).expect(403);
  });

  it('creates employees, numbers them, validates input and links logins', async () => {
    const a = await mkEmployee('Alice', { userId: staffA.userId, departmentId: deptId, baseSalary: '500', jobTitle: 'Operator', nationalId: 'TL-123456', bankAccountNumber: '9988776655', taxId: 'TX-1', socialSecurityNo: 'SS-9' });
    assert.ok(a.employeeNo);
    assert.equal(a.baseSalary, '500.0000');
    assert.equal(a.userId, staffA.userId);
    await mkEmployee('Bob', { userId: staffB.userId, baseSalary: '450' });
    await mkEmployee('Cara', { userId: staffC.userId, baseSalary: '450' });
    const bad = await post(hr.session, '/hr/employees', { firstName: 'X', hireDate: '2020-01-01' }).expect(400);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
    const dupLink = await post(hr.session, '/hr/employees', { firstName: 'Dup', lastName: 'Link', hireDate: '2020-01-01', userId: staffA.userId }).expect(409);
    assert.equal(dupLink.body.code, 'USER_ALREADY_LINKED');
    const foreignUser = await post(hr.session, '/hr/employees', { firstName: 'Dup', lastName: 'Link', hireDate: '2020-01-01', userId: other.userId }).expect(400);
    assert.equal(foreignUser.body.code, 'INVALID_USER');
    const nomoney = await post(hr.session, '/hr/employees', { firstName: 'Neg', lastName: 'Pay', hireDate: '2020-01-01', baseSalary: '-5' }).expect(400);
    assert.equal(nomoney.body.code, 'VALIDATION_ERROR');
  });

  it('manager hierarchy: cycles rejected, reports listed', async () => {
    await patch(hr.session, `/hr/employees/${emp.Alice}`, { managerId: emp.Bob }).expect(200);
    const loop = await patch(hr.session, `/hr/employees/${emp.Bob}`, { managerId: emp.Alice }).expect(400);
    assert.equal(loop.body.code, 'MANAGER_CYCLE');
    const self = await patch(hr.session, `/hr/employees/${emp.Bob}`, { managerId: emp.Bob }).expect(400);
    assert.equal(self.body.code, 'INVALID_MANAGER');
    const bob = await get(hr.session, `/hr/employees/${emp.Bob}`).expect(200);
    assert.deepEqual(bob.body.reports.map((r: { id: string }) => r.id), [emp.Alice]);
    await patch(hr.session, `/hr/employees/${emp.Alice}`, { managerId: null }).expect(200); // restore for the leave tests
  });

  it('SENSITIVE fields: shown to compensation holders, masked for everyone else', async () => {
    const full = await get(hr.session, `/hr/employees/${emp.Alice}`).expect(200);
    assert.equal(full.body.compensationVisible, true);
    assert.equal(full.body.baseSalary, '500.0000');
    assert.equal(full.body.nationalId, 'TL-123456');
    assert.equal(full.body.bankAccountNumber, '9988776655');

    const masked = await get(hrNoComp.session, `/hr/employees/${emp.Alice}`).expect(200);
    assert.equal(masked.body.compensationVisible, false);
    assert.equal(masked.body.baseSalary, null);
    for (const k of ['nationalId', 'bankAccountNumber', 'taxId', 'socialSecurityNo']) {
      assert.notEqual(masked.body[k], full.body[k], `${k} is masked`);
      assert.match(masked.body[k], /^•+$/);
    }
    assert.equal(masked.body.firstName, 'Alice', 'ordinary fields stay visible');

    const list = await get(hrNoComp.session, '/hr/employees?pageSize=100').expect(200);
    const row = list.body.items.find((e: { id: string }) => e.id === emp.Alice);
    assert.equal(row.baseSalary, null);
    assert.ok(!JSON.stringify(list.body).includes('9988776655'), 'raw account number never appears in a masked list');

    const accountantView = await get(accountant.session, `/hr/employees/${emp.Alice}`).expect(200);
    assert.equal(accountantView.body.baseSalary, '500.0000', 'ACCOUNTANT holds employee:read_compensation');

    const w = await patch(hrNoComp.session, `/hr/employees/${emp.Alice}`, { baseSalary: '9999' }).expect(403);
    assert.equal(w.body.code, 'COMPENSATION_FORBIDDEN');
    await patch(hrNoComp.session, `/hr/employees/${emp.Alice}`, { jobTitle: 'Senior Operator' }).expect(200);
    assert.equal((await get(hr.session, `/hr/employees/${emp.Alice}`).expect(200)).body.baseSalary, '500.0000');
    await post(hrNoComp.session, '/hr/employees', { firstName: 'S', lastName: 'Y', hireDate: '2020-01-01', baseSalary: '10' }).expect(403);
  });

  it('SELF-SERVICE: staff see only their own record; the directory is closed to them', async () => {
    await get(staffA.session, '/hr/employees').expect(403);
    await get(staffA.session, `/hr/employees/${emp.Bob}`).expect(403);
    const me = await get(staffA.session, '/hr/me').expect(200);
    assert.equal(me.body.employee.id, emp.Alice);
    const meB = await get(staffB.session, '/hr/me').expect(200);
    assert.equal(meB.body.employee.id, emp.Bob);
    const nobody = await get(owner, '/hr/me').expect(422); // the owner has no employee record
    assert.equal(nobody.body.code, 'NO_EMPLOYEE_PROFILE');
  });

  it('tenant isolation: another organization cannot see or touch these employees', async () => {
    await get(other.session, `/hr/employees/${emp.Alice}`).expect(404);
    await patch(other.session, `/hr/employees/${emp.Alice}`, { jobTitle: 'hacked' }).expect(404);
    const list = await get(other.session, '/hr/employees?pageSize=100').expect(200);
    assert.equal(list.body.items.length, 0);
    await post(other.session, '/hr/employees', { firstName: 'X', lastName: 'Y', hireDate: '2020-01-01', departmentId: deptId }).expect(400);
    await get(other.session, '/hr/payroll/runs').expect(200);
  });

  it('delete is soft, blocked while the person manages others', async () => {
    const e = await mkEmployee('Temp');
    const m = await mkEmployee('Managed', { managerId: e.id });
    const blocked = await t.http.delete(`/api/hr/employees/${e.id}`).set(hr.session.auth).expect(409);
    assert.equal(blocked.body.code, 'HAS_REPORTS');
    await t.http.delete(`/api/hr/employees/${m.id}`).set(hr.session.auth).expect(204);
    await t.http.delete(`/api/hr/employees/${e.id}`).set(hr.session.auth).expect(204);
    await get(hr.session, `/hr/employees/${e.id}`).expect(404);
  });
});

// =============================================================================================================
describe('attendance', () => {
  it('clock in / out: one record per day, double submit and concurrency blocked', async () => {
    const ci = await post(staffA.session, '/hr/attendance/clock-in').expect(201);
    assert.ok(['PRESENT', 'LATE'].includes(ci.body.status));
    const again = await post(staffA.session, '/hr/attendance/clock-in').expect(409);
    assert.equal(again.body.code, 'ALREADY_CLOCKED_IN');
    const state = await get(staffA.session, '/hr/me/attendance/today').expect(200);
    assert.equal(state.body.open, true);
    const out = await post(staffA.session, '/hr/attendance/clock-out').expect(201);
    assert.ok(out.body.checkOutAt);
    const out2 = await post(staffA.session, '/hr/attendance/clock-out').expect(409);
    assert.equal(out2.body.code, 'ALREADY_CLOCKED_OUT');
    const in2 = await post(staffA.session, '/hr/attendance/clock-in').expect(409);
    assert.equal(in2.body.code, 'ALREADY_CLOCKED_OUT');

    const race = await Promise.all([post(staffB.session, '/hr/attendance/clock-in'), post(staffB.session, '/hr/attendance/clock-in')]);
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await t.prisma.attendance.count({ where: { employeeId: emp.Bob } }), 1, 'exactly one open record per day');
    const noProfile = await post(owner, '/hr/attendance/clock-in').expect(422);
    assert.equal(noProfile.body.code, 'NO_EMPLOYEE_PROFILE');
  });

  it('late computation follows the configured schedule', async () => {
    await t.http.put('/api/hr/settings/attendance').set(staffA.session.auth).send({ workStart: '09:00', workEnd: '17:00', graceMinutes: 5, workDays: [1, 2, 3, 4, 5] }).expect(403);
    const bad = await t.http.put('/api/hr/settings/attendance').set(hr.session.auth).send({ workStart: '18:00', workEnd: '17:00', graceMinutes: 5, workDays: [1] }).expect(400);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
    await t.http.put('/api/hr/settings/attendance').set(hr.session.auth).send({ workStart: '00:00', workEnd: '23:59', graceMinutes: 0, workDays: [1, 2, 3, 4, 5] }).expect(200);
    const ci = await post(staffC.session, '/hr/attendance/clock-in').expect(201);
    assert.equal(ci.body.status, 'LATE', 'clocking in after 00:00 with no grace is late');
    await t.http.put('/api/hr/settings/attendance').set(hr.session.auth).send({ workStart: '09:00', workEnd: '17:00', graceMinutes: 10, workDays: [1, 2, 3, 4, 5] }).expect(200);
    const cfg = await get(hr.session, '/hr/settings/attendance').expect(200);
    assert.equal(cfg.body.workStart, '09:00');
  });

  it('views are scoped: staff see only themselves, HR sees everyone; monthly absent/late are computed', async () => {
    const own = await get(staffA.session, '/hr/attendance?pageSize=100').expect(200);
    assert.ok(own.body.items.length >= 1 && own.body.items.every((r: { employeeId: string }) => r.employeeId === emp.Alice));
    await get(staffA.session, `/hr/attendance?employeeId=${emp.Bob}`).expect(404);
    const all = await get(hr.session, '/hr/attendance?pageSize=100').expect(200);
    assert.ok(new Set(all.body.items.map((r: { employeeId: string }) => r.employeeId)).size >= 2);

    const month = new Date().toISOString().slice(0, 7);
    const m = await get(hr.session, `/hr/attendance/monthly?month=${month}`).expect(200);
    assert.ok(m.body.employees.some((e: { id: string }) => e.id === emp.Alice));
    const detail = await get(staffA.session, `/hr/attendance/monthly?month=${month}`).expect(200);
    assert.equal(detail.body.employee.id, emp.Alice);
    assert.ok(detail.body.days.length >= 28);
    const daily = await get(hr.session, '/hr/attendance/daily').expect(200);
    assert.ok(daily.body.items.find((i: { employeeId: string }) => i.employeeId === emp.Alice));
    const past = await get(hr.session, `/hr/attendance/monthly?month=2026-01`).expect(200);
    const bob = past.body.employees.find((e: { id: string }) => e.id === emp.Bob);
    assert.equal(bob.absent, countWeekdays('2026-01-01', '2026-01-31', [1, 2, 3, 4, 5]), 'a past month with no records: every scheduled weekday is absent');
    assert.equal(bob.present, 0);
  });

  it('manual correction is HR-only, validated and audited with before/after', async () => {
    const rec = await t.prisma.attendance.findFirstOrThrow({ where: { employeeId: emp.Alice } });
    await patch(staffA.session, `/hr/attendance/${rec.id}`, { checkInTime: '08:00', reason: 'self edit' }).expect(403);
    await patch(hr.session, `/hr/attendance/${rec.id}`, { checkInTime: '08:00' }).expect(400); // reason required
    const bad = await patch(hr.session, `/hr/attendance/${rec.id}`, { checkInTime: '18:00', checkOutTime: '09:00', reason: 'typo' }).expect(400);
    assert.equal(bad.body.code, 'INVALID_TIMES');
    const fixed = await patch(hr.session, `/hr/attendance/${rec.id}`, { checkInTime: '08:00', checkOutTime: '17:30', reason: 'Badge reader offline' }).expect(200);
    assert.equal(fixed.body.status, 'PRESENT');
    assert.equal(fixed.body.workedMinutes, 570);
    assert.equal(fixed.body.overtimeMinutes, 90);
    assert.equal(fixed.body.source, 'MANUAL');
    const log = await t.prisma.activityLog.findFirstOrThrow({ where: { organizationId: orgId, action: 'attendance.correction', entityId: rec.id } });
    const ch = log.changes as { before: { checkInAt: string | null }; after: { checkInAt: string }; reason: string };
    assert.equal(ch.reason, 'Badge reader offline');
    assert.notEqual(ch.before.checkInAt, ch.after.checkInAt);

    const manual = await post(hr.session, '/hr/attendance', { employeeId: emp.Cara, date: '2030-02-04', checkInTime: '09:30', checkOutTime: '17:00', reason: 'Forgot to clock' }).expect(201);
    assert.equal(manual.body.status, 'LATE');
    await post(hr.session, '/hr/attendance', { employeeId: emp.Cara, date: '2030-02-04', reason: 'dup' }).expect(409);
  });

  it('CSV export is HR-only and neutralises spreadsheet formulas', async () => {
    await t.http.get('/api/hr/attendance/export?from=2030-02-01&to=2030-02-28').set(staffA.session.auth).expect(403);
    const rec = await t.prisma.attendance.findFirstOrThrow({ where: { employeeId: emp.Cara, date: new Date('2030-02-04T00:00:00Z') } });
    await patch(hr.session, `/hr/attendance/${rec.id}`, { notes: '=HYPERLINK("http://evil")', reason: 'note' }).expect(200);
    const res = await t.http.get('/api/hr/attendance/export?from=2030-02-01&to=2030-02-28').set(hr.session.auth).expect(200);
    assert.match(String(res.headers['content-type']), /text\/csv/);
    assert.match(res.text, /employee_no,employee,date,status/);
    assert.ok(res.text.includes("'=HYPERLINK"), 'cells starting with = are prefixed');
    assert.ok(!/,=HYPERLINK/.test(res.text));
  });
});

// =============================================================================================================
describe('leave', () => {
  let annual: string;
  let race: string;
  let unpaid: string;
  const mon = mondayOnOrAfter('2030-03-04');

  it('types CRUD (manage_types only); holidays and working-day calculation', async () => {
    await post(staffA.session, '/hr/leave/types', { name: 'x', code: 'X' }).expect(403);
    const a = await post(hr.session, '/hr/leave/types', { name: `Annual ${RUN}`, code: `AL${RUN}`.slice(0, 18), defaultDaysPerYear: '20', isPaid: true }).expect(201);
    annual = a.body.id;
    const r = await post(hr.session, '/hr/leave/types', { name: `Race ${RUN}`, code: 'RACE', defaultDaysPerYear: '3', isPaid: true }).expect(201);
    race = r.body.id;
    const u = await post(hr.session, '/hr/leave/types', { name: `Unpaid ${RUN}`, code: 'UNPAID', defaultDaysPerYear: '0', isPaid: false }).expect(201);
    unpaid = u.body.id;
    await post(hr.session, '/hr/leave/types', { name: 'dup', code: 'RACE' }).expect(409);

    const wd = await get(staffA.session, `/hr/leave/working-days?startDate=${mon}&endDate=${addDays(mon, 7)}`).expect(200);
    assert.equal(wd.body.days, '6.00', 'Mon-Mon spans 6 weekdays, weekend skipped');
    await post(hr.session, '/hr/leave/holidays', { date: addDays(mon, 2), name: 'Test holiday' }).expect(201);
    const wd2 = await get(staffA.session, `/hr/leave/working-days?startDate=${mon}&endDate=${addDays(mon, 7)}`).expect(200);
    assert.equal(wd2.body.days, '5.00', 'public holiday skipped');
    assert.deepEqual(wd2.body.holidays, [addDays(mon, 2)]);
    const half = await get(staffA.session, `/hr/leave/working-days?startDate=${mon}&endDate=${mon}&isHalfDay=true`).expect(200);
    assert.equal(half.body.days, '0.50');
    await post(staffA.session, '/hr/leave/holidays', { date: '2030-12-25', name: 'x' }).expect(403);
  });

  it('requests: working days, validation, overlap rejection, balance check', async () => {
    const r = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: annual, startDate: mon, endDate: addDays(mon, 7), reason: 'Trip' }).expect(201);
    assert.equal(r.body.days, '5.00');
    assert.equal(r.body.status, 'PENDING');
    const overlap = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: annual, startDate: addDays(mon, 3), endDate: addDays(mon, 9) }).expect(409);
    assert.equal(overlap.body.code, 'LEAVE_OVERLAP');
    const weekend = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: annual, startDate: addDays(mon, 5), endDate: addDays(mon, 6) }).expect(422);
    assert.equal(weekend.body.code, 'NO_WORKING_DAYS');
    const range = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: annual, startDate: addDays(mon, 20), endDate: addDays(mon, 19) }).expect(400);
    assert.equal(range.body.code, 'INVALID_RANGE');
    const year = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: annual, startDate: '2030-12-30', endDate: '2031-01-02' }).expect(400);
    assert.equal(year.body.code, 'LEAVE_CROSS_YEAR');
    const big = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: race, startDate: addDays(mon, 28), endDate: addDays(mon, 33) }).expect(422);
    assert.equal(big.body.code, 'INSUFFICIENT_BALANCE');
    await post(staffA.session, '/hr/leave/requests', { employeeId: emp.Bob, leaveTypeId: annual, startDate: addDays(mon, 40), endDate: addDays(mon, 40) }).expect(403);
    const mine = await get(staffA.session, '/hr/leave/requests').expect(200);
    assert.ok(mine.body.items.every((x: { employeeId: string }) => x.employeeId === emp.Alice), 'staff only see their own requests');
  });

  it('approval: only HR or the requester\'s manager; never your own; balance deducted; cancel restores', async () => {
    const bal0 = await get(staffA.session, `/hr/leave/balances?year=2030`).expect(200);
    const al0 = bal0.body.find((b: { leaveTypeId: string }) => b.leaveTypeId === annual);
    assert.equal(al0.used, '0.00');
    const req = (await get(staffA.session, '/hr/leave/requests').expect(200)).body.items.find((x: { leaveTypeId: string; status: string }) => x.leaveTypeId === annual && x.status === 'PENDING');

    const self = await post(staffA.session, `/hr/leave/requests/${req.id}/approve`).expect(403);
    assert.equal(self.body.code, 'SELF_APPROVAL');
    const stranger = await post(staffC.session, `/hr/leave/requests/${req.id}/approve`).expect(403);
    assert.equal(stranger.body.code, 'NOT_APPROVER');
    await post(hr.session, `/hr/leave/requests/${req.id}/reject`, {}).expect(400); // a note is required to reject

    await patch(hr.session, `/hr/employees/${emp.Alice}`, { managerId: emp.Bob }).expect(200);
    const viaManager = await post(staffB.session, `/hr/leave/requests/${req.id}/approve`, { note: 'Enjoy' }).expect(200);
    assert.equal(viaManager.body.status, 'APPROVED');
    const again = await post(hr.session, `/hr/leave/requests/${req.id}/approve`).expect(409);
    assert.equal(again.body.code, 'LEAVE_NOT_PENDING');
    const bal1 = (await get(staffA.session, `/hr/leave/balances?year=2030`).expect(200)).body.find((b: { leaveTypeId: string }) => b.leaveTypeId === annual);
    assert.equal(bal1.used, '5.00');
    assert.equal(bal1.remaining, '15.00');

    const cancelled = await post(hr.session, `/hr/leave/requests/${req.id}/cancel`).expect(200);
    assert.equal(cancelled.body.status, 'CANCELLED');
    const bal2 = (await get(staffA.session, `/hr/leave/balances?year=2030`).expect(200)).body.find((b: { leaveTypeId: string }) => b.leaveTypeId === annual);
    assert.equal(bal2.used, '0.00', 'cancelling approved leave gives the days back');
    const twice = await post(hr.session, `/hr/leave/requests/${req.id}/cancel`).expect(409);
    assert.equal(twice.body.code, 'LEAVE_NOT_CANCELLABLE');
    assert.equal((await t.prisma.leaveBalance.findFirstOrThrow({ where: { employeeId: emp.Alice, leaveTypeId: annual, year: 2030 } })).used.toFixed(2), '0.00', 'no double refund');
    await patch(hr.session, `/hr/employees/${emp.Alice}`, { managerId: null }).expect(200);
  });

  it('RACE: two concurrent approvals cannot overspend the balance', async () => {
    const w1 = mondayOnOrAfter('2030-06-03');
    const w2 = addDays(w1, 7);
    const a = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: race, startDate: w1, endDate: addDays(w1, 1) }).expect(201);
    const b = await post(staffA.session, '/hr/leave/requests', { leaveTypeId: race, startDate: w2, endDate: addDays(w2, 1) }).expect(201);
    const res = await Promise.all([post(hr.session, `/hr/leave/requests/${a.body.id}/approve`), post(owner, `/hr/leave/requests/${b.body.id}/approve`)]);
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 422]);
    assert.equal(res.find((r) => r.status === 422)!.body.code, 'INSUFFICIENT_BALANCE');
    const bal = await t.prisma.leaveBalance.findFirstOrThrow({ where: { employeeId: emp.Alice, leaveTypeId: race, year: 2030 } });
    assert.equal(bal.used.toFixed(2), '2.00', 'exactly one request was deducted');
    const statuses = (await t.prisma.leaveRequest.findMany({ where: { id: { in: [a.body.id, b.body.id] } } })).map((r) => r.status).sort();
    assert.deepEqual(statuses, ['APPROVED', 'PENDING'], 'the loser rolled back to pending');
  });

  it('team calendar shows approved/pending leave and holidays without reasons; balances can be adjusted by HR only', async () => {
    const cal = await get(staffB.session, `/hr/leave/calendar?from=2030-06-01&to=2030-06-30`).expect(200);
    assert.ok(cal.body.requests.length >= 1);
    assert.ok(!JSON.stringify(cal.body).includes('Trip'));
    const bal = await t.prisma.leaveBalance.findFirstOrThrow({ where: { employeeId: emp.Alice, leaveTypeId: race, year: 2030 } });
    await patch(staffA.session, `/hr/leave/balances/${bal.id}`, { entitled: '99' }).expect(403);
    const low = await patch(hr.session, `/hr/leave/balances/${bal.id}`, { entitled: '1' }).expect(422);
    assert.equal(low.body.code, 'BALANCE_BELOW_USED');
    await patch(hr.session, `/hr/leave/balances/${bal.id}`, { entitled: '5' }).expect(200);
    const alloc = await post(hr.session, '/hr/leave/balances/allocate', { year: 2032 }).expect(201);
    assert.ok(alloc.body.created >= 3);
    const again = await post(hr.session, '/hr/leave/balances/allocate', { year: 2032 }).expect(201);
    assert.equal(again.body.created, 0, 'allocation is idempotent');
  });

  it('keeps the unpaid type id for the payroll tests', () => {
    assert.ok(unpaid);
    Object.assign(emp, { _unpaidType: unpaid });
  });
});

// =============================================================================================================
describe('expense claims and ledger posting', () => {
  let claimId: string;

  it('employee files a claim; money is validated as decimal strings', async () => {
    const bad = await post(staffA.session, '/hr/expense-claims', { title: 'x', lines: [{ expenseDate: '2030-01-10', category: 'Taxi', amount: '0' }] }).expect(400);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
    const res = await post(staffA.session, '/hr/expense-claims', { title: `Trip ${RUN}`, submit: true, lines: [{ expenseDate: '2030-01-10', category: 'Taxi', amount: '12.34', accountId: accts['6150'] }, { expenseDate: '2030-01-11', category: 'Meal', amount: '7.66' }] }).expect(201);
    claimId = res.body.id;
    assert.equal(res.body.status, 'SUBMITTED');
    assert.equal(res.body.totalAmount, '20.0000');
    assert.match(res.body.number, /^EXPENSE_CLAIM-|^EXP-/);
    const badAcct = await post(staffA.session, '/hr/expense-claims', { title: 'y', lines: [{ expenseDate: '2030-01-10', category: 'Taxi', amount: '1', accountId: accts['2210'] }] }).expect(400);
    assert.equal(badAcct.body.code, 'INVALID_ACCOUNT');
  });

  it('ownership: other employees cannot read it; the owner of the claim cannot approve it', async () => {
    await get(staffB.session, `/hr/expense-claims/${claimId}`).expect(404);
    const list = await get(staffB.session, '/hr/expense-claims').expect(200);
    assert.ok(!list.body.items.some((c: { id: string }) => c.id === claimId));
    await post(staffA.session, `/hr/expense-claims/${claimId}/approve`).expect(403);
    await get(other.session, `/hr/expense-claims/${claimId}`).expect(404);
  });

  it('approval posts Dr expense / Cr EXPENSE_CLAIMS_PAYABLE once; replays are idempotent', async () => {
    const res = await post(accountant.session, `/hr/expense-claims/${claimId}/approve`).expect(200);
    assert.equal(res.body.status, 'APPROVED');
    assert.ok(res.body.journalEntryId);
    const l = await entryLines(res.body.journalEntryId);
    assert.equal(l.debit.toFixed(4), '20.0000');
    assert.equal(l.credit.toFixed(4), '20.0000');
    assert.equal(l.byAccount('6150', 'debit').toFixed(2), '12.34');
    assert.equal(l.byAccount('6900', 'debit').toFixed(2), '7.66', 'a line without an account falls back to uncategorized expense');
    assert.equal(l.byAccount('2210', 'credit').toFixed(2), '20.00');
    const replay = await post(accountant.session, `/hr/expense-claims/${claimId}/approve`).expect(200);
    assert.equal(replay.body.journalEntryId, res.body.journalEntryId);
    const both = await Promise.all([post(owner, `/hr/expense-claims/${claimId}/approve`), post(hr.session, `/hr/expense-claims/${claimId}/approve`)]);
    assert.ok(both.every((r) => r.status === 200));
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, postingKey: `EXPENSE_CLAIM:${claimId}:APPROVE` } }), 1);
    const rejectLate = await post(hr.session, `/hr/expense-claims/${claimId}/reject`, { reason: 'late' }).expect(409);
    assert.equal(rejectLate.body.code, 'CLAIM_NOT_SUBMITTED');
  });

  it('reimbursement posts Dr payable / Cr bank once', async () => {
    const res = await post(accountant.session, `/hr/expense-claims/${claimId}/pay`, { bankAccountId: bankId }).expect(200);
    assert.equal(res.body.status, 'PAID');
    assert.ok(res.body.paymentEntry);
    const l = await entryLines(res.body.paymentEntry.id);
    assert.equal(l.byAccount('2210', 'debit').toFixed(2), '20.00');
    assert.equal(l.byAccount('1020', 'credit').toFixed(2), '20.00');
    await post(accountant.session, `/hr/expense-claims/${claimId}/pay`, { bankAccountId: bankId }).expect(200);
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, postingKey: `EXPENSE_CLAIM:${claimId}:PAY` } }), 1);
    const payable = await t.prisma.journalLine.findMany({ where: { organizationId: orgId, accountId: accts['2210'] } });
    assert.equal(payable.reduce((s, x) => s.plus(x.credit).minus(x.debit), D(0)).toFixed(2), '0.00', 'claims payable nets to zero after reimbursement');
  });

  it('rejection needs a reason; drafts can be edited and deleted by the owner only', async () => {
    const d = await post(staffB.session, '/hr/expense-claims', { title: 'Draft', lines: [{ expenseDate: '2030-01-10', category: 'Taxi', amount: '5' }] }).expect(201);
    assert.equal(d.body.status, 'DRAFT');
    await patch(staffA.session, `/hr/expense-claims/${d.body.id}`, { title: 'steal' }).expect(404);
    const edited = await patch(staffB.session, `/hr/expense-claims/${d.body.id}`, { lines: [{ expenseDate: '2030-01-10', category: 'Taxi', amount: '6.50' }] }).expect(200);
    assert.equal(edited.body.totalAmount, '6.5000');
    await post(staffB.session, `/hr/expense-claims/${d.body.id}/submit`).expect(200);
    await post(hr.session, `/hr/expense-claims/${d.body.id}/reject`, {}).expect(400);
    const rej = await post(hr.session, `/hr/expense-claims/${d.body.id}/reject`, { reason: 'No receipt' }).expect(200);
    assert.equal(rej.body.status, 'REJECTED');
    await post(hr.session, `/hr/expense-claims/${d.body.id}/pay`, {}).expect(409);
    await t.http.delete(`/api/hr/expense-claims/${d.body.id}`).set(staffB.session.auth).expect(409);
  });
});

// =============================================================================================================
describe('payroll run lifecycle, reconciliation, locking and ledger', () => {
  let runId: string;
  let comp: { ss: string; er: string; allow: string };
  const period = { periodStart: '2031-03-01', periodEnd: '2031-03-31', payDate: '2031-04-02' };

  it('only payroll:run roles manage setup; tax table is validated and saved', async () => {
    await post(staffA.session, '/hr/payroll/components', { name: 'x', code: 'X', type: 'EARNING' }).expect(403);
    await get(staffA.session, '/hr/payroll/runs').expect(403);
    await get(staffA.session, '/hr/settings/payroll').expect(403);
    const badTax = await t.http.put('/api/hr/settings/payroll').set(owner.auth).send({ incomeTax: { enabled: true, label: 'SAMPLE', brackets: [{ upTo: null, rate: '5' }, { upTo: '10', rate: '1' }] } }).expect(400);
    assert.equal(badTax.body.code, 'VALIDATION_ERROR');
    await t.http.put('/api/hr/settings/payroll').set(hr.session.auth).send({ incomeTax: { enabled: false, label: 'x', brackets: [] } }).expect(403); // HR runs payroll, accounting approves rates
    const ok = await t.http.put('/api/hr/settings/payroll').set(accountant.session.auth).send({ incomeTax: { enabled: true, label: 'SAMPLE rates for Timor-Leste: not tax advice', brackets: [{ upTo: '500', rate: '0' }, { upTo: null, rate: '10' }] } }).expect(200);
    assert.equal(ok.body.incomeTax.brackets.length, 2);
    const noAcct = await t.http.put('/api/hr/settings/payroll').set(accountant.session.auth).send({ incomeTax: { enabled: true, label: 'SAMPLE', brackets: [{ upTo: null, rate: '10' }], liabilityAccount: '6010' } }).expect(400);
    assert.equal(noAcct.body.code, 'INVALID_ACCOUNT');
  });

  it('components and assignments', async () => {
    const ss = await post(hr.session, '/hr/payroll/components', { name: 'Social security (employee, SAMPLE 4%)', code: 'SSEMP', type: 'DEDUCTION', calcMethod: 'PERCENT_OF_BASE', value: '4', accountId: accts['2150'] }).expect(201);
    const er = await post(hr.session, '/hr/payroll/components', { name: 'Social security (employer, SAMPLE)', code: 'SSER', type: 'EMPLOYER_CONTRIBUTION', calcMethod: 'PERCENT_OF_BASE', value: '6.3333' }).expect(201);
    const al = await post(hr.session, '/hr/payroll/components', { name: 'Allowance', code: 'ALLOW', type: 'EARNING', calcMethod: 'FIXED', value: '33.33', isTaxable: true }).expect(201);
    comp = { ss: ss.body.id, er: er.body.id, allow: al.body.id };
    const bad = await post(hr.session, '/hr/payroll/components', { name: 'Bad', code: 'BAD', type: 'EARNING', calcMethod: 'PERCENT_OF_GROSS', value: '5' }).expect(400);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
    await post(hr.session, '/hr/payroll/components', { name: 'dup', code: 'SSEMP', type: 'DEDUCTION' }).expect(409);
    await post(hr.session, '/hr/payroll/components', { name: 'acct', code: 'ACCT', type: 'DEDUCTION', accountId: 'nope' }).expect(400);

    // payroll employees: three "awkward" salaries, a mid-month joiner and an unpaid-leave employee
    await mkEmployee('Eve', { baseSalary: '1000.00' });
    await mkEmployee('Finn', { baseSalary: '1000.01' });
    await mkEmployee('Gus', { baseSalary: '999.99' });
    await mkEmployee('Hal', { baseSalary: '1000', hireDate: '2031-03-21' });
    await mkEmployee('Ida', { baseSalary: '2100' });
    for (const c of [comp.ss, comp.er, comp.allow]) await post(hr.session, `/hr/payroll/components/${c}/assign-all`, { effectiveFrom: '2020-01-01' }).expect(200);
    const re = await post(hr.session, `/hr/payroll/components/${comp.ss}/assign-all`, { effectiveFrom: '2020-01-01' }).expect(200);
    assert.equal(re.body.created, 0, 'assign-all is idempotent');
    const list = await get(hr.session, `/hr/payroll/assignments?employeeId=${emp.Eve}`).expect(200);
    assert.equal(list.body.length, 3);
    await t.http.delete(`/api/hr/payroll/components/${comp.ss}`).set(hr.session.auth).expect(409); // in use

    // Ida has two approved unpaid days inside the period (HR files them, the owner approves)
    const day = mondayOnOrAfter('2031-03-10');
    const lr = await post(hr.session, '/hr/leave/requests', { employeeId: emp.Ida, leaveTypeId: emp._unpaidType, startDate: day, endDate: addDays(day, 1) }).expect(201);
    assert.equal(lr.body.days, '2.00');
    await post(owner, `/hr/leave/requests/${lr.body.id}/approve`).expect(200);
  });

  it('run validation: overlap, period sanity; permission split (HR runs, accounting approves)', async () => {
    const bad = await post(hr.session, '/hr/payroll/runs', { name: 'bad', periodStart: '2031-03-31', periodEnd: '2031-03-01', payDate: '2031-04-01' }).expect(400);
    assert.equal(bad.body.code, 'INVALID_PERIOD');
    await post(accountant.session, '/hr/payroll/runs', { name: 'x', ...period }).expect(403);
    const res = await post(hr.session, '/hr/payroll/runs', { name: `March ${RUN}`, ...period, bankAccountId: bankId }).expect(201);
    runId = res.body.id;
    assert.equal(res.body.status, 'DRAFT');
    const dup = await post(hr.session, '/hr/payroll/runs', { name: 'overlap', periodStart: '2031-03-15', periodEnd: '2031-04-15', payDate: '2031-04-20' }).expect(409);
    assert.equal(dup.body.code, 'PAYROLL_PERIOD_OVERLAP');
    await post(hr.session, `/hr/payroll/runs/${runId}/approve`).expect(403);
    const early = await post(owner, `/hr/payroll/runs/${runId}/approve`).expect(409);
    assert.equal(early.body.code, 'PAYROLL_NOT_CALCULATED');
  });

  it('calculation: hand-checked payslips and totals that reconcile to the cent', async () => {
    const calc = await post(hr.session, `/hr/payroll/runs/${runId}/calculate`).expect(200);
    assert.equal(calc.body.status, 'CALCULATED');
    const slip = (label: string) => calc.body.payslips.find((p: { employeeId: string }) => p.employeeId === emp[label]);

    const eve = slip('Eve');
    assert.equal(eve.baseSalary, '1000.0000');
    assert.equal(eve.grossPay, '1033.3300');
    assert.equal(eve.totalDeductions, '93.3300'); // SS 40.00 + tax 53.33
    assert.equal(eve.netPay, '940.0000');
    assert.equal(eve.employerContributions, '63.3300');
    const finn = slip('Finn');
    assert.equal(finn.grossPay, '1033.3400');
    assert.equal(finn.totalDeductions, '93.3300'); // 40.00 + 53.33 (53.334 rounds down)
    assert.equal(finn.netPay, '940.0100');
    const gus = slip('Gus');
    assert.equal(gus.grossPay, '1033.3200');
    assert.equal(gus.netPay, '939.9900');

    const hal = slip('Hal');
    assert.equal(hal.workedDays, '7.00');
    assert.equal(hal.items.find((i: { name: string }) => i.name.startsWith('Base salary')).amount, '333.3300'); // 1000 x 7/21
    const ida = slip('Ida');
    assert.equal(ida.workedDays, '19.00');
    assert.equal(ida.items.find((i: { name: string }) => i.name.startsWith('Base salary')).amount, '1900.0000'); // 2100 x 19/21

    // every payslip balances on its own and the run totals are exact sums of the payslips
    for (const p of calc.body.payslips) {
      const earn = sumStr(p.items.filter((i: { type: string }) => i.type === 'EARNING').map((i: { amount: string }) => i.amount));
      const ded = sumStr(p.items.filter((i: { type: string }) => i.type === 'DEDUCTION').map((i: { amount: string }) => i.amount));
      const er = sumStr(p.items.filter((i: { type: string }) => i.type === 'EMPLOYER_CONTRIBUTION').map((i: { amount: string }) => i.amount));
      assert.equal(p.grossPay, earn.toFixed(4));
      assert.equal(p.totalDeductions, ded.toFixed(4));
      assert.equal(p.employerContributions, er.toFixed(4));
      assert.equal(p.netPay, earn.minus(ded).toFixed(4));
      for (const i of p.items) assert.match(i.amount, /^\d+\.\d{2}00$/, 'every line is a whole number of cents');
    }
    const ps = calc.body.payslips as { grossPay: string; totalDeductions: string; employerContributions: string; netPay: string }[];
    assert.equal(calc.body.totalGross, sumStr(ps.map((p) => p.grossPay)).toFixed(4));
    assert.equal(calc.body.totalDeductions, sumStr(ps.map((p) => p.totalDeductions)).toFixed(4));
    assert.equal(calc.body.totalEmployerCost, sumStr(ps.map((p) => p.employerContributions)).toFixed(4));
    assert.equal(calc.body.totalNet, sumStr(ps.map((p) => p.netPay)).toFixed(4));
    assert.equal(D(calc.body.totalGross).minus(calc.body.totalDeductions).toFixed(4), calc.body.totalNet, 'gross - deductions = net across the run');
  });

  it('recalculation before approval is stable (same numbers, same payslip numbers)', async () => {
    const before = await get(hr.session, `/hr/payroll/runs/${runId}`).expect(200);
    const again = await post(hr.session, `/hr/payroll/runs/${runId}/calculate`).expect(200);
    assert.equal(again.body.totalNet, before.body.totalNet);
    assert.deepEqual(again.body.payslips.map((p: { number: string }) => p.number).sort(), before.body.payslips.map((p: { number: string }) => p.number).sort());
    const patched = await patch(hr.session, `/hr/payroll/runs/${runId}`, { name: `March renamed ${RUN}` }).expect(200);
    assert.equal(patched.body.status, 'CALCULATED');
  });

  it('draft payslips are invisible to employees; after approval each sees only their own', async () => {
    const eveSlip = await t.prisma.payslip.findFirstOrThrow({ where: { runId, employeeId: emp.Eve } });
    const aliceBefore = await get(staffA.session, '/hr/me/payslips').expect(200);
    assert.equal(aliceBefore.body.items.length, 0);

    const approved = await post(owner, `/hr/payroll/runs/${runId}/approve`).expect(200);
    assert.equal(approved.body.status, 'APPROVED');
    assert.ok(approved.body.payslips.every((p: { status: string }) => p.status === 'FINAL'));
    const replay = await post(owner, `/hr/payroll/runs/${runId}/approve`).expect(200);
    assert.equal(replay.body.status, 'APPROVED');

    // staff: Alice and Bob have salaries and are in the run; compare isolation between them
    const aliceSlips = await get(staffA.session, '/hr/me/payslips').expect(200);
    assert.equal(aliceSlips.body.items.length, 1);
    assert.equal(aliceSlips.body.items[0].employeeId, emp.Alice);
    const bobSlips = await get(staffB.session, '/hr/me/payslips').expect(200);
    assert.equal(bobSlips.body.items.length, 1);
    const alicePs = aliceSlips.body.items[0].id;
    const bobPs = bobSlips.body.items[0].id;
    assert.notEqual(alicePs, bobPs);

    await get(staffA.session, `/hr/me/payslips/${alicePs}`).expect(200);
    await get(staffA.session, `/hr/me/payslips/${bobPs}`).expect(404);
    await get(staffA.session, `/hr/me/payslips/${eveSlip.id}`).expect(404);
    await get(staffA.session, `/hr/me/payslips/${bobPs}/pdf`).expect(404);
    await get(staffA.session, `/hr/payroll/payslips/${bobPs}`).expect(403);
    await get(staffA.session, '/hr/payroll/payslips').expect(403);
    await get(other.session, `/hr/payroll/payslips/${alicePs}`).expect(404);
    await get(other.session, `/hr/me/payslips/${alicePs}`).expect(422);
    await get(other.session, `/hr/payroll/runs/${runId}`).expect(404);

    const pdf = await t.http.get(`/api/hr/me/payslips/${alicePs}/pdf`).set(staffA.session.auth).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    assert.match(String(pdf.headers['content-type']), /application\/pdf/);
    assert.equal((pdf.body as Buffer).subarray(0, 4).toString(), '%PDF');
    const hrPdf = await t.http.get(`/api/hr/payroll/payslips/${eveSlip.id}/pdf`).set(hr.session.auth).expect(200);
    assert.match(String(hrPdf.headers['content-type']), /application\/pdf/);
  });

  it('LOCK: an approved run cannot be recalculated, edited or voided', async () => {
    const calc = await post(hr.session, `/hr/payroll/runs/${runId}/calculate`).expect(409);
    assert.equal(calc.body.code, 'PAYROLL_RUN_LOCKED');
    const edit = await patch(hr.session, `/hr/payroll/runs/${runId}`, { name: 'changed' }).expect(409);
    assert.equal(edit.body.code, 'PAYROLL_RUN_LOCKED');
    const voided = await post(hr.session, `/hr/payroll/runs/${runId}/void`).expect(409);
    assert.equal(voided.body.code, 'PAYROLL_RUN_LOCKED');
    // salary changes after approval do not touch the locked payslips
    await patch(owner, `/hr/employees/${emp.Eve}`, { baseSalary: '5000' }).expect(200);
    const eve = await t.prisma.payslip.findFirstOrThrow({ where: { runId, employeeId: emp.Eve } });
    assert.equal(eve.grossPay.toFixed(2), '1033.33');
    await patch(owner, `/hr/employees/${emp.Eve}`, { baseSalary: '1000' }).expect(200);
  });

  it('LEDGER: posting creates ONE balanced entry, idempotently', async () => {
    const pre = await post(owner, `/hr/payroll/runs/${runId}/pay`, { bankAccountId: bankId }).expect(409);
    assert.equal(pre.body.code, 'PAYROLL_NOT_POSTED');
    await post(hr.session, `/hr/payroll/runs/${runId}/post`).expect(403);
    const posted = await post(accountant.session, `/hr/payroll/runs/${runId}/post`).expect(200);
    assert.equal(posted.body.posted, true);
    const again = await post(accountant.session, `/hr/payroll/runs/${runId}/post`).expect(200);
    assert.equal(again.body.journalEntryId, posted.body.journalEntryId);
    const both = await Promise.all([post(owner, `/hr/payroll/runs/${runId}/post`), post(accountant.session, `/hr/payroll/runs/${runId}/post`)]);
    assert.ok(both.every((r) => r.status === 200));
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, postingKey: `PAYROLL:${runId}:POST` } }), 1);

    const run = posted.body;
    const l = await entryLines(run.journalEntryId);
    assert.equal(l.debit.toFixed(4), l.credit.toFixed(4), 'entry is balanced');
    assert.equal(l.debit.toFixed(4), D(run.totalGross).plus(run.totalEmployerCost).toFixed(4), 'debits = gross pay + employer contributions');
    assert.equal(l.byAccount('6010', 'debit').toFixed(4), D(run.totalGross).plus(run.totalEmployerCost).toFixed(4));
    const slips = await t.prisma.payslipItem.findMany({ where: { payslip: { runId }, componentId: comp.ss } });
    assert.equal(l.byAccount('2150', 'credit').toFixed(4), sumStr(slips.map((s) => s.amount.toFixed(4))).toFixed(4), 'employee social security goes to its own liability account');
    assert.equal(l.byAccount('2200', 'credit').toFixed(4), D(run.totalNet).plus(run.totalEmployerCost).plus(D(run.totalDeductions).minus(l.byAccount('2150', 'credit'))).toFixed(4), 'net pay + employer share + withheld tax stay in payroll payable');
  });

  it('PAY moves the net pay from payroll payable to the bank, once', async () => {
    const paid = await post(owner, `/hr/payroll/runs/${runId}/pay`, { bankAccountId: bankId }).expect(200);
    assert.equal(paid.body.status, 'PAID');
    assert.ok(paid.body.paymentEntry);
    const l = await entryLines(paid.body.paymentEntry.id);
    assert.equal(l.byAccount('2200', 'debit').toFixed(4), paid.body.totalNet);
    assert.equal(l.byAccount('1020', 'credit').toFixed(4), paid.body.totalNet);
    const second = await post(owner, `/hr/payroll/runs/${runId}/pay`, { bankAccountId: bankId }).expect(200);
    assert.equal(second.body.status, 'PAID');
    assert.equal(await t.prisma.journalEntry.count({ where: { organizationId: orgId, postingKey: `PAYROLL:${runId}:PAY` } }), 1);
    const slips = await t.prisma.payslip.findMany({ where: { runId } });
    assert.ok(slips.every((s) => s.status === 'PAID' && s.paidAt));
    const mine = await get(staffA.session, '/hr/me/payslips').expect(200);
    assert.equal(mine.body.items[0].status, 'PAID');
    // the books agree: every journal line in this org nets to zero overall
    const lines = await t.prisma.journalLine.findMany({ where: { organizationId: orgId } });
    assert.equal(lines.reduce((s, x) => s.plus(x.debit).minus(x.credit), D(0)).toFixed(4), '0.0000');
  });

  it('a calculated run can be voided; voiding frees the period', async () => {
    const r = await post(hr.session, '/hr/payroll/runs', { name: `April ${RUN}`, periodStart: '2031-04-01', periodEnd: '2031-04-30', payDate: '2031-05-02' }).expect(201);
    await post(hr.session, `/hr/payroll/runs/${r.body.id}/calculate`).expect(200);
    const v = await post(hr.session, `/hr/payroll/runs/${r.body.id}/void`).expect(200);
    assert.equal(v.body.status, 'VOID');
    assert.equal(await t.prisma.payslip.count({ where: { runId: r.body.id } }), 0);
    await post(hr.session, `/hr/payroll/runs/${r.body.id}/calculate`).expect(409);
    await post(hr.session, '/hr/payroll/runs', { name: `April again ${RUN}`, periodStart: '2031-04-01', periodEnd: '2031-04-30', payDate: '2031-05-02' }).expect(201);
  });
});

// =============================================================================================================
describe('HR policies', () => {
  let pid: string;

  it('manage vs read; employees acknowledge the current version; a new version resets acknowledgement', async () => {
    await post(staffA.session, '/hr/policies', { title: 'x', body: 'y' }).expect(403);
    const draft = await post(hr.session, '/hr/policies', { title: `Draft ${RUN}`, body: 'secret draft' }).expect(201);
    const p = await post(hr.session, '/hr/policies', { title: `Conduct ${RUN}`, category: 'General', body: 'Be kind.', requiresAcknowledgement: true, isPublished: true }).expect(201);
    pid = p.body.id;
    const visible = await get(staffA.session, '/hr/policies?pageSize=100').expect(200);
    assert.ok(visible.body.items.some((x: { id: string }) => x.id === pid));
    assert.ok(!visible.body.items.some((x: { id: string }) => x.id === draft.body.id), 'unpublished policies are hidden from employees');
    await get(staffA.session, `/hr/policies/${draft.body.id}`).expect(404);

    assert.equal((await get(staffA.session, `/hr/policies/${pid}`).expect(200)).body.acknowledged, false);
    const ack = await post(staffA.session, `/hr/policies/${pid}/acknowledge`).expect(200);
    assert.equal(ack.body.acknowledged, true);
    await post(staffA.session, `/hr/policies/${pid}/acknowledge`).expect(200); // idempotent
    assert.equal(await t.prisma.policyAcknowledgement.count({ where: { policyId: pid, employeeId: emp.Alice } }), 1);
    await post(owner, `/hr/policies/${pid}/acknowledge`).expect(422); // owner has no employee record
    await post(staffA.session, `/hr/policies/${draft.body.id}/acknowledge`).expect(404);

    const tracking = await get(hr.session, `/hr/policies/${pid}/acknowledgements`).expect(200);
    assert.equal(tracking.body.items.find((i: { employeeId: string }) => i.employeeId === emp.Alice).acknowledged, true);
    assert.equal(tracking.body.items.find((i: { employeeId: string }) => i.employeeId === emp.Bob).acknowledged, false);
    await get(staffA.session, `/hr/policies/${pid}/acknowledgements`).expect(403);

    const v2 = await patch(hr.session, `/hr/policies/${pid}`, { body: 'Be kind and curious.', newVersion: true }).expect(200);
    assert.equal(v2.body.version, 2);
    assert.equal((await get(staffA.session, `/hr/policies/${pid}`).expect(200)).body.acknowledged, false, 'must acknowledge the new version again');
    const hist = await get(hr.session, `/hr/policies/${pid}/history`).expect(200);
    assert.equal(hist.body.previous[0].body, 'Be kind.');
    await get(other.session, `/hr/policies/${pid}`).expect(404);
  });
});

// =============================================================================================================
describe('recruitment and hiring', () => {
  let openingId: string;
  let appId: string;

  it('openings and applications (manage vs read); stage moves; HIRED is only reachable via hire', async () => {
    await post(staffA.session, '/hr/recruitment/openings', { title: 'x' }).expect(403);
    const o = await post(hr.session, '/hr/recruitment/openings', { title: `Sales ${RUN}`, status: 'OPEN', salaryMin: '800', salaryMax: '600' }).expect(400);
    assert.equal(o.body.code, 'INVALID_SALARY_RANGE');
    const ok = await post(hr.session, '/hr/recruitment/openings', { title: `Sales ${RUN}`, status: 'OPEN', salaryMin: '600', salaryMax: '800', currencyCode: 'usd' }).expect(201);
    openingId = ok.body.id;
    const a = await post(hr.session, '/hr/recruitment/applications', { jobOpeningId: openingId, firstName: 'Nina', lastName: RUN, email: `nina-${RUN}@example.test`, rating: 4 }).expect(201);
    appId = a.body.id;
    const dup = await post(hr.session, '/hr/recruitment/applications', { jobOpeningId: openingId, firstName: 'Nina', lastName: RUN, email: `nina-${RUN}@example.test` }).expect(409);
    assert.equal(dup.body.code, 'DUPLICATE_APPLICATION');

    assert.equal((await post(hr.session, `/hr/recruitment/applications/${appId}/stage`, { stage: 'SCREENING' }).expect(200)).body.stage, 'SCREENING');
    const toHired = await post(hr.session, `/hr/recruitment/applications/${appId}/stage`, { stage: 'HIRED' }).expect(400);
    assert.equal(toHired.body.code, 'USE_HIRE');
    const rej = await post(hr.session, `/hr/recruitment/applications/${appId}/stage`, { stage: 'REJECTED' }).expect(400);
    assert.equal(rej.body.code, 'REJECTION_REASON_REQUIRED');
    const list = await get(staffA.session, '/hr/recruitment/applications').expect(403);
    assert.ok(list.body.code);
    await get(other.session, `/hr/recruitment/applications/${appId}`).expect(404);
  });

  it('interviews: schedule, feedback, ownership', async () => {
    const i = await post(hr.session, `/hr/recruitment/applications/${appId}/interviews`, { scheduledAt: '2031-05-05T09:00:00+09:00', interviewerId: emp.Bob, mode: 'On site' }).expect(201);
    assert.equal(i.body.interviewerName, `Bob ${RUN}`);
    const f = await patch(hr.session, `/hr/recruitment/interviews/${i.body.id}`, { feedback: 'Strong', score: 8 }).expect(200);
    assert.equal(f.body.score, 8);
    await patch(other.session, `/hr/recruitment/interviews/${i.body.id}`, { score: 1 }).expect(404);
    await patch(hr.session, `/hr/recruitment/interviews/${i.body.id}`, { score: 11 }).expect(400);
    const detail = await get(hr.session, `/hr/recruitment/applications/${appId}`).expect(200);
    assert.equal(detail.body.interviews.length, 1);
  });

  it('HIRE converts the candidate into one employee, atomically and idempotently (even concurrently)', async () => {
    const before = await t.prisma.employee.count({ where: { organizationId: orgId } });
    const res = await Promise.all([post(hr.session, `/hr/recruitment/applications/${appId}/hire`, { hireDate: '2031-06-01', baseSalary: '700' }), post(owner, `/hr/recruitment/applications/${appId}/hire`, { hireDate: '2031-06-01', baseSalary: '700' })]);
    assert.ok(res.every((r) => r.status === 200), JSON.stringify(res.map((r) => r.body)));
    assert.equal(res[0]!.body.employee.id, res[1]!.body.employee.id, 'both callers get the same employee');
    assert.deepEqual(res.map((r) => r.body.alreadyHired).sort(), [false, true]);
    assert.equal(await t.prisma.employee.count({ where: { organizationId: orgId } }), before + 1, 'exactly one employee was created');
    const emp1 = res[0]!.body.employee;
    assert.equal(emp1.email, `nina-${RUN}@example.test`);
    assert.equal(emp1.jobTitle, `Sales ${RUN}`);
    const app = await t.prisma.jobApplication.findFirstOrThrow({ where: { id: appId } });
    assert.equal(app.stage, 'HIRED');
    assert.equal(app.hiredEmployeeId, emp1.id);
    const third = await post(hr.session, `/hr/recruitment/applications/${appId}/hire`, { hireDate: '2031-06-01' }).expect(200);
    assert.equal(third.body.alreadyHired, true);
    assert.equal(await t.prisma.employee.count({ where: { organizationId: orgId } }), before + 1);
    const moved = await post(hr.session, `/hr/recruitment/applications/${appId}/stage`, { stage: 'OFFER' }).expect(409);
    assert.equal(moved.body.code, 'ALREADY_HIRED');
  });

  it('hire rules: rejected candidates cannot be hired; salary needs the compensation permission', async () => {
    const a = await post(hr.session, '/hr/recruitment/applications', { jobOpeningId: openingId, firstName: 'Omar', lastName: RUN, email: `omar-${RUN}@example.test` }).expect(201);
    await post(hr.session, `/hr/recruitment/applications/${a.body.id}/stage`, { stage: 'REJECTED', rejectionReason: 'Not a fit' }).expect(200);
    const no = await post(hr.session, `/hr/recruitment/applications/${a.body.id}/hire`, { hireDate: '2031-06-01' }).expect(422);
    assert.equal(no.body.code, 'CANDIDATE_NOT_ACTIVE');
    const b = await post(hr.session, '/hr/recruitment/applications', { jobOpeningId: openingId, firstName: 'Pia', lastName: RUN, email: `pia-${RUN}@example.test` }).expect(201);
    const forbid = await post(hrNoComp.session, `/hr/recruitment/applications/${b.body.id}/hire`, { hireDate: '2031-06-01', baseSalary: '900' }).expect(403);
    assert.equal(forbid.body.code, 'COMPENSATION_FORBIDDEN');
    await post(hrNoComp.session, `/hr/recruitment/applications/${b.body.id}/hire`, { hireDate: '2031-06-01' }).expect(200);
  });
});

// =============================================================================================================
describe('cross-cutting', () => {
  it('unauthenticated and cross-tenant calls are refused', async () => {
    await t.http.get('/api/hr/employees').expect(401);
    await t.http.get('/api/hr/payroll/runs').expect(401);
    await t.http.get('/api/hr/me/payslips').expect(401);
    const demo = await login(t, DEMO.staff);
    await get(demo, `/hr/me`).expect(200);
    await get(demo, `/hr/expense-claims`).expect(200);
    const rows = (await get(demo, '/hr/expense-claims?pageSize=100').expect(200)).body.items;
    assert.ok(!rows.some((c: { title: string }) => c.title.includes(RUN)), 'the demo organization never sees this organization\'s claims');
  });

  it('writes are audited', async () => {
    const n = await t.prisma.activityLog.count({ where: { organizationId: orgId, action: { in: ['employee.create', 'payroll_run.approve', 'expense_claim.approve', 'leave.approve'] } } });
    assert.ok(n >= 4);
  });
});

// =============================================================================================================
describe('review regressions', () => {
  let eurBankId: string;

  it('/hr/me returns only the caller\'s own leave balances, even for HR who hold leave:approve', async () => {
    const self = await post(owner, '/hr/employees', { firstName: 'HrSelf', lastName: RUN, hireDate: '2020-01-01', userId: hr.userId }).expect(201);
    const me = await get(hr.session, '/hr/me').expect(200);
    assert.equal(me.body.employee.id, self.body.id);
    assert.ok(me.body.leaveBalances.length > 0, 'own balances are granted lazily');
    assert.ok(
      me.body.leaveBalances.every((b: { employeeId: string }) => b.employeeId === self.body.id),
      'no other employee\'s balance may appear in /hr/me',
    );
  });

  it('money amounts beyond the column range are a 400, not a 500', async () => {
    const huge = `1${'0'.repeat(19)}`;
    const e = await post(hr.session, '/hr/employees', { firstName: 'Huge', lastName: RUN, hireDate: '2020-01-01', baseSalary: huge }).expect(400);
    assert.equal(e.body.code, 'VALIDATION_ERROR');
    const c = await post(staffA.session, '/hr/expense-claims', { title: 'huge', lines: [{ expenseDate: '2030-01-10', category: 'Taxi', amount: huge }] }).expect(400);
    assert.equal(c.body.code, 'VALIDATION_ERROR');
  });

  it('a percentage component cannot be overridden above 100% for an employee', async () => {
    const pc = await post(hr.session, '/hr/payroll/components', { name: `Bonus ${RUN}`, code: `BON${uid()}`.slice(0, 20), type: 'EARNING', calcMethod: 'PERCENT_OF_BASE', value: '10' }).expect(201);
    const bad = await post(hr.session, '/hr/payroll/assignments', { employeeId: emp.Alice, componentId: pc.body.id, valueOverride: '5000', effectiveFrom: '2031-01-01' }).expect(400);
    assert.equal(bad.body.code, 'INVALID_COMPONENT');
    await post(hr.session, '/hr/payroll/assignments', { employeeId: emp.Alice, componentId: pc.body.id, valueOverride: '12.5', effectiveFrom: '2031-01-01' }).expect(201);
  });

  it('a run\'s pay date cannot be moved before the period start', async () => {
    const r = await post(hr.session, '/hr/payroll/runs', { name: `Sep ${RUN}`, periodStart: '2031-09-01', periodEnd: '2031-09-30', payDate: '2031-10-01' }).expect(201);
    const bad = await patch(hr.session, `/hr/payroll/runs/${r.body.id}`, { payDate: '2031-08-01' }).expect(400);
    assert.equal(bad.body.code, 'INVALID_PERIOD');
    await patch(hr.session, `/hr/payroll/runs/${r.body.id}`, { payDate: '2031-10-05' }).expect(200);
  });

  it('paying from a bank account in another currency is refused (claims and payroll)', async () => {
    const eurAcct = await t.prisma.account.create({ data: { organizationId: orgId, code: '1030', name: 'EUR bank', type: 'ASSET' as never, subtype: 'BANK' as never } });
    eurBankId = (await t.prisma.bankAccount.create({ data: { organizationId: orgId, accountId: eurAcct.id, name: 'EUR', currencyCode: 'EUR' } })).id;

    const claim = await post(staffB.session, '/hr/expense-claims', { title: `Fx ${RUN}`, submit: true, lines: [{ expenseDate: '2030-01-10', category: 'Taxi', amount: '5' }] }).expect(201);
    await post(accountant.session, `/hr/expense-claims/${claim.body.id}/approve`).expect(200);
    const badClaim = await post(accountant.session, `/hr/expense-claims/${claim.body.id}/pay`, { bankAccountId: eurBankId }).expect(422);
    assert.equal(badClaim.body.code, 'CURRENCY_MISMATCH');
    await post(accountant.session, `/hr/expense-claims/${claim.body.id}/pay`, { bankAccountId: bankId }).expect(200);

    const run = await post(hr.session, '/hr/payroll/runs', { name: `Jul ${RUN}`, periodStart: '2031-07-01', periodEnd: '2031-07-31', payDate: '2031-08-01' }).expect(201);
    await post(hr.session, `/hr/payroll/runs/${run.body.id}/calculate`).expect(200);
    await post(owner, `/hr/payroll/runs/${run.body.id}/approve`).expect(200);
    await post(accountant.session, `/hr/payroll/runs/${run.body.id}/post`).expect(200);
    const badRun = await post(owner, `/hr/payroll/runs/${run.body.id}/pay`, { bankAccountId: eurBankId }).expect(422);
    assert.equal(badRun.body.code, 'CURRENCY_MISMATCH');
    assert.equal((await get(owner, `/hr/payroll/runs/${run.body.id}`).expect(200)).body.status, 'APPROVED', 'a refused payment leaves the run approved');
    await post(owner, `/hr/payroll/runs/${run.body.id}/pay`, { bankAccountId: bankId }).expect(200);
  });

  it('approve racing cancel never leaves a cancelled request with days still deducted', async () => {
    const lt = await post(hr.session, '/hr/leave/types', { name: `Cancel race ${RUN}`, code: `CR${uid()}`.slice(0, 18), defaultDaysPerYear: '50', isPaid: true }).expect(201);
    for (let i = 0; i < 6; i++) {
      const day = addDays(mondayOnOrAfter('2032-02-02'), i * 7);
      const req = await post(hr.session, '/hr/leave/requests', { employeeId: emp.Cara, leaveTypeId: lt.body.id, startDate: day, endDate: day }).expect(201);
      await Promise.all([post(owner, `/hr/leave/requests/${req.body.id}/approve`), post(hr.session, `/hr/leave/requests/${req.body.id}/cancel`)]);
    }
    const reqs = await t.prisma.leaveRequest.findMany({ where: { employeeId: emp.Cara, leaveTypeId: lt.body.id } });
    const expected = reqs.filter((r) => r.status === 'APPROVED').length;
    const bal = await t.prisma.leaveBalance.findFirstOrThrow({ where: { employeeId: emp.Cara, leaveTypeId: lt.body.id, year: 2032 } });
    assert.equal(bal.used.toFixed(2), `${expected}.00`, 'used days equal the approved requests only');
  });
});
