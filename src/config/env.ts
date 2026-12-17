import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default('0.0.0.0'),
  APP_NAME: z.string().default('Sentinel Wi-Fi'),
  PUBLIC_URL: z.string().default('http://localhost:3000'),
  DATABASE_PATH: z.string().default('./data/hotspot.db'),

  CLIENT_DURATION_SECONDS: z.coerce.number().default(7200),
  NON_CLIENT_DURATION_SECONDS: z.coerce.number().default(3600),
  BLOCKED_CLIENT_DURATION_SECONDS: z.coerce.number().default(3600),
  COOLDOWN_HOURS: z.coerce.number().default(24),

  GOOGLE_REVIEW_URL: z.string().default('https://g.page/r/SEU_LINK_DO_GOOGLE/review'),
  WHATSAPP_SALES_URL: z.string().default(''),
  WHATSAPP_FINANCE_URL: z.string().default(''),
  IXC_CACHE_TTL_MINUTES: z.coerce.number().default(15),

  IXC_MOCK_MODE: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() === 'true'),
  IXC_BASE_URL: z.string().default(''),
  IXC_API_TOKEN: z.string().default(''),
  IXC_TOKEN: z.string().optional(),
  IXC_CHECK_CONTRACT: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() === 'true'),

  MIKROTIK_MOCK_MODE: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() === 'true'),
  MIKROTIK_API_TYPE: z.enum(['rest', 'api', 'mock']).default('rest'),
  MIKROTIK_HOST: z.string().default('192.168.88.1'),
  MIKROTIK_PORT: z.coerce.number().default(443),
  MIKROTIK_USER: z.string().default('hotspot-api'),
  MIKROTIK_PASSWORD: z.string().default(''),
  MIKROTIK_PROFILE_CLIENT: z.string().default('hotspot-2h'),
  MIKROTIK_PROFILE_VISITOR: z.string().default('hotspot-1h'),
  MIKROTIK_ALLOW_SELF_SIGNED_TLS: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() === 'true'),

  ADMIN_USER: z.string().default('admin'),
  ADMIN_PASSWORD: z.string().default('admin123'),

  WG_ENDPOINT: z.string().default('vpn.seudominio.com:51820'),
  WG_SERVER_PUBLIC_KEY: z.string().default(''),
  WG_SUBNET_PREFIX: z.string().default('10.99.0.'),
});

const parsedEnv = envSchema.parse(process.env);
export const env = {
  ...parsedEnv,
  IXC_API_TOKEN: parsedEnv.IXC_API_TOKEN || parsedEnv.IXC_TOKEN || '',
};
