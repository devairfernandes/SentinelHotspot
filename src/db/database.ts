import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { env } from '../config/env.js';

let dbInstance: DatabaseSync | null = null;

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dbPath = customPath ?? env.DATABASE_PATH;
  const dir = path.dirname(dbPath);
  if (dbPath !== ':memory:' && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  dbInstance = new DatabaseSync(dbPath);
  dbInstance.exec('PRAGMA journal_mode = WAL;');
  dbInstance.exec('PRAGMA foreign_keys = ON;');
  runMigrations(dbInstance);
  seedDefaults(dbInstance);

  return dbInstance;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      logo_url TEXT NOT NULL DEFAULT '/imagens/logo.png',
      banner_title TEXT NOT NULL DEFAULT 'Wi-Fi Grátis',
      banner_subtitle TEXT NOT NULL DEFAULT 'Preencha seus dados abaixo para liberar seu acesso ao Wi-Fi.',
      portal_mode TEXT NOT NULL DEFAULT 'leads_ixc',
      ixc_base_url TEXT NOT NULL DEFAULT '',
      ixc_api_token TEXT NOT NULL DEFAULT '',
      ixc_check_contract INTEGER NOT NULL DEFAULT 1,
      google_review_url TEXT NOT NULL,
      whatsapp_sales_url TEXT NOT NULL DEFAULT '',
      whatsapp_finance_url TEXT NOT NULL DEFAULT '',
      client_duration_seconds INTEGER NOT NULL DEFAULT 7200,
      non_client_duration_seconds INTEGER NOT NULL DEFAULT 3600,
      blocked_duration_seconds INTEGER NOT NULL DEFAULT 3600,
      cooldown_hours INTEGER NOT NULL DEFAULT 24,
      admin_user TEXT NOT NULL DEFAULT 'admin',
      admin_password TEXT NOT NULL DEFAULT 'admin123',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS routers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1,
      nas_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 443,
      api_type TEXT NOT NULL DEFAULT 'rest',
      username TEXT NOT NULL,
      password TEXT NOT NULL,
      profile_client TEXT NOT NULL DEFAULT 'hotspot-2h',
      profile_visitor TEXT NOT NULL DEFAULT 'hotspot-1h',
      google_review_url TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      cpf TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT,
      lgpd_consent INTEGER NOT NULL DEFAULT 1,
      is_provider_client INTEGER NOT NULL DEFAULT 0,
      is_blocked_client INTEGER NOT NULL DEFAULT 0,
      ixc_client_id TEXT,
      ixc_client_name TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(tenant_id, cpf),
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_leads_client ON leads(is_provider_client);

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1,
      lead_id INTEGER,
      router_id INTEGER,
      nas_id TEXT,
      mac_address TEXT,
      ip_address TEXT,
      username_mikrotik TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      is_provider_client INTEGER NOT NULL DEFAULT 0,
      redirect_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'authorized',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
      FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE,
      FOREIGN KEY (router_id) REFERENCES routers(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_lead_created ON sessions(lead_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_mac ON sessions(mac_address);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  migrateLegacyTablesIfNeeded(db);
  db.exec('CREATE INDEX IF NOT EXISTS idx_leads_tenant_cpf ON leads(tenant_id, cpf);');
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === column);
}

function migrateLegacyTablesIfNeeded(db: DatabaseSync): void {
  if (!hasColumn(db, 'routers', 'tenant_id')) {
    db.exec('ALTER TABLE routers ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT 1;');
  }

  if (!hasColumn(db, 'leads', 'is_blocked_client')) {
    db.exec('ALTER TABLE leads ADD COLUMN is_blocked_client INTEGER NOT NULL DEFAULT 0;');
  }

  if (!hasColumn(db, 'leads', 'tenant_id')) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(`
      CREATE TABLE leads_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL DEFAULT 1,
        name TEXT NOT NULL,
        cpf TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT,
        lgpd_consent INTEGER NOT NULL DEFAULT 1,
        is_provider_client INTEGER NOT NULL DEFAULT 0,
        is_blocked_client INTEGER NOT NULL DEFAULT 0,
        ixc_client_id TEXT,
        ixc_client_name TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(tenant_id, cpf)
      );
      INSERT INTO leads_v2 (id, tenant_id, name, cpf, phone, email, lgpd_consent, is_provider_client, is_blocked_client, ixc_client_id, ixc_client_name, created_at, updated_at)
      SELECT id, 1, name, cpf, phone, email, lgpd_consent, is_provider_client, is_blocked_client, ixc_client_id, ixc_client_name, created_at, updated_at FROM leads;
      DROP TABLE leads;
      ALTER TABLE leads_v2 RENAME TO leads;
      CREATE INDEX IF NOT EXISTS idx_leads_tenant_cpf ON leads(tenant_id, cpf);
      CREATE INDEX IF NOT EXISTS idx_leads_client ON leads(is_provider_client);
    `);
    db.exec('PRAGMA foreign_keys = ON;');
  }

  if (!hasColumn(db, 'sessions', 'tenant_id')) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(`
      CREATE TABLE sessions_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL DEFAULT 1,
        lead_id INTEGER,
        router_id INTEGER,
        nas_id TEXT,
        mac_address TEXT,
        ip_address TEXT,
        username_mikrotik TEXT NOT NULL,
        duration_seconds INTEGER NOT NULL,
        is_provider_client INTEGER NOT NULL DEFAULT 0,
        redirect_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'authorized',
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO sessions_v2 (id, tenant_id, lead_id, router_id, nas_id, mac_address, ip_address, username_mikrotik, duration_seconds, is_provider_client, redirect_url, status, expires_at, created_at)
      SELECT id, 1, lead_id, router_id, nas_id, mac_address, ip_address, username_mikrotik, duration_seconds, is_provider_client, redirect_url, status, expires_at, created_at FROM sessions;
      DROP TABLE sessions;
      ALTER TABLE sessions_v2 RENAME TO sessions;
      CREATE INDEX IF NOT EXISTS idx_sessions_lead_created ON sessions(lead_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_mac ON sessions(mac_address);
    `);
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function seedDefaults(db: DatabaseSync): void {
  const existingTenant = db.prepare('SELECT id FROM tenants WHERE id = 1').get();
  if (!existingTenant) {
    const oldSettingsRows = db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const old = Object.fromEntries(oldSettingsRows.map((r) => [r.key, r.value]));

    db.prepare(
      `INSERT INTO tenants (
        id, slug, name, logo_url, banner_title, banner_subtitle, portal_mode,
        ixc_base_url, ixc_api_token, ixc_check_contract,
        google_review_url, whatsapp_sales_url, whatsapp_finance_url,
        client_duration_seconds, non_client_duration_seconds, blocked_duration_seconds,
        cooldown_hours, admin_user, admin_password, active
      ) VALUES (1, 'default', ?, '/imagens/logo.png', ?, ?, 'leads_ixc', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ).run(
      old.app_name || env.APP_NAME,
      old.banner_title || 'Wi-Fi Grátis',
      old.banner_subtitle || 'Preencha seus dados abaixo para liberar seu acesso ao Wi-Fi.',
      env.IXC_BASE_URL,
      env.IXC_API_TOKEN,
      env.IXC_CHECK_CONTRACT ? 1 : 0,
      old.google_review_url || env.GOOGLE_REVIEW_URL,
      old.whatsapp_sales_url || env.WHATSAPP_SALES_URL,
      old.whatsapp_finance_url || env.WHATSAPP_FINANCE_URL,
      Number(old.client_duration_seconds || env.CLIENT_DURATION_SECONDS),
      Number(old.non_client_duration_seconds || env.NON_CLIENT_DURATION_SECONDS),
      Number(old.blocked_duration_seconds || env.BLOCKED_CLIENT_DURATION_SECONDS),
      Number(old.cooldown_hours || env.COOLDOWN_HOURS),
      env.ADMIN_USER,
      env.ADMIN_PASSWORD,
    );
  }
}
