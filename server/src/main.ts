import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import express, { type Express, type Request } from 'express';
import { existsSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { Accounts, AuthController } from './auth';
import { ActivityIdeaController } from './activity-ideas';
import { ChatController, ChatNotices } from './chat';
import { Database, openDatabase } from './database';
import { googleClientId } from './google-auth';
import { HomeController } from './home';
import { AdminController, MemberController } from './members';
import { MeetupChanges, MeetupController } from './meetups';
import { NotificationController, Notifications } from './notifications';
import { loadRootCredential } from './root-admin';
import { SpontaneousController } from './spontaneous';

@Controller('health')
class HealthController {
  constructor(private readonly database: Database) {}

  @Get()
  async health() {
    await this.database.run(db => db.query('SELECT 1'));
    return { status: 'ok' };
  }
}

@Module({
  controllers: [HealthController, AuthController, AdminController, MemberController, MeetupController, ChatController,
    NotificationController, SpontaneousController, ActivityIdeaController, HomeController],
  providers: [Accounts, ChatNotices, MeetupChanges, Notifications],
})
class AppModule {}

function isApi(request: Request) {
  return /^\/api(?:\/|$)/i.test(request.path);
}

function sameOrigin(headers: IncomingHttpHeaders, protocol: string, nativeOrigin: string | undefined) {
  if (nativeOrigin && headers.origin === nativeOrigin) return true;
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  const origin = headers.origin;
  if (origin === undefined) return true;
  try {
    return origin === new URL(`${protocol}://${headers.host}`).origin;
  } catch {
    return false;
  }
}

function androidSigningFingerprints() {
  const configured = process.env.ANDROID_APP_SHA256_FINGERPRINTS?.trim();
  if (!configured) return [];
  return configured.split(',').map(value => {
    const fingerprint = value.trim();
    if (!/^(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(fingerprint)) {
      throw new Error('ANDROID_APP_SHA256_FINGERPRINTS must contain comma-separated SHA-256 fingerprints of 32 colon-separated hex bytes.');
    }
    return fingerprint.toUpperCase();
  });
}

export async function createApp(databasePath?: string, verifierPath?: string) {
  const nativeOrigin = process.env.NATIVE_APP_ORIGIN || undefined;
  if (nativeOrigin && nativeOrigin !== 'https://android.virtue-crew.com' &&
    !(nativeOrigin === 'http://localhost' && process.env.NODE_ENV !== 'production')) {
    throw new Error('NATIVE_APP_ORIGIN must be the Android app origin or the local debug origin outside production.');
  }
  const fingerprints = androidSigningFingerprints();
  const isNativeOrigin = (origin: string | undefined) => Boolean(nativeOrigin && origin === nativeOrigin);
  const database = await openDatabase(databasePath, await loadRootCredential(verifierPath));
  const app = await NestFactory.create<NestExpressApplication>({
    module: AppModule,
    providers: [{ provide: Database, useValue: database }],
  }, { logger: false, abortOnError: false });
  const server: Express = app.getHttpAdapter().getInstance();
  server.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') server.set('trust proxy', 1);
  server.use((request, response, next) => {
    response.set('Referrer-Policy', 'no-referrer');
    if (googleClientId() && !isApi(request)) {
      response.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    }
    response.set('X-Content-Type-Options', 'nosniff');
    response.set('Cache-Control', 'no-store');
    if (isApi(request)) {
      if (nativeOrigin) response.vary('Origin');
      if (nativeOrigin && request.method === 'OPTIONS' && request.get('Access-Control-Request-Method') &&
        !sameOrigin(request.headers, request.protocol, nativeOrigin)) {
        response.status(403).json({ message: 'This request must come from the app.' });
        return;
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !sameOrigin(request.headers, request.protocol, nativeOrigin)) {
        response.status(403).json({ message: 'This request must come from the app.' });
        return;
      }
    }
    next();
  });
  if (nativeOrigin) {
    app.enableCors((request: Request, accept) => {
      accept(null, { origin: isApi(request) && isNativeOrigin(request.headers.origin) ? nativeOrigin : false, credentials: true });
    });
  }

  server.get('/.well-known/assetlinks.json', (_request, response) => {
    if (!fingerprints.length) return response.sendStatus(404);
    return response.json([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: 'com.virtuecrew.app', sha256_cert_fingerprints: fingerprints },
    }]);
  });

  const client = resolve(__dirname, '../../client/dist');
  const index = join(client, 'index.html');
  if (existsSync(index)) {
    const files = express.static(client);
    server.use((request, response, next) => {
      if (isApi(request)) next();
      else files(request, response, next);
    });
    server.get('/{*route}', (request, response, next) => {
      if (isApi(request) || extname(request.path) || !request.accepts('html')) next();
      else response.sendFile('index.html', { root: client });
    });
  }
  const chatNotices = app.get(ChatNotices);
  app.get(Notifications).isDirectFocused = (hash, peerId) => chatNotices.isDirectFocused(hash, peerId);
  chatNotices.attach(app.getHttpServer(), request => {
    const trust = server.get('trust proxy fn');
    const forwarded = request.headers['x-forwarded-proto'];
    const protocol = trust(request.socket.remoteAddress, 0) && typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : 'http';
    return sameOrigin(request.headers, protocol, nativeOrigin);
  }, nativeOrigin);
  app.setGlobalPrefix('api');
  return app;
}

async function main() {
  const app = await createApp(undefined, process.env.ROOT_ADMIN_VERIFIER_FILE);
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT || '3000'), process.env.HOST || '0.0.0.0');
  console.log(`Virtue Crew listening at ${await app.getUrl()}`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Server startup failed.');
    process.exitCode = 1;
  });
}
