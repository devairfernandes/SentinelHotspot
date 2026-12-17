import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyFormbody from '@fastify/formbody';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifyView from '@fastify/view';
import ejs from 'ejs';
import Fastify from 'fastify';
import { env } from './config/env.js';
import { getDb } from './db/database.js';
import { adminRoutes } from './routes/admin.routes.js';
import { portalRoutes } from './routes/portal.routes.js';
import { superAdminRoutes } from './routes/superadmin.routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

export function buildApp() {
  getDb();

  const app = Fastify({
    logger: true,
    trustProxy: true,
  });

  app.register(fastifyFormbody);
  app.register(fastifyMultipart, {
    limits: { fileSize: 5 * 1024 * 1024 },
  });

  app.register(fastifyStatic, {
    root: path.join(rootDir, 'public'),
    prefix: '/public/',
  });

  const imagensDir = path.join(rootDir, 'Imagens');
  if (!fs.existsSync(imagensDir)) {
    fs.mkdirSync(imagensDir, { recursive: true });
  }
  app.register(fastifyStatic, {
    root: imagensDir,
    prefix: '/imagens/',
    decorateReply: false,
  });

  app.register(fastifyView, {
    engine: { ejs },
    root: path.join(rootDir, 'views'),
  });

  app.get('/favicon.ico', async (_request, reply) =>
    reply.redirect('/imagens/logo.png'),
  );

  app.get('/health', async () => ({
    status: 'ok',
    ixcMock: env.IXC_MOCK_MODE,
    mikrotikMock: env.MIKROTIK_MOCK_MODE,
  }));

  app.register(portalRoutes);
  app.register(adminRoutes);
  app.register(superAdminRoutes);

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const isPm2 = process.env.pm_id !== undefined;

if (isMain || isPm2) {
  const app = buildApp();
  app.listen({ port: env.PORT, host: env.HOST }).catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
}
