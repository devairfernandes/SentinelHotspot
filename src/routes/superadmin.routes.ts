import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env.js';
import { tenantsRepo } from '../db/repositories.js';
import { generateTenantRbScript } from '../services/wireguard.service.js';
import { parseMultipartOrBody } from '../utils/upload.js';

function checkSuperAdminAuth(request: FastifyRequest, reply: FastifyReply): boolean {
  const header = request.headers.authorization;
  if (!header || !header.startsWith('Basic ')) {
    reply
      .header('WWW-Authenticate', 'Basic realm="Super Admin"')
      .status(401)
      .send('Autenticação necessária.');
    return false;
  }

  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const [user, ...passParts] = decoded.split(':');
  const pass = passParts.join(':');

  if (user !== env.ADMIN_USER || pass !== env.ADMIN_PASSWORD) {
    reply
      .header('WWW-Authenticate', 'Basic realm="Super Admin"')
      .status(401)
      .send('Credenciais inválidas.');
    return false;
  }

  return true;
}

const createTenantSchema = z.object({
  name: z.string().trim().min(2),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'Slug deve conter apenas letras minúsculas, números e hífen.'),
  portal_mode: z.enum(['leads_ixc', 'leads_only', 'google_review_only']),
  logo_url: z.string().trim().optional().default(''),
  google_review_url: z.string().trim().url(),
  admin_user: z.string().trim().min(2),
  admin_password: z.string().trim().min(4),
  ixc_base_url: z.string().trim().optional().default(''),
  ixc_api_token: z.string().trim().optional().default(''),
});

export async function superAdminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', async (request, reply) => {
    if (!checkSuperAdminAuth(request, reply)) {
      return reply;
    }
  });

  app.get(
    '/superadmin',
    async (request: FastifyRequest<{ Querystring: { saved?: string } }>, reply) => {
      const tenants = tenantsRepo.listWithStats();
      return reply.view('superadmin.ejs', {
        tenants,
        saved: request.query.saved ?? '',
        publicUrl: env.PUBLIC_URL,
        rbResult: null,
        rbTenantName: '',
      });
    },
  );

  app.post(
    '/superadmin/tenants/:id/rb-script',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const id = Number(request.params.id);
      const tenant = Number.isFinite(id) ? tenantsRepo.findById(id) : undefined;
      if (!tenant) {
        return reply.status(404).send('Cliente não encontrado.');
      }

      const rbResult = generateTenantRbScript(tenant);
      const tenants = tenantsRepo.listWithStats();
      return reply.view('superadmin.ejs', {
        tenants,
        saved: 'rb_script',
        publicUrl: env.PUBLIC_URL,
        rbResult,
        rbTenantName: tenant.name,
      });
    },
  );

  app.post('/superadmin/tenants', async (request, reply) => {
    const { fields, uploadedLogoUrl } = await parseMultipartOrBody(request, 'tenant');
    const parsed = createTenantSchema.safeParse(fields);
    if (!parsed.success) {
      return reply.status(400).send(`Erro ao criar cliente: ${parsed.error.issues[0]?.message}`);
    }

    const existing = tenantsRepo.findBySlug(parsed.data.slug);
    if (existing) {
      return reply.status(409).send('Já existe um cliente com este slug.');
    }

    tenantsRepo.create({
      ...parsed.data,
      logo_url: uploadedLogoUrl || parsed.data.logo_url,
    });
    return reply.redirect('/superadmin?saved=created');
  });

  app.post(
    '/superadmin/tenants/:id/toggle',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const id = Number(request.params.id);
      if (Number.isFinite(id)) {
        tenantsRepo.toggleActive(id);
      }
      return reply.redirect('/superadmin?saved=toggled');
    },
  );

  app.post(
    '/superadmin/tenants/:id/delete',
    async (request: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const id = Number(request.params.id);
      if (Number.isFinite(id)) {
        tenantsRepo.delete(id);
      }
      return reply.redirect('/superadmin?saved=deleted');
    },
  );
}
