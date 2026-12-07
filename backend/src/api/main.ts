import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import * as express from 'express';
import helmet from 'helmet';
import { StructuredLoggerService } from '../common/logger/structured-logger.service';
import { parseCorsOrigins } from '../config/app.config';
import { ApiModule } from './api.module';

export function buildApiHelmetMiddleware(nodeEnv: string) {
  const isProd = nodeEnv === 'production';
  const hsts = isProd
    ? { maxAge: 15552000, includeSubDomains: false, preload: false }
    : false;

  const strictApiHelmet = helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts,
  });

  if (isProd) {
    return strictApiHelmet;
  }

  const swaggerHelmet = helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        frameAncestors: ["'none'"],
      },
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: false,
  });

  return (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void => {
    if (req.path === '/api/docs' || req.path.startsWith('/api/docs/')) {
      swaggerHelmet(req, res, next);
      return;
    }
    strictApiHelmet(req, res, next);
  };
}

async function bootstrap(): Promise<void> {
  const logger = new StructuredLoggerService('api');
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    bufferLogs: true,
  });

  app.useLogger(logger);
  app.enableShutdownHooks();
  app.setGlobalPrefix('api');

  const configService = app.get(ConfigService);
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const trustProxy = configService.get<boolean>('TRUST_PROXY', false);
  if (trustProxy) {
    app.set('trust proxy', 1);
  }

  app.disable('x-powered-by');
  app.use(buildApiHelmetMiddleware(nodeEnv));
  app.use(cookieParser());
  const defaultJsonParser = express.json({ limit: '100kb' });
  const dmarcIngestJsonParser = express.json({ limit: '8mb' });
  app.use(
    (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ): void => {
      if (req.path.endsWith('/dmarc/ingest')) {
        dmarcIngestJsonParser(req, res, next);
        return;
      }
      defaultJsonParser(req, res, next);
    },
  );
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  const port = configService.get<number>('API_PORT', 3000);
  const corsOrigins = parseCorsOrigins(
    configService.get<string>('CORS_ORIGINS'),
  );

  app.enableCors({
    origin: corsOrigins.length > 0 ? corsOrigins : false,
    credentials: true,
  });

  if (nodeEnv !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Email Health & Security Platform API')
      .setDescription(
        'API documentation for the Email Health & Security Checking Platform',
      )
      .setVersion('1.0.0')
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
    logger.log('Swagger documentation exposed at /api/docs', 'Bootstrap');
  }

  await app.listen(port);
  logger.log(`API process listening on port ${port} (${nodeEnv})`, 'Bootstrap');
}

if (require.main === module) {
  void bootstrap();
}
