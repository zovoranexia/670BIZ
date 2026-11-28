/**
 * 670Biz seed. Idempotent for reference data (permissions, roles, currencies,
 * platform org, pricing); demo data is created only if the demo org is absent.
 *
 *   pnpm db:seed
 *
 * Env: SEED_DEFAULT_PASSWORD (all seeded users), SEED_DEMO_DATA=false to skip demo org,
 *      SEED_ADMIN_EMAIL / SEED_ADMIN_NAME (the platform super admin; required in production).
 */
import { resolve } from 'node:path';
import { config } from 'dotenv';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { ALL_PERMISSIONS, DEMO_VIEWER_EMAIL, SYSTEM_ROLES } from '@670biz/shared';
import { seedCurrencies, seedRbac } from './seed/core';
import { seedLicensingDemo, seedPlatformOrg } from './seed/platform';
import { seedDemoOrg, seedDemoViewer } from './seed/demo';

config({ path: resolve(__dirname, '../../../.env') });

const DEFAULT_PASSWORD = 'ChangeMe!670Biz';
const db = new PrismaClient();

async function main() {
  // `||` not `??`: an empty value (compose passes "" when unset) must count as unset.
  const password = process.env.SEED_DEFAULT_PASSWORD || DEFAULT_PASSWORD;
  const withDemo = process.env.SEED_DEMO_DATA !== 'false';

  const production = process.env.NODE_ENV === 'production';
  const adminEmail = (process.env.SEED_ADMIN_EMAIL?.trim() || 'superadmin@670biz.test').toLowerCase();
  const adminName = process.env.SEED_ADMIN_NAME?.trim() || '670Biz Super Admin';
  if (production) {
    if (!process.env.SEED_ADMIN_EMAIL?.trim()) throw new Error('Set SEED_ADMIN_EMAIL to the real e-mail of the platform administrator (it receives password resets).');
    if (adminEmail.endsWith('.test') || adminEmail.endsWith('.example') || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail)) {
      throw new Error(`SEED_ADMIN_EMAIL "${adminEmail}" is not a deliverable address.`);
    }
    // The password only matters when the administrator account is created. Re-running the seed after an
    // update (to sync roles, permissions and currencies) does not need it once the admin exists.
    const adminExists = !!(await db.user.findUnique({ where: { email: adminEmail }, select: { id: true } }));
    if (!adminExists && password === DEFAULT_PASSWORD) {
      throw new Error('Refusing to create the production administrator with the default password. Set SEED_DEFAULT_PASSWORD.');
    }
  }
  // Demo accounts (owner@demo.670biz.test ...) share this password: with the public default they would be an open door.
  if (production && withDemo && password === DEFAULT_PASSWORD) {
    throw new Error('Refusing to seed demo accounts in production with the default password. Set SEED_DEMO_DATA=false (recommended) or SEED_DEFAULT_PASSWORD.');
  }
  const passwordHash = await bcrypt.hash(password, 10);

  console.log('-> currencies');
  await seedCurrencies(db);

  console.log(`-> RBAC: ${ALL_PERMISSIONS.length} permissions, ${SYSTEM_ROLES.length} system roles`);
  const roleIds = await seedRbac(db);

  console.log('-> platform organization (670Biz) + sample pricing');
  const platform = await seedPlatformOrg(db);

  const superAdmin = await db.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: { email: adminEmail, name: adminName, passwordHash, emailVerifiedAt: new Date() },
  });
  await db.membership.upsert({
    where: { userId_organizationId: { userId: superAdmin.id, organizationId: platform.id } },
    update: {},
    create: { userId: superAdmin.id, organizationId: platform.id, roleId: roleIds.get('SUPER_ADMIN')!, joinedAt: new Date() },
  });

  let demoInfo: { orgId: string; payUrlToken: string | null } | null = null;
  if (withDemo) {
    console.log('-> licensing demo customers (client hub)');
    await seedLicensingDemo(db, platform.id, roleIds.get('CLIENT')!, passwordHash);
    console.log('-> demo organization (all business modules)');
    demoInfo = await seedDemoOrg(db, roleIds, passwordHash);
    if (!demoInfo) console.log('   demo org already exists, skipped');
    console.log('-> public demo account (read-only viewer)');
    await seedDemoViewer(db);
  }

  console.log('\nSeed complete.\n');
  console.log(`Platform:  ${adminEmail} (SUPER_ADMIN)`);
  if (withDemo) {
    console.log(`Public demo: ${DEMO_VIEWER_EMAIL} (read-only, passwordless; enable with PUBLIC_DEMO_ENABLED=true on the API)`);
    console.log('Hub:       hubclient@670biz.test (perpetual), hybridclient@670biz.test (managed)');
    console.log('Demo org (/portal/demo):');
    for (const e of ['owner', 'admin', 'accountant', 'sales', 'hr', 'support', 'staff', 'portalclient']) console.log(`           ${e}@demo.670biz.test`);
    if (demoInfo?.payUrlToken) console.log(`Public pay link demo: /pay/${demoInfo.payUrlToken}`);
  }
  console.log(`Password for all seeded users: ${password === DEFAULT_PASSWORD ? `${password}  (default, change it!)` : '(from SEED_DEFAULT_PASSWORD)'}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
