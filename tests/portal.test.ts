import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.IXC_MOCK_MODE = 'true';
  process.env.MIKROTIK_MOCK_MODE = 'true';
  process.env.DATABASE_PATH = ':memory:';
});
import { closeDb, getDb } from '../src/db/database.js';
import { buildApp } from '../src/server.js';
import { formatCpf, formatDurationMikrotik, isValidCpf } from '../src/utils/cpf.js';

describe('CPF & Duration Utils', () => {
  it('validates valid and invalid CPFs', () => {
    expect(isValidCpf('52998224725')).toBe(true);
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('11111111111')).toBe(false);
    expect(isValidCpf('12345678900')).toBe(false);
    expect(formatCpf('52998224725')).toBe('529.982.247-25');
  });

  it('formats MikroTik limit-uptime correctly', () => {
    expect(formatDurationMikrotik(7200)).toBe('02:00:00');
    expect(formatDurationMikrotik(3600)).toBe('01:00:00');
  });
});

describe('Hotspot Portal & Admin Flow', () => {
  const app = buildApp();

  beforeAll(async () => {
    process.env.DATABASE_PATH = ':memory:';
    closeDb();
    getDb(':memory:');
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    closeDb();
  });

  it('GET /health returns ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
  });

  it('GET /portal renders captive portal form', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/portal?mac=AA:BB:CC:DD:EE:FF&link-login-only=http://192.168.88.1/login',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Liberar Acesso Grátis');
    expect(res.body).toContain('AA:BB:CC:DD:EE:FF');
  });

  it('POST /portal/connect rejects invalid CPF', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/portal/connect',
      payload: {
        name: 'Teste Inválido',
        cpf: '111.111.111-11',
        phone: '11999998888',
        lgpd_consent: '1',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('CPF inválido');
  });

  it('POST /portal/connect grants 2 hours to IXC client (even CPF in mock) and redirects to Google Review', async () => {
    // 98765432100 é CPF válido terminado em 0 (par = cliente IXC no modo mock)
    const res = await app.inject({
      method: 'POST',
      url: '/portal/connect',
      payload: {
        name: 'Maria Cliente',
        cpf: '987.654.321-00',
        phone: '(11) 98888-7777',
        email: 'maria@exemplo.com',
        lgpd_consent: '1',
        mac: 'AA:BB:CC:11:22:33',
        link_login_only: 'http://192.168.88.1/login',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Cliente do Provedor confirmado');
    expect(res.body).toContain('2 horas');
    expect(res.body).toContain('http://192.168.88.1/login');
    expect(res.body).toContain('name="dst"');
  });

  it('POST /portal/connect reconnects active session for same CPF within valid time', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/portal/connect',
      payload: {
        name: 'Maria Cliente',
        cpf: '987.654.321-00',
        phone: '(11) 98888-7777',
        lgpd_consent: '1',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Sessão ativa reconectada');
  });

  it('POST /portal/connect blocks same CPF after session expired within cooldown window', async () => {
    const db = getDb(':memory:');
    const pastIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    db.prepare(`UPDATE sessions SET expires_at = ?`).run(pastIso);

    const res = await app.inject({
      method: 'POST',
      url: '/portal/connect',
      payload: {
        name: 'Maria Cliente',
        cpf: '987.654.321-00',
        phone: '(11) 98888-7777',
        lgpd_consent: '1',
      },
    });
    expect(res.statusCode).toBe(429);
    expect(res.body).toContain('já utilizou o acesso gratuito');
  });

  it('POST /portal/connect grants 1 hour with finance notice for blocked IXC client (CPF ending in 9 in mock)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/portal/connect',
      payload: {
        name: 'Carlos Bloqueado',
        cpf: '123.456.789-09',
        phone: '(11) 96666-5555',
        lgpd_consent: '1',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Notamos uma pendência no seu cadastro');
    expect(res.body).toContain('1 hora');
  });

  it('POST /portal/connect grants 1 hour to non-client (odd CPF in mock)', async () => {
    // 52998224725 é CPF válido terminado em 5 (ímpar = visitante no modo mock)
    const res = await app.inject({
      method: 'POST',
      url: '/portal/connect',
      payload: {
        name: 'João Visitante',
        cpf: '529.982.247-25',
        phone: '(11) 97777-6666',
        lgpd_consent: '1',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('1 hora');
  });

  it('GET /admin requires Basic Auth and lists captured leads', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/admin' });
    expect(unauth.statusCode).toBe(401);

    const authHeader = `Basic ${Buffer.from(`${process.env.ADMIN_USER || 'admin'}:${process.env.ADMIN_PASSWORD || 'admin123'}`).toString('base64')}`;
    const authed = await app.inject({
      method: 'GET',
      url: '/admin',
      headers: { authorization: authHeader },
    });
    expect(authed.statusCode).toBe(200);
    expect(authed.body).toContain('Maria Cliente');
    expect(authed.body).toContain('João Visitante');
    expect(authed.body).toContain('Carlos Bloqueado');
    expect(authed.body).toContain('Cliente Bloqueado (1h)');
  });

  it('Super Admin creates google_review_only tenant and isolates portal & admin', async () => {
    const superAuth = `Basic ${Buffer.from(`${process.env.ADMIN_USER || 'admin'}:${process.env.ADMIN_PASSWORD || 'admin123'}`).toString('base64')}`;

    const createRes = await app.inject({
      method: 'POST',
      url: '/superadmin/tenants',
      headers: { authorization: superAuth },
      payload: {
        name: 'Café Central Wi-Fi',
        slug: 'cafe-central',
        portal_mode: 'google_review_only',
        google_review_url: 'https://g.page/r/cafe-central/review',
        admin_user: 'cafe',
        admin_password: 'cafe1234',
      },
    });
    expect(createRes.statusCode).toBe(302);

    const portalRes = await app.inject({ method: 'GET', url: '/p/cafe-central' });
    expect(portalRes.statusCode).toBe(200);
    expect(portalRes.body).toContain('1. Avaliar no Google');
    expect(portalRes.body).toContain('x-safari-');
    expect(portalRes.body).not.toContain('name="cpf"');

    const capportBefore = await app.inject({ method: 'GET', url: '/capport/cafe-central' });
    expect(capportBefore.statusCode).toBe(200);
    expect(capportBefore.json()).toMatchObject({
      captive: true,
      'x-android-use-custom-tabs': 1,
    });

    const startRes = await app.inject({ method: 'GET', url: '/start/cafe-central' });
    expect(startRes.statusCode).toBe(302);

    const connectRes = await app.inject({
      method: 'POST',
      url: '/p/cafe-central/connect',
      payload: { mac: '11:22:33:44:55:66', ip: '10.50.0.242' },
    });
    expect(connectRes.statusCode).toBe(200);
    expect(connectRes.body).toContain('Wi-Fi liberado!');
    expect(connectRes.body).toContain('https://g.page/r/cafe-central/review');

    const capportAfter = await app.inject({ method: 'GET', url: '/capport/cafe-central' });
    expect(capportAfter.statusCode).toBe(200);
    expect(capportAfter.json()).toMatchObject({ captive: false });

    const goRes = await app.inject({
      method: 'GET',
      url: '/go/cafe-central?mac=11:22:33:44:55:77&ip=10.50.0.243',
    });
    expect(goRes.statusCode).toBe(302);
    expect(goRes.headers.location).toBe('https://g.page/r/cafe-central/review');

    const tenantAuth = `Basic ${Buffer.from('cafe:cafe1234').toString('base64')}`;
    const tenantAdmin = await app.inject({
      method: 'GET',
      url: '/t/cafe-central/admin',
      headers: { authorization: tenantAuth },
    });
    expect(tenantAdmin.statusCode).toBe(200);
    expect(tenantAdmin.body).not.toContain('Maria Cliente');

    const loginHtmlRes = await app.inject({ method: 'GET', url: '/p/cafe-central/login.html' });
    expect(loginHtmlRes.statusCode).toBe(200);
    expect(loginHtmlRes.body).toContain('/p/cafe-central');

    const rbScriptRes = await app.inject({
      method: 'POST',
      url: '/superadmin/tenants/2/rb-script',
      headers: { authorization: superAuth },
    });
    expect(rbScriptRes.statusCode).toBe(200);
    expect(rbScriptRes.body).toContain('/interface wireguard add');
    expect(rbScriptRes.body).toContain('/p/cafe-central/login.html');
  });

  it('GET / serves Sentinel Wi-Fi home page and GET /:slug serves tenant portal', async () => {
    const homeRes = await app.inject({ method: 'GET', url: '/' });
    expect(homeRes.statusCode).toBe(200);
    expect(homeRes.body).toContain('Sentinel Wi-Fi');

    const slugRes = await app.inject({ method: 'GET', url: '/default' });
    expect(slugRes.statusCode).toBe(200);
    expect(slugRes.body).toContain('/p/default/connect');

    const notFoundRes = await app.inject({ method: 'GET', url: '/nao-existe-404' });
    expect(notFoundRes.statusCode).toBe(404);
  });
});
