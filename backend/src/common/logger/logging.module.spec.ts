import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { LoggingModule } from './logging.module';

describe('LoggingModule', () => {
  it.each(['api', 'worker'] as const)(
    'boots in an HTTP-less application context for the %s process',
    async (processType) => {
      @Module({
        imports: [
          ConfigModule.forRoot({
            ignoreEnvFile: true,
            isGlobal: true,
            load: [() => ({ NODE_ENV: 'test', LOG_LEVEL: 'silent' })],
          }),
          LoggingModule.forProcess(processType),
        ],
      })
      class Root {}

      const app = await NestFactory.createApplicationContext(Root, {
        bufferLogs: true,
        logger: false,
      });
      const logger = app.get(Logger);
      expect(() => logger.log('hello', 'Spec')).not.toThrow();
      await app.close();
    },
  );
});
