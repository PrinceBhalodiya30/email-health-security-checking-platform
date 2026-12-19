import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { resolveIpHashSecret } from '../../config/env.validation';
import { hashIp } from '../../modules/auth/domain/auth.types';
import { buildLoggerOptions, ProcessType } from './logging.config';

/**
 * Structured pino logging for one process. Imported by the API module (adds
 * HTTP access logs) and the worker module (application context, no HTTP).
 * Both use identical JSON field names and redaction.
 */
export class LoggingModule {
  static forProcess(processType: ProcessType) {
    @Module({
      imports: [
        LoggerModule.forRootAsync({
          imports: [ConfigModule],
          inject: [ConfigService],
          useFactory: (config: ConfigService) => {
            let secret: string | null = null;
            try {
              secret = resolveIpHashSecret(config);
            } catch {
              secret = null;
            }
            const options = buildLoggerOptions({
              process: processType,
              nodeEnv: config.get<string>('NODE_ENV', 'development'),
              level: config.get<string>('LOG_LEVEL'),
              hashIp: secret ? (ip: string) => hashIp(ip, secret) : undefined,
            });
            return { pinoHttp: options };
          },
        }),
      ],
      exports: [LoggerModule],
    })
    class ProcessLoggingModule {}
    return ProcessLoggingModule;
  }
}
