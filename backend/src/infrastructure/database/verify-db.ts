import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { validateEnv } from '../../config/env.validation';
import { DatabaseModule } from './database.module';
import { PrismaService } from './prisma.service';
import { scrubText } from '../../common/logger/log-scrubber';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    DatabaseModule,
  ],
})
class DbVerifyModule {}

async function verifyDatabase(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('db:verify is a development-only command');
  }

  const app = await NestFactory.createApplicationContext(DbVerifyModule, {
    logger: ['error', 'warn'],
  });

  try {
    const prisma = app.get(PrismaService);
    await prisma.checkConnection();
    const plans = await prisma.plans.findMany({
      select: { code: true, name: true, active: true },
      orderBy: { code: 'asc' },
    });
    const senderServiceCount = await prisma.sender_services.count();

    process.stdout.write(
      JSON.stringify({
        prismaInitialized: true,
        plansCount: plans.length,
        planCodes: plans.map((p) => p.code),
        senderServiceCount,
      }) + '\n',
    );
  } finally {
    await app.close();
  }
}

void verifyDatabase().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : 'Database verification failed';
  process.stderr.write(`${scrubText(message)}\n`);
  process.exit(1);
});
