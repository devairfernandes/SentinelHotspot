import crypto from 'node:crypto';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  leadsRepo,
  routersRepo,
  sessionsRepo,
  TenantRecord,
  tenantsRepo,
} from '../db/repositories.js';
import { env } from '../config/env.js';
import { checkClientInIxc } from '../services/ixc.service.js';
import {
  activateHotspotSession,
  hasUnauthenticatedHotspotHosts,
  provisionHotspotUser,
} from '../services/mikrotik.service.js';
import { isValidCpf, normalizePhone, onlyDigits } from '../utils/cpf.js';

const lastTenantLoginAt = new Map<number, number>();

const connectBodySchema = z.object({
  name: z.string().trim().min(2, 'Informe seu nome completo.'),
  cpf: z.string().trim().min(11, 'Informe um CPF válido.'),
  phone: z.string().trim().min(10, 'Informe um WhatsApp/telefone válido com DDD.'),
  email: z.string().trim().optional().default(''),
  lgpd_consent: z.string().optional(),
  mac: z.string().optional().default(''),
  ip: z.string().optional().default(''),
  nas_id: z.string().optional().default(''),
  link_login_only: z.string().optional().default(''),
});

interface PortalQuery {
  mac?: string;
  ip?: string;
  nasid?: string;
  nas_id?: string;
  'link-login-only'?: string;
  link_login_only?: string;
  error?: string;
}

function resolveTenant(slug?: string, nasId?: string): TenantRecord | undefined {
  if (slug) {
    const t = tenantsRepo.findBySlug(slug);
    return t && t.active ? t : undefined;
  }
  if (nasId) {
    const router = routersRepo.findByNasId(nasId);
    if (router) {
      const t = tenantsRepo.findById(router.tenant_id);
      if (t && t.active) return t;
    }
  }
  try {
    return tenantsRepo.getDefault();
  } catch {
    return undefined;
  }
}

function renderPortal(
  reply: FastifyReply,
  tenant: TenantRecord,
  params: {
    slug?: string;
    mac: string;
    ip: string;
    nasId: string;
    linkLoginOnly: string;
    errorMessage?: string;
    form?: Record<string, string>;
  },
) {
  const router = params.nasId ? routersRepo.findByNasId(params.nasId) : undefined;
  const publicBase = env.PUBLIC_URL.replace(/\/+$/, '');
  const goParams = new URLSearchParams({
    mac: params.mac,
    ip: params.ip,
    nasid: params.nasId,
    link_login_only: params.linkLoginOnly,
  }).toString();

  return reply.view('portal.ejs', {
    appName: tenant.name,
    logoUrl: tenant.logo_url,
    bannerTitle: tenant.banner_title,
    bannerSubtitle: tenant.banner_subtitle,
    portalMode: tenant.portal_mode,
    googleReviewUrl: router?.google_review_url || tenant.google_review_url,
    safariGoUrl: `x-safari-${publicBase}/go/${tenant.slug}?${goParams}`,
    connectAction: params.slug ? `/p/${params.slug}/connect` : '/portal/connect',
    mac: params.mac,
    ip: params.ip,
    nasId: params.nasId,
    linkLoginOnly: params.linkLoginOnly,
    errorMessage: params.errorMessage ?? '',
    form: params.form ?? {},
  });
}

async function handlePortalGet(
  request: FastifyRequest<{ Querystring: PortalQuery; Params: { slug?: string } }>,
  reply: FastifyReply,
) {
  const q = request.query;
  const nasId = q.nasid ?? q.nas_id ?? '';
  const tenant = resolveTenant(request.params.slug, nasId);

  if (!tenant) {
    return reply.status(404).send('Portal não encontrado ou inativo.');
  }

  return renderPortal(reply, tenant, {
    slug: request.params.slug,
    mac: q.mac ?? '',
    ip: q.ip ?? '',
    nasId,
    linkLoginOnly: q['link-login-only'] ?? q.link_login_only ?? '',
    errorMessage: q.error ?? '',
  });
}

async function handlePortalConnect(
  request: FastifyRequest<{ Params: { slug?: string } }>,
  reply: FastifyReply,
) {
  const raw = (request.body ?? {}) as Record<string, string>;
  const nasId = raw.nas_id ?? '';
  const tenant = resolveTenant(request.params.slug, nasId);

  if (!tenant) {
    return reply.status(404).send('Portal não encontrado ou inativo.');
  }

  const commonParams = {
    slug: request.params.slug,
    mac: raw.mac ?? '',
    ip: raw.ip ?? '',
    nasId,
    linkLoginOnly: raw.link_login_only ?? '',
    form: raw,
  };

  const router =
    (nasId ? routersRepo.findByNasId(nasId) : undefined) ??
    routersRepo.list(tenant.id).find((r) => r.active === 1);
  const googleReviewUrl = router?.google_review_url || tenant.google_review_url;

  // Modo: Apenas Avaliação no Google (sem formulário de lead)
  if (tenant.portal_mode === 'google_review_only') {
    const guestId =
      onlyDigits(raw.mac || '') || crypto.randomBytes(4).toString('hex');
    const durationSeconds = tenant.non_client_duration_seconds;

    try {
      const mikrotikCreds = await provisionHotspotUser({
        cpf: `guest_${guestId}`,
        isClient: false,
        durationSeconds,
        macAddress: raw.mac || undefined,
        ipAddress: raw.ip || undefined,
        router,
      });

      lastTenantLoginAt.set(tenant.id, Date.now());

      sessionsRepo.create({
        tenant_id: tenant.id,
        lead_id: null,
        router_id: router?.id ?? null,
        nas_id: nasId || null,
        mac_address: raw.mac || null,
        ip_address: raw.ip || request.ip,
        username_mikrotik: mikrotikCreds.username,
        duration_seconds: durationSeconds,
        is_provider_client: 0,
        redirect_url: googleReviewUrl,
        status: 'authorized',
        expires_at: new Date(Date.now() + durationSeconds * 1000).toISOString(),
      });

      return reply.view('connecting.ejs', {
        appName: tenant.name,
        logoUrl: tenant.logo_url,
        leadName: 'Visitante',
        isClient: false,
        isBlocked: false,
        reviewOnly: true,
        reconnected: false,
        hoursLabel: formatHoursLabel(durationSeconds),
        linkLoginOnly: commonParams.linkLoginOnly,
        username: mikrotikCreds.username,
        password: mikrotikCreds.password,
        googleReviewUrl,
        safariConnectUrl: '',
        whatsappSalesUrl: tenant.whatsapp_sales_url,
        whatsappFinanceUrl: tenant.whatsapp_finance_url,
        mikrotikMode: mikrotikCreds.mode,
      });
    } catch (err) {
      request.log.error({ err }, 'Erro ao liberar acesso no modo avaliação Google');
      return reply.status(200).view('portal.ejs', {
        appName: tenant.name,
        logoUrl: tenant.logo_url,
        bannerTitle: tenant.banner_title,
        bannerSubtitle: tenant.banner_subtitle,
        portalMode: tenant.portal_mode,
        connectAction: commonParams.slug
          ? `/p/${commonParams.slug}/connect`
          : '/portal/connect',
        ...commonParams,
        errorMessage: 'Não foi possível liberar seu acesso no roteador agora. Tente novamente.',
      });
    }
  }

  // Modos: leads_ixc ou leads_only
  const parsed = connectBodySchema.safeParse(raw);
  if (!parsed.success) {
    return reply.status(400).view('portal.ejs', {
      ...getPortalBase(tenant, commonParams.slug),
      ...commonParams,
      errorMessage: parsed.error.issues[0]?.message ?? 'Dados inválidos.',
    });
  }

  const data = parsed.data;
  const cpf = onlyDigits(data.cpf);
  const phone = normalizePhone(data.phone);

  if (!isValidCpf(cpf)) {
    return reply.status(400).view('portal.ejs', {
      ...getPortalBase(tenant, commonParams.slug),
      ...commonParams,
      errorMessage: 'CPF inválido. Verifique os números digitados.',
    });
  }

  if (phone.length < 10 || phone.length > 13) {
    return reply.status(400).view('portal.ejs', {
      ...getPortalBase(tenant, commonParams.slug),
      ...commonParams,
      errorMessage: 'WhatsApp/telefone inválido. Informe DDD + número.',
    });
  }

  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    return reply.status(400).view('portal.ejs', {
      ...getPortalBase(tenant, commonParams.slug),
      ...commonParams,
      errorMessage: 'E-mail inválido.',
    });
  }

  if (!data.lgpd_consent) {
    return reply.status(400).view('portal.ejs', {
      ...getPortalBase(tenant, commonParams.slug),
      ...commonParams,
      errorMessage: 'É necessário aceitar os termos de uso e política de privacidade (LGPD).',
    });
  }

  const cooldownHours = tenant.cooldown_hours;
  const recentSession = sessionsRepo.findRecentAuthorizedByCpf(tenant.id, cpf, cooldownHours);
  if (recentSession) {
    const expiresMs = new Date(recentSession.expires_at).getTime();
    if (expiresMs > Date.now()) {
      const remainingSeconds = Math.max(60, Math.floor((expiresMs - Date.now()) / 1000));
      const isClient = Boolean(recentSession.is_provider_client);

      try {
        const mikrotikCreds = await provisionHotspotUser({
          cpf,
          isClient,
          durationSeconds: remainingSeconds,
          macAddress: data.mac || undefined,
          ipAddress: data.ip || undefined,
          router,
          skipActiveLogin: Boolean(data.link_login_only),
        });

        lastTenantLoginAt.set(tenant.id, Date.now());
    if (data.link_login_only && data.ip) {
      scheduleDelayedHotspotActivation({
        tenantId: tenant.id,
        username: mikrotikCreds.username,
        password: mikrotikCreds.password,
        ipAddress: data.ip,
        macAddress: data.mac || undefined,
        router,
        delayMs: 25_000,
        log: request.log,
      });
    }
        if (data.link_login_only && data.ip) {
          scheduleDelayedHotspotActivation({
            tenantId: tenant.id,
            username: mikrotikCreds.username,
            password: mikrotikCreds.password,
            ipAddress: data.ip,
            macAddress: data.mac || undefined,
            router,
            delayMs: 25_000,
            log: request.log,
          });
        }

        return reply.view('connecting.ejs', {
          appName: tenant.name,
          logoUrl: tenant.logo_url,
          leadName: data.name.split(' ')[0],
          isClient,
          isBlocked: false,
          reviewOnly: false,
          reconnected: true,
          hoursLabel: formatHoursLabel(remainingSeconds),
          linkLoginOnly: data.link_login_only,
          username: mikrotikCreds.username,
          password: mikrotikCreds.password,
          googleReviewUrl,
          safariConnectUrl: buildSafariConnectUrl(tenant.slug, {
            mac: data.mac,
            ip: data.ip,
            nasId,
            user: mikrotikCreds.username,
            pass: mikrotikCreds.password,
          }),
          whatsappSalesUrl: tenant.whatsapp_sales_url,
          whatsappFinanceUrl: tenant.whatsapp_finance_url,
          mikrotikMode: mikrotikCreds.mode,
        });
      } catch (err) {
        request.log.error({ err }, 'Erro ao reconectar usuário no MikroTik');
        return reply.status(200).view('portal.ejs', {
          ...getPortalBase(tenant, commonParams.slug),
          ...commonParams,
          errorMessage:
            'Não foi possível reconectar seu acesso no roteador agora. Tente novamente em instantes.',
        });
      }
    }

    return reply.status(429).view('portal.ejs', {
      ...getPortalBase(tenant, commonParams.slug),
      ...commonParams,
      errorMessage: `Este CPF já utilizou o acesso gratuito nas últimas ${cooldownHours}h. Tente novamente mais tarde.`,
    });
  }

  // 1. Consulta IXC Soft (apenas se portal_mode === 'leads_ixc')
  let ixcResult: {
    isClient: boolean;
    isBlocked?: boolean;
    clientId?: string;
    clientName?: string;
    source: string;
    reason?: string;
  } = {
    isClient: false,
    isBlocked: false,
    source: 'none',
  };

  if (tenant.portal_mode === 'leads_ixc') {
    try {
      ixcResult = await checkClientInIxc(cpf, {
        tenantId: tenant.id,
        baseUrl: tenant.ixc_base_url,
        apiToken: tenant.ixc_api_token,
        checkContract: Boolean(tenant.ixc_check_contract),
      });
      request.log.info(
        { tenant: tenant.slug, cpfLast4: cpf.slice(-4), ixcResult },
        'Resultado consulta IXC',
      );
    } catch (err) {
      request.log.error({ err }, 'Erro ao consultar IXC Soft; aplicando regra de visitante');
    }
  }

  const durationSeconds = ixcResult.isClient
    ? tenant.client_duration_seconds
    : ixcResult.isBlocked
      ? tenant.blocked_duration_seconds
      : tenant.non_client_duration_seconds;

  // 2. Salva/atualiza o lead no banco do tenant
  const lead = leadsRepo.upsert({
    tenant_id: tenant.id,
    name: data.name,
    cpf,
    phone,
    email: data.email || null,
    lgpd_consent: true,
    is_provider_client: ixcResult.isClient,
    is_blocked_client: Boolean(ixcResult.isBlocked),
    ixc_client_id: ixcResult.clientId ?? null,
    ixc_client_name: ixcResult.clientName ?? null,
  });

  // 3. Provisiona usuário temporário no MikroTik
  let mikrotikCreds;
  try {
    mikrotikCreds = await provisionHotspotUser({
      cpf,
      isClient: ixcResult.isClient,
      durationSeconds,
      macAddress: data.mac || undefined,
      ipAddress: data.ip || undefined,
      router,
      skipActiveLogin: Boolean(data.link_login_only),
    });
    lastTenantLoginAt.set(tenant.id, Date.now());
    if (data.link_login_only && data.ip) {
      scheduleDelayedHotspotActivation({
        tenantId: tenant.id,
        username: mikrotikCreds.username,
        password: mikrotikCreds.password,
        ipAddress: data.ip,
        macAddress: data.mac || undefined,
        router,
        delayMs: 25_000,
        log: request.log,
      });
    }
  } catch (err) {
    request.log.error({ err }, 'Erro ao provisionar usuário no MikroTik');
    return reply.status(502).view('portal.ejs', {
      ...getPortalBase(tenant, commonParams.slug),
      ...commonParams,
      errorMessage:
        'Não foi possível liberar seu acesso no roteador agora. Tente novamente em instantes.',
    });
  }

  // 4. Registra sessão
  sessionsRepo.create({
    tenant_id: tenant.id,
    lead_id: lead.id,
    router_id: router?.id ?? null,
    nas_id: data.nas_id || null,
    mac_address: data.mac || null,
    ip_address: data.ip || request.ip,
    username_mikrotik: mikrotikCreds.username,
    duration_seconds: durationSeconds,
    is_provider_client: ixcResult.isClient ? 1 : 0,
    redirect_url: googleReviewUrl,
    status: 'authorized',
    expires_at: new Date(Date.now() + durationSeconds * 1000).toISOString(),
  });

  return reply.view('connecting.ejs', {
    appName: tenant.name,
    logoUrl: tenant.logo_url,
    leadName: lead.name.split(' ')[0],
    isClient: ixcResult.isClient,
    isBlocked: Boolean(ixcResult.isBlocked),
    reviewOnly: false,
    reconnected: false,
    hoursLabel: formatHoursLabel(durationSeconds),
    linkLoginOnly: data.link_login_only,
    username: mikrotikCreds.username,
    password: mikrotikCreds.password,
    googleReviewUrl,
    safariConnectUrl: buildSafariConnectUrl(tenant.slug, {
      mac: data.mac,
      ip: data.ip,
      nasId,
      user: mikrotikCreds.username,
      pass: mikrotikCreds.password,
    }),
    whatsappSalesUrl: tenant.whatsapp_sales_url,
    whatsappFinanceUrl: tenant.whatsapp_finance_url,
    mikrotikMode: mikrotikCreds.mode,
  });
}

async function handleLoginHtml(
  request: FastifyRequest<{ Params: { slug?: string } }>,
  reply: FastifyReply,
) {
  const tenant = resolveTenant(request.params.slug);
  if (!tenant) {
    return reply.status(404).send('Portal não encontrado.');
  }
  const baseUrl = env.PUBLIC_URL.replace(/\/+$/, '');
  const actionUrl = `${baseUrl}/p/${tenant.slug}`;
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="pragma" content="no-cache" />
  <meta http-equiv="expires" content="-1" />
  <title>Redirecionando para o Wi-Fi...</title>
</head>
<body>
  <form name="redirect" action="${actionUrl}" method="get">
    <input type="hidden" name="mac" value="$(mac)" />
    <input type="hidden" name="ip" value="$(ip)" />
    <input type="hidden" name="nasid" value="$(identity)" />
    <input type="hidden" name="link-login-only" value="$(link-login-only)" />
    <input type="hidden" name="error" value="$(error)" />
  </form>
  <script type="text/javascript">
    document.redirect.submit();
  </script>
  <noscript>
    <p>Clique abaixo para acessar o portal Wi-Fi:</p>
    <button type="button" onclick="document.redirect.submit()">Continuar</button>
  </noscript>
</body>
</html>`;
  return reply.header('Content-Type', 'text/html; charset=utf-8').send(html);
}

async function handleCapportJson(
  request: FastifyRequest<{ Params: { slug?: string } }>,
  reply: FastifyReply,
) {
  const tenant = resolveTenant(request.params.slug);
  if (!tenant) {
    return reply.status(404).send({ captive: false });
  }

  const router = routersRepo.list(tenant.id).find((r) => r.active === 1);
  const publicBase = env.PUBLIC_URL.replace(/\/+$/, '');
  const recentLogin = Date.now() - (lastTenantLoginAt.get(tenant.id) ?? 0) < 25000;
  const isCaptive = recentLogin ? false : await hasUnauthenticatedHotspotHosts(router);

  reply.header('Content-Type', 'application/captive+json; charset=utf-8');
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (isCaptive) {
    return reply.send({
      captive: true,
      'user-portal-url': `${publicBase}/start/${tenant.slug}`,
      'venue-info-url': router?.google_review_url || tenant.google_review_url,
      'x-android-use-custom-tabs': 1,
    });
  }

  return reply.send({
    captive: false,
    'venue-info-url': router?.google_review_url || tenant.google_review_url,
    'can-extend-session': true,
  });
}

async function handleCapportStart(
  _request: FastifyRequest<{ Params: { slug?: string } }>,
  reply: FastifyReply,
) {
  // Redireciona para HTTP puro fora do Walled Garden para que o MikroTik intercepte
  // e injete $(mac), $(ip), $(identity) e $(link-login-only) dentro da Chrome Custom Tab!
  return reply.redirect('http://example.com/');
}

async function handleSafariGo(
  request: FastifyRequest<{
    Params: { slug?: string };
    Querystring: {
      mac?: string;
      ip?: string;
      nasid?: string;
      link_login_only?: string;
      user?: string;
      pass?: string;
    };
  }>,
  reply: FastifyReply,
) {
  const q = request.query;
  const tenant = resolveTenant(request.params.slug, q.nasid);
  if (!tenant) {
    return reply.status(404).send('Portal não encontrado.');
  }

  const router =
    (q.nasid ? routersRepo.findByNasId(q.nasid) : undefined) ??
    routersRepo.list(tenant.id).find((r) => r.active === 1);
  const googleReviewUrl = router?.google_review_url || tenant.google_review_url;

  try {
    if (q.user && q.pass) {
      await activateHotspotSession({
        username: q.user,
        password: q.pass,
        macAddress: q.mac || undefined,
        ipAddress: q.ip || undefined,
        router,
      });
    } else {
      const guestId = onlyDigits(q.mac || '') || crypto.randomBytes(4).toString('hex');
      const durationSeconds = tenant.non_client_duration_seconds;
      await provisionHotspotUser({
        cpf: `guest_${guestId}`,
        isClient: false,
        durationSeconds,
        macAddress: q.mac || undefined,
        ipAddress: q.ip || undefined,
        router,
      });
    }
    lastTenantLoginAt.set(tenant.id, Date.now());
  } catch (err) {
    request.log.error({ err }, 'Erro em /go/:slug ao liberar no MikroTik');
  }

  return reply.redirect(googleReviewUrl);
}

async function handleHomeOrPortalGet(
  request: FastifyRequest<{ Querystring: PortalQuery; Params: { slug?: string } }>,
  reply: FastifyReply,
) {
  const q = request.query;
  const hasCaptiveParams = Boolean(
    q.mac || q.ip || q.nasid || q.nas_id || q['link-login-only'] || q.link_login_only,
  );
  if (hasCaptiveParams) {
    return handlePortalGet(request, reply);
  }
  return reply.view('home.ejs');
}

async function handleSlugPortalGet(
  request: FastifyRequest<{ Querystring: PortalQuery; Params: { slug: string } }>,
  reply: FastifyReply,
) {
  const q = request.query;
  const nasId = q.nasid ?? q.nas_id ?? '';
  const tenant = tenantsRepo.findBySlug(request.params.slug);

  if (!tenant || !tenant.active) {
    return reply.status(404).send('Página não encontrada.');
  }

  return renderPortal(reply, tenant, {
    slug: tenant.slug,
    mac: q.mac ?? '',
    ip: q.ip ?? '',
    nasId,
    linkLoginOnly: q['link-login-only'] ?? q.link_login_only ?? '',
    errorMessage: q.error ?? '',
  });
}

export async function portalRoutes(app: FastifyInstance): Promise<void> {
  app.get('/', handleHomeOrPortalGet);
  app.get('/portal', handlePortalGet);
  app.get('/p/:slug', handlePortalGet);
  app.get('/:slug', handleSlugPortalGet);

  app.get('/capport', handleCapportJson);
  app.get('/capport/:slug', handleCapportJson);
  app.get('/start', handleCapportStart);
  app.get('/start/:slug', handleCapportStart);
  app.get('/go/:slug', handleSafariGo);

  app.get('/login.html', handleLoginHtml);
  app.get('/p/:slug/login.html', handleLoginHtml);

  app.post('/portal/connect', handlePortalConnect);
  app.post('/p/:slug/connect', handlePortalConnect);
}

function getPortalBase(tenant: TenantRecord, slug?: string) {
  const publicBase = env.PUBLIC_URL.replace(/\/+$/, '');
  return {
    appName: tenant.name,
    logoUrl: tenant.logo_url,
    bannerTitle: tenant.banner_title,
    bannerSubtitle: tenant.banner_subtitle,
    portalMode: tenant.portal_mode,
    googleReviewUrl: tenant.google_review_url,
    safariGoUrl: `x-safari-${publicBase}/go/${tenant.slug}`,
    connectAction: slug ? `/p/${slug}/connect` : '/portal/connect',
  };
}

function scheduleDelayedHotspotActivation(params: {
  tenantId: number;
  username: string;
  password: string;
  ipAddress: string;
  macAddress?: string;
  router?: ReturnType<typeof routersRepo.findByNasId>;
  delayMs: number;
  log: FastifyRequest['log'];
}): void {
  const timer = setTimeout(() => {
    activateHotspotSession({
      username: params.username,
      password: params.password,
      ipAddress: params.ipAddress,
      macAddress: params.macAddress,
      router: params.router,
    })
      .then(() => {
        lastTenantLoginAt.set(params.tenantId, Date.now());
      })
      .catch((err) => {
        params.log.error({ err }, 'Erro na liberação automática pós-avaliação');
      });
  }, params.delayMs);
  timer.unref();
}

function buildSafariConnectUrl(
  slug: string,
  params: { mac: string; ip: string; nasId: string; user: string; pass: string },
): string {
  const publicBase = env.PUBLIC_URL.replace(/\/+$/, '');
  const qs = new URLSearchParams({
    mac: params.mac,
    ip: params.ip,
    nasid: params.nasId,
    user: params.user,
    pass: params.pass,
  }).toString();
  return `x-safari-${publicBase}/go/${slug}?${qs}`;
}

function formatHoursLabel(durationSeconds: number): string {
  return durationSeconds >= 3600
    ? `${Math.round(durationSeconds / 3600)} hora${durationSeconds >= 7200 ? 's' : ''}`
    : `${Math.round(durationSeconds / 60)} minutos`;
}
