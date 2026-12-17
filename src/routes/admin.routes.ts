import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env.js';
import { leadsRepo, routersRepo, TenantRecord, tenantsRepo } from '../db/repositories.js';
import { clearIxcCache } from '../services/ixc.service.js';
import { formatCpf } from '../utils/cpf.js';
import { parseMultipartOrBody } from '../utils/upload.js';

function resolveTenantForAdmin(slug?: string): TenantRecord | undefined {
  if (slug) return tenantsRepo.findBySlug(slug);
  try {
    return tenantsRepo.getDefault();
  } catch {
    return undefined;
  }
}

function checkTenantAuth(
  request: FastifyRequest,
  reply: FastifyReply,
  tenant: TenantRecord,
): boolean {
  const header = request.headers.authorization;
  if (!header || !header.startsWith('Basic ')) {
    reply
      .header('WWW-Authenticate', `Basic realm="Hotspot Admin (${tenant.slug})"`)
      .status(401)
      .send('Autenticação necessária.');
    return false;
  }

  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const [user, ...passParts] = decoded.split(':');
  const pass = passParts.join(':');

  const isTenantAdmin = user === tenant.admin_user && pass === tenant.admin_password;
  const isSuperAdmin = user === env.ADMIN_USER && pass === env.ADMIN_PASSWORD;

  if (!isTenantAdmin && !isSuperAdmin) {
    reply
      .header('WWW-Authenticate', `Basic realm="Hotspot Admin (${tenant.slug})"`)
      .status(401)
      .send('Credenciais inválidas.');
    return false;
  }

  return true;
}

const routerSchema = z.object({
  nas_id: z.string().trim().min(2),
  name: z.string().trim().min(2),
  host: z.string().trim().min(3),
  port: z.coerce.number().int().positive().default(443),
  api_type: z.enum(['rest', 'api', 'mock']).default('rest'),
  username: z.string().trim().min(1),
  password: z.string().default(''),
  profile_client: z.string().trim().default('hotspot-2h'),
  profile_visitor: z.string().trim().default('hotspot-1h'),
  google_review_url: z.string().trim().url(),
});

const settingsSchema = z.object({
  name: z.string().trim().min(2),
  logo_url: z.string().trim().optional().default(''),
  banner_title: z.string().trim().min(2),
  banner_subtitle: z.string().trim().min(2),
  portal_mode: z.enum(['leads_ixc', 'leads_only', 'google_review_only']),
  ixc_base_url: z.string().trim().optional().default(''),
  ixc_api_token: z.string().trim().optional().default(''),
  ixc_check_contract: z.string().optional(),
  google_review_url: z.string().trim().url(),
  whatsapp_sales_url: z.string().trim().optional().default(''),
  whatsapp_finance_url: z.string().trim().optional().default(''),
  client_duration_seconds: z.coerce.number().int().min(60),
  non_client_duration_seconds: z.coerce.number().int().min(60),
  blocked_duration_seconds: z.coerce.number().int().min(60),
  cooldown_hours: z.coerce.number().int().min(0),
});

function registerAdminScope(app: FastifyInstance, prefix: string): void {
  const getCtx = (request: FastifyRequest<{ Params: { slug?: string } }>, reply: FastifyReply) => {
    const slug = request.params?.slug;
    const tenant = resolveTenantForAdmin(slug);
    if (!tenant) {
      reply.status(404).send('Empresa/Tenant não encontrado.');
      return null;
    }
    if (!checkTenantAuth(request, reply, tenant)) {
      return null;
    }
    const basePath = slug ? `/t/${slug}/admin` : '/admin';
    const portalPath = slug ? `/p/${slug}` : '/portal';
    return { tenant, basePath, portalPath };
  };

  app.get(
    prefix,
    async (
      request: FastifyRequest<{
        Params: { slug?: string };
        Querystring: {
          type?: 'all' | 'client' | 'blocked' | 'visitor';
          search?: string;
          month?: string;
        };
      }>,
      reply,
    ) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      const type = request.query.type ?? 'all';
      const search = request.query.search ?? '';
      const month = request.query.month ?? '';
      const stats = leadsRepo.stats(ctx.tenant.id);
      const leads = leadsRepo.list(ctx.tenant.id, { type, search, month });
      const months = leadsRepo.availableMonths(ctx.tenant.id);

      return reply.view('admin.ejs', {
        tenant: ctx.tenant,
        basePath: ctx.basePath,
        portalPath: ctx.portalPath,
        stats,
        leads: leads.map((l) => ({ ...l, cpfFormatted: formatCpf(l.cpf) })),
        months,
        filterType: type,
        search,
        selectedMonth: month,
      });
    },
  );

  app.get(
    `${prefix}/settings`,
    async (
      request: FastifyRequest<{ Params: { slug?: string }; Querystring: { saved?: string } }>,
      reply,
    ) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      const routers = routersRepo.list(ctx.tenant.id);
      return reply.view('admin-settings.ejs', {
        tenant: ctx.tenant,
        basePath: ctx.basePath,
        portalPath: ctx.portalPath,
        routers,
        saved: request.query.saved ?? '',
      });
    },
  );

  app.get(
    `${prefix}/guide`,
    async (request: FastifyRequest<{ Params: { slug?: string } }>, reply) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      return reply.view('admin-guide.ejs', {
        tenant: ctx.tenant,
        basePath: ctx.basePath,
        portalPath: ctx.portalPath,
        publicUrl: env.PUBLIC_URL,
      });
    },
  );

  app.get(
    `${prefix}/leads/export`,
    async (
      request: FastifyRequest<{
        Params: { slug?: string };
        Querystring: {
          type?: 'all' | 'client' | 'blocked' | 'visitor';
          search?: string;
          month?: string;
        };
      }>,
      reply,
    ) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      const leads = leadsRepo.list(ctx.tenant.id, {
        type: request.query.type ?? 'all',
        search: request.query.search ?? '',
        month: request.query.month ?? '',
      });

      const header = 'Nome;CPF;Telefone;E-mail;Cliente Provedor;ID IXC;Data Cadastro\n';
      const rows = leads
        .map((l) =>
          [
            escapeCsv(l.name),
            escapeCsv(formatCpf(l.cpf)),
            escapeCsv(l.phone),
            escapeCsv(l.email ?? ''),
            l.is_blocked_client ? 'Bloqueado' : l.is_provider_client ? 'Sim' : 'Não',
            escapeCsv(l.ixc_client_id ?? ''),
            escapeCsv(l.created_at),
          ].join(';'),
        )
        .join('\n');

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="leads-${ctx.tenant.slug}.csv"`)
        .send(`\uFEFF${header}${rows}`);
    },
  );

  app.post(
    `${prefix}/leads/:id/delete`,
    async (request: FastifyRequest<{ Params: { slug?: string; id: string } }>, reply) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      const id = Number(request.params.id);
      if (Number.isFinite(id)) {
        leadsRepo.delete(id, ctx.tenant.id);
      }
      return reply.redirect(ctx.basePath);
    },
  );

  app.post(
    `${prefix}/leads/clear`,
    async (
      request: FastifyRequest<{
        Params: { slug?: string };
        Body: { type?: 'all' | 'client' | 'blocked' | 'visitor'; month?: string };
      }>,
      reply,
    ) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      leadsRepo.clear(ctx.tenant.id, {
        type: request.body?.type ?? 'all',
        month: request.body?.month ?? '',
      });
      return reply.redirect(ctx.basePath);
    },
  );

  app.post(
    `${prefix}/routers`,
    async (request: FastifyRequest<{ Params: { slug?: string } }>, reply) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      const parsed = routerSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send(`Erro ao cadastrar roteador: ${parsed.error.issues[0]?.message}`);
      }

      routersRepo.create({
        ...parsed.data,
        tenant_id: ctx.tenant.id,
        active: 1,
      });

      return reply.redirect(`${ctx.basePath}/settings?saved=router`);
    },
  );

  app.post(
    `${prefix}/routers/:id/delete`,
    async (request: FastifyRequest<{ Params: { slug?: string; id: string } }>, reply) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      const id = Number(request.params.id);
      if (Number.isFinite(id)) {
        routersRepo.delete(id, ctx.tenant.id);
      }
      return reply.redirect(`${ctx.basePath}/settings?saved=router_deleted`);
    },
  );

  app.post(
    `${prefix}/settings`,
    async (request: FastifyRequest<{ Params: { slug?: string } }>, reply) => {
      const ctx = getCtx(request, reply);
      if (!ctx) return;

      const { fields, uploadedLogoUrl } = await parseMultipartOrBody(request, ctx.tenant.slug);
      const parsed = settingsSchema.safeParse(fields);
      if (!parsed.success) {
        return reply.status(400).send(`Erro nas configurações: ${parsed.error.issues[0]?.message}`);
      }

      const d = parsed.data;
      tenantsRepo.updateSettings(ctx.tenant.id, {
        name: d.name,
        logo_url: uploadedLogoUrl || d.logo_url || ctx.tenant.logo_url,
        banner_title: d.banner_title,
        banner_subtitle: d.banner_subtitle,
        portal_mode: d.portal_mode,
        ixc_base_url: d.ixc_base_url,
        ixc_api_token: d.ixc_api_token,
        ixc_check_contract: d.ixc_check_contract ? 1 : 0,
        google_review_url: d.google_review_url,
        whatsapp_sales_url: d.whatsapp_sales_url,
        whatsapp_finance_url: d.whatsapp_finance_url,
        client_duration_seconds: d.client_duration_seconds,
        non_client_duration_seconds: d.non_client_duration_seconds,
        blocked_duration_seconds: d.blocked_duration_seconds,
        cooldown_hours: d.cooldown_hours,
      });

      clearIxcCache();
      return reply.redirect(`${ctx.basePath}/settings?saved=settings`);
    },
  );
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  registerAdminScope(app, '/admin');
  registerAdminScope(app, '/t/:slug/admin');
}

function escapeCsv(val: string): string {
  const safe = val.replace(/"/g, '""');
  return `"${safe}"`;
}
