#!/usr/bin/env node
/* Read-only check that a database is correctly provisioned (audit P0-1).
 * Safe on the live database: it only runs SELECTs. Prints no credentials. */
const { PrismaClient } = require('@prisma/client');

const REQUIRED_PLANS = ['FREE', 'PROTECT', 'DONE_FOR_YOU'];
const REQUIRED_TRIGGERS = ['domains_capacity'];
const REQUIRED_INDEXES = [
  'domains_workspace_name_key',
  'domains_user_name_key',
  'domains_verified_name_key',
];

async function main() {
  const prisma = new PrismaClient();
  const problems = [];
  try {
    const plans = await prisma.$queryRaw`SELECT code, max_domains FROM plans`;
    const codes = plans.map((p) => p.code);
    for (const code of REQUIRED_PLANS) {
      if (!codes.includes(code)) problems.push(`missing plan row ${code}`);
    }
    const free = plans.find((p) => p.code === 'FREE');
    if (free && Number(free.max_domains) !== 25) {
      problems.push(`FREE plan max_domains is ${free.max_domains}, expected 25`);
    }
    const triggers = (
      await prisma.$queryRaw`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal`
    ).map((t) => t.tgname);
    for (const name of REQUIRED_TRIGGERS) {
      if (!triggers.includes(name)) problems.push(`missing trigger ${name}`);
    }
    const indexes = (
      await prisma.$queryRaw`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`
    ).map((i) => i.indexname);
    for (const name of REQUIRED_INDEXES) {
      if (!indexes.includes(name)) problems.push(`missing index ${name}`);
    }
  } finally {
    await prisma.$disconnect();
  }
  if (problems.length > 0) {
    console.error('Provisioning check FAILED:\n - ' + problems.join('\n - '));
    process.exit(1);
  }
  console.log('Provisioning check passed: plans, domain-capacity trigger and unique indexes present.');
}

main().catch((e) => {
  console.error('Provisioning check error:', e.message);
  process.exit(1);
});
