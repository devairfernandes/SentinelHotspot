import { getDb } from './database.js';

export type PortalMode = 'leads_ixc' | 'leads_only' | 'google_review_only';

export interface TenantRecord {
  id: number;
  slug: string;
  name: string;
  logo_url: string;
  banner_title: string;
  banner_subtitle: string;
  portal_mode: PortalMode;
  ixc_base_url: string;
  ixc_api_token: string;
  ixc_check_contract: number;
  google_review_url: string;
  whatsapp_sales_url: string;
  whatsapp_finance_url: string;
  client_duration_seconds: number;
  non_client_duration_seconds: number;
  blocked_duration_seconds: number;
  cooldown_hours: number;
  admin_user: string;
  admin_password: string;
  active: number;
  created_at: string;
}

export interface RouterRecord {
  id: number;
  tenant_id: number;
  nas_id: string;
  name: string;
  host: string;
  port: number;
  api_type: 'rest' | 'api' | 'mock';
  username: string;
  password: string;
  profile_client: string;
  profile_visitor: string;
  google_review_url: string;
  active: number;
  created_at: string;
}

export interface LeadRecord {
  id: number;
  tenant_id: number;
  name: string;
  cpf: string;
  phone: string;
  email: string | null;
  lgpd_consent: number;
  is_provider_client: number;
  is_blocked_client: number;
  ixc_client_id: string | null;
  ixc_client_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionRecord {
  id: number;
  tenant_id: number;
  lead_id: number | null;
  router_id: number | null;
  nas_id: string | null;
  mac_address: string | null;
  ip_address: string | null;
  username_mikrotik: string;
  duration_seconds: number;
  is_provider_client: number;
  redirect_url: string;
  status: string;
  expires_at: string;
  created_at: string;
}

export const tenantsRepo = {
  listWithStats(): Array<TenantRecord & { leads_count: number; routers_count: number }> {
    const db = getDb();
    return db
      .prepare(
        `SELECT t.*,
          (SELECT COUNT(*) FROM leads l WHERE l.tenant_id = t.id) as leads_count,
          (SELECT COUNT(*) FROM routers r WHERE r.tenant_id = t.id) as routers_count
         FROM tenants t
         ORDER BY t.id ASC`,
      )
      .all() as unknown as Array<TenantRecord & { leads_count: number; routers_count: number }>;
  },

  findBySlug(slug: string): TenantRecord | undefined {
    const db = getDb();
    return db
      .prepare('SELECT * FROM tenants WHERE slug = ?')
      .get(slug) as unknown as TenantRecord | undefined;
  },

  findById(id: number): TenantRecord | undefined {
    const db = getDb();
    return db
      .prepare('SELECT * FROM tenants WHERE id = ?')
      .get(id) as unknown as TenantRecord | undefined;
  },

  getDefault(): TenantRecord {
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM tenants WHERE active = 1 ORDER BY id ASC LIMIT 1')
      .get() as unknown as TenantRecord | undefined;
    if (!row) {
      throw new Error('Nenhum tenant ativo encontrado.');
    }
    return row;
  },

  create(input: {
    slug: string;
    name: string;
    logo_url?: string;
    portal_mode: PortalMode;
    google_review_url: string;
    admin_user: string;
    admin_password: string;
    ixc_base_url?: string;
    ixc_api_token?: string;
  }): TenantRecord {
    const db = getDb();
    const res = db
      .prepare(
        `INSERT INTO tenants (
          slug, name, logo_url, banner_title, banner_subtitle, portal_mode,
          google_review_url, admin_user, admin_password, ixc_base_url, ixc_api_token
        ) VALUES (?, ?, ?, 'Wi-Fi Grátis', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.slug,
        input.name,
        input.logo_url || '/imagens/logo.png',
        input.portal_mode === 'google_review_only'
          ? 'Clique abaixo para conectar gratuitamente e nos avaliar no Google.'
          : 'Preencha seus dados abaixo para liberar seu acesso ao Wi-Fi.',
        input.portal_mode,
        input.google_review_url,
        input.admin_user,
        input.admin_password,
        input.ixc_base_url || '',
        input.ixc_api_token || '',
      );

    return this.findById(Number(res.lastInsertRowid))!;
  },

  updateSettings(
    id: number,
    input: Partial<Omit<TenantRecord, 'id' | 'slug' | 'created_at'>>,
  ): void {
    const db = getDb();
    const entries = Object.entries(input).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return;
    const setSql = entries.map(([k]) => `${k} = ?`).join(', ');
    db.prepare(`UPDATE tenants SET ${setSql} WHERE id = ?`).run(
      ...(entries.map(([, v]) => v) as Array<string | number>),
      id,
    );
  },

  toggleActive(id: number): void {
    const db = getDb();
    db.prepare('UPDATE tenants SET active = CASE WHEN active = 1 THEN 0 ELSE 1 END WHERE id = ?').run(
      id,
    );
  },

  delete(id: number): void {
    if (id === 1) return; // Protege o tenant principal
    const db = getDb();
    db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
  },
};

export const routersRepo = {
  list(tenantId: number): RouterRecord[] {
    const db = getDb();
    return db
      .prepare('SELECT * FROM routers WHERE tenant_id = ? ORDER BY id DESC')
      .all(tenantId) as unknown as RouterRecord[];
  },

  findByNasId(nasId: string): RouterRecord | undefined {
    const db = getDb();
    return db
      .prepare('SELECT * FROM routers WHERE nas_id = ? AND active = 1')
      .get(nasId) as unknown as RouterRecord | undefined;
  },

  create(input: Omit<RouterRecord, 'id' | 'created_at'>): RouterRecord {
    const db = getDb();
    const res = db
      .prepare(
        `INSERT INTO routers (tenant_id, nas_id, name, host, port, api_type, username, password, profile_client, profile_visitor, google_review_url, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.tenant_id,
        input.nas_id,
        input.name,
        input.host,
        input.port,
        input.api_type,
        input.username,
        input.password,
        input.profile_client,
        input.profile_visitor,
        input.google_review_url,
        input.active,
      );
    return db
      .prepare('SELECT * FROM routers WHERE id = ?')
      .get(res.lastInsertRowid) as unknown as RouterRecord;
  },

  delete(id: number, tenantId: number): void {
    const db = getDb();
    db.prepare('DELETE FROM routers WHERE id = ? AND tenant_id = ?').run(id, tenantId);
  },
};

export const leadsRepo = {
  upsert(input: {
    tenant_id: number;
    name: string;
    cpf: string;
    phone: string;
    email?: string | null;
    lgpd_consent: boolean;
    is_provider_client: boolean;
    is_blocked_client?: boolean;
    ixc_client_id?: string | null;
    ixc_client_name?: string | null;
  }): LeadRecord {
    const db = getDb();
    db.prepare(
      `INSERT INTO leads (tenant_id, name, cpf, phone, email, lgpd_consent, is_provider_client, is_blocked_client, ixc_client_id, ixc_client_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, cpf) DO UPDATE SET
         name = excluded.name,
         phone = excluded.phone,
         email = excluded.email,
         lgpd_consent = excluded.lgpd_consent,
         is_provider_client = excluded.is_provider_client,
         is_blocked_client = excluded.is_blocked_client,
         ixc_client_id = excluded.ixc_client_id,
         ixc_client_name = excluded.ixc_client_name,
         updated_at = datetime('now')`,
    ).run(
      input.tenant_id,
      input.name,
      input.cpf,
      input.phone,
      input.email ?? null,
      input.lgpd_consent ? 1 : 0,
      input.is_provider_client ? 1 : 0,
      input.is_blocked_client ? 1 : 0,
      input.ixc_client_id ?? null,
      input.ixc_client_name ?? null,
    );

    return db
      .prepare('SELECT * FROM leads WHERE tenant_id = ? AND cpf = ?')
      .get(input.tenant_id, input.cpf) as unknown as LeadRecord;
  },

  list(
    tenantId: number,
    filter?: {
      type?: 'all' | 'client' | 'blocked' | 'visitor';
      search?: string;
      month?: string;
    },
  ): LeadRecord[] {
    const db = getDb();
    const conditions: string[] = ['tenant_id = ?'];
    const params: (string | number)[] = [tenantId];

    if (filter?.type === 'client') {
      conditions.push('is_provider_client = 1 AND is_blocked_client = 0');
    } else if (filter?.type === 'blocked') {
      conditions.push('is_blocked_client = 1');
    } else if (filter?.type === 'visitor') {
      conditions.push('is_provider_client = 0 AND is_blocked_client = 0');
    }

    if (filter?.month && /^\d{4}-\d{2}$/.test(filter.month)) {
      conditions.push("strftime('%Y-%m', updated_at) = ?");
      params.push(filter.month);
    }

    if (filter?.search && filter.search.trim() !== '') {
      const q = `%${filter.search.trim()}%`;
      conditions.push('(name LIKE ? OR cpf LIKE ? OR phone LIKE ? OR email LIKE ?)');
      params.push(q, q, q, q);
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    return db
      .prepare(`SELECT * FROM leads ${where} ORDER BY updated_at DESC LIMIT 500`)
      .all(...params) as unknown as LeadRecord[];
  },

  availableMonths(tenantId: number): string[] {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT DISTINCT strftime('%Y-%m', updated_at) as month
         FROM leads
         WHERE tenant_id = ? AND updated_at IS NOT NULL
         ORDER BY month DESC`,
      )
      .all(tenantId) as Array<{ month: string | null }>;
    return rows.map((r) => r.month).filter((m): m is string => Boolean(m));
  },

  delete(id: number, tenantId: number): void {
    const db = getDb();
    db.prepare('DELETE FROM leads WHERE id = ? AND tenant_id = ?').run(id, tenantId);
  },

  clear(
    tenantId: number,
    filter?: {
      type?: 'all' | 'client' | 'blocked' | 'visitor';
      month?: string;
    },
  ): void {
    const db = getDb();
    const conditions: string[] = ['tenant_id = ?'];
    const params: (string | number)[] = [tenantId];

    if (filter?.type === 'client') {
      conditions.push('is_provider_client = 1 AND is_blocked_client = 0');
    } else if (filter?.type === 'blocked') {
      conditions.push('is_blocked_client = 1');
    } else if (filter?.type === 'visitor') {
      conditions.push('is_provider_client = 0 AND is_blocked_client = 0');
    }

    if (filter?.month && /^\d{4}-\d{2}$/.test(filter.month)) {
      conditions.push("strftime('%Y-%m', updated_at) = ?");
      params.push(filter.month);
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    db.prepare(`DELETE FROM leads ${where}`).run(...params);
  },

  stats(tenantId: number): {
    totalLeads: number;
    totalClients: number;
    totalBlocked: number;
    totalVisitors: number;
    sessionsToday: number;
  } {
    const db = getDb();
    const leadsRow = db
      .prepare(
        `SELECT
          COUNT(*) as total,
          COALESCE(SUM(CASE WHEN is_provider_client = 1 AND is_blocked_client = 0 THEN 1 ELSE 0 END), 0) as clients,
          COALESCE(SUM(CASE WHEN is_blocked_client = 1 THEN 1 ELSE 0 END), 0) as blocked,
          COALESCE(SUM(CASE WHEN is_provider_client = 0 AND is_blocked_client = 0 THEN 1 ELSE 0 END), 0) as visitors
         FROM leads
         WHERE tenant_id = ?`,
      )
      .get(tenantId) as { total: number; clients: number; blocked: number; visitors: number };

    const sessionsRow = db
      .prepare(
        `SELECT COUNT(*) as today FROM sessions WHERE tenant_id = ? AND date(created_at) = date('now') AND status = 'authorized'`,
      )
      .get(tenantId) as { today: number };

    return {
      totalLeads: leadsRow.total,
      totalClients: leadsRow.clients,
      totalBlocked: leadsRow.blocked,
      totalVisitors: leadsRow.visitors,
      sessionsToday: sessionsRow.today,
    };
  },
};

export const sessionsRepo = {
  findRecentAuthorizedByCpf(
    tenantId: number,
    cpf: string,
    cooldownHours: number,
  ): SessionRecord | undefined {
    const db = getDb();
    return db
      .prepare(
        `SELECT s.* FROM sessions s
         INNER JOIN leads l ON l.id = s.lead_id
         WHERE s.tenant_id = ?
           AND l.cpf = ?
           AND s.status = 'authorized'
           AND datetime(s.created_at) >= datetime('now', ?)
         ORDER BY s.created_at DESC
         LIMIT 1`,
      )
      .get(tenantId, cpf, `-${cooldownHours} hours`) as unknown as SessionRecord | undefined;
  },

  create(input: Omit<SessionRecord, 'id' | 'created_at'>): SessionRecord {
    const db = getDb();
    const res = db
      .prepare(
        `INSERT INTO sessions (tenant_id, lead_id, router_id, nas_id, mac_address, ip_address, username_mikrotik, duration_seconds, is_provider_client, redirect_url, status, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.tenant_id,
        input.lead_id,
        input.router_id,
        input.nas_id,
        input.mac_address,
        input.ip_address,
        input.username_mikrotik,
        input.duration_seconds,
        input.is_provider_client,
        input.redirect_url,
        input.status,
        input.expires_at,
      );

    return db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(res.lastInsertRowid) as unknown as SessionRecord;
  },
};
