import crypto from 'node:crypto';
import net from 'node:net';
import { env } from '../config/env.js';
import { RouterRecord } from '../db/repositories.js';
import { formatDurationMikrotik } from '../utils/cpf.js';

export interface MikrotikTarget {
  host: string;
  port: number;
  apiType: 'rest' | 'api' | 'mock';
  username: string;
  password: string;
  profileClient: string;
  profileVisitor: string;
}

export interface ProvisionUserInput {
  cpf: string;
  isClient: boolean;
  durationSeconds: number;
  macAddress?: string;
  ipAddress?: string;
  router?: RouterRecord;
  skipActiveLogin?: boolean;
}

export interface ProvisionUserResult {
  username: string;
  password: string;
  limitUptime: string;
  profile: string;
  mode: 'rest' | 'api' | 'mock';
}

function resolveTarget(router?: RouterRecord): MikrotikTarget {
  if (router) {
    return {
      host: router.host,
      port: router.port,
      apiType: router.api_type,
      username: router.username,
      password: router.password,
      profileClient: router.profile_client,
      profileVisitor: router.profile_visitor,
    };
  }

  return {
    host: env.MIKROTIK_HOST,
    port: env.MIKROTIK_PORT,
    apiType: env.MIKROTIK_MOCK_MODE ? 'mock' : env.MIKROTIK_API_TYPE,
    username: env.MIKROTIK_USER,
    password: env.MIKROTIK_PASSWORD,
    profileClient: env.MIKROTIK_PROFILE_CLIENT,
    profileVisitor: env.MIKROTIK_PROFILE_VISITOR,
  };
}

/**
 * Provisiona ou atualiza usuário temporário no Hotspot do MikroTik
 * com `limit-uptime` (2h para cliente IXC, 1h para visitante/bloqueado).
 */
export async function provisionHotspotUser(
  input: ProvisionUserInput,
): Promise<ProvisionUserResult> {
  const target = resolveTarget(input.router);
  const username = `hs_${input.cpf}`;
  const password = crypto.randomBytes(6).toString('hex');
  const limitUptime = formatDurationMikrotik(input.durationSeconds);
  const profile = input.isClient ? target.profileClient : target.profileVisitor;
  const comment = `${input.isClient ? 'CLIENTE-IXC' : 'VISITANTE'} | MAC:${input.macAddress ?? 'N/A'}`;

  if (target.apiType === 'mock' || env.MIKROTIK_MOCK_MODE) {
    return {
      username,
      password,
      limitUptime,
      profile,
      mode: 'mock',
    };
  }

  if (target.apiType === 'rest') {
    await upsertViaRestApi(target, {
      username,
      password,
      limitUptime,
      profile,
      comment,
      ipAddress: input.ipAddress,
      macAddress: input.macAddress,
    });
    return { username, password, limitUptime, profile, mode: 'rest' };
  }

  await upsertViaRouterOsApi(target, {
    username,
    password,
    limitUptime,
    profile,
    comment,
    ipAddress: input.ipAddress,
    macAddress: input.macAddress,
    skipActiveLogin: input.skipActiveLogin,
  });
  return { username, password, limitUptime, profile, mode: 'api' };
}

/**
 * Autentica uma sessão já provisionada diretamente no Hotspot ativo (usado no fluxo Safari/iOS).
 */
export async function activateHotspotSession(input: {
  username: string;
  password: string;
  ipAddress?: string;
  macAddress?: string;
  router?: RouterRecord;
}): Promise<void> {
  const target = resolveTarget(input.router);
  if (target.apiType !== 'api' || env.MIKROTIK_MOCK_MODE || !input.ipAddress) {
    return;
  }

  const api = new NativeRouterOsApi(target.host, target.port || 8728, 8000);
  await api.connect();
  try {
    await api.login(target.username, target.password);
    const loginArgs = [
      `=user=${input.username}`,
      `=password=${input.password}`,
      `=ip=${input.ipAddress}`,
    ];
    if (input.macAddress) {
      loginArgs.push(`=mac-address=${input.macAddress}`);
    }
    await api.command('/ip/hotspot/active/login', loginArgs);
  } finally {
    api.close();
  }
}

/**
 * Consulta rapidamente se há algum dispositivo ainda não autenticado no Hotspot da RB
 * (usado pelo endpoint RFC 8908 Capport API).
 */
export async function hasUnauthenticatedHotspotHosts(router?: RouterRecord): Promise<boolean> {
  const target = resolveTarget(router);
  if (target.apiType === 'mock' || env.MIKROTIK_MOCK_MODE) {
    return true;
  }
  if (target.apiType !== 'api') {
    return true;
  }

  const api = new NativeRouterOsApi(target.host, target.port || 8728, 2500);
  try {
    await api.connect();
    await api.login(target.username, target.password);
    const hosts = await api.command('/ip/hotspot/host/print');
    if (hosts.length === 0) return true;
    return hosts.some((h) => h.authorized === 'false' && h.bypassed !== 'true');
  } catch {
    return true;
  } finally {
    api.close();
  }
}

async function upsertViaRestApi(
  target: MikrotikTarget,
  user: {
    username: string;
    password: string;
    limitUptime: string;
    profile: string;
    comment: string;
    ipAddress?: string;
    macAddress?: string;
  },
): Promise<void> {
  const protocol = target.port === 80 ? 'http' : 'https';
  const baseUrl = `${protocol}://${target.host}:${target.port}/rest/ip/hotspot/user`;
  const auth = `Basic ${Buffer.from(`${target.username}:${target.password}`).toString('base64')}`;

  if (env.MIKROTIK_ALLOW_SELF_SIGNED_TLS && protocol === 'https') {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }

  const findRes = await fetch(`${baseUrl}?name=${encodeURIComponent(user.username)}`, {
    headers: { Authorization: auth },
    signal: AbortSignal.timeout(6000),
  });

  if (!findRes.ok) {
    throw new Error(`MikroTik REST GET falhou (${findRes.status})`);
  }

  const existing = (await findRes.json()) as Array<{ '.id': string }>;
  const payload = {
    name: user.username,
    password: user.password,
    profile: user.profile,
    'limit-uptime': user.limitUptime,
    comment: user.comment,
    disabled: 'false',
  };

  if (existing.length > 0) {
    const id = existing[0]['.id'];
    const patchRes = await fetch(`${baseUrl}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000),
    });
    if (!patchRes.ok) {
      throw new Error(`MikroTik REST PATCH falhou (${patchRes.status})`);
    }
    return;
  }

  const putRes = await fetch(baseUrl, {
    method: 'PUT',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(6000),
  });
  if (!putRes.ok) {
    throw new Error(`MikroTik REST PUT falhou (${putRes.status})`);
  }
}

async function upsertViaRouterOsApi(
  target: MikrotikTarget,
  user: {
    username: string;
    password: string;
    limitUptime: string;
    profile: string;
    comment: string;
    ipAddress?: string;
    macAddress?: string;
    skipActiveLogin?: boolean;
  },
): Promise<void> {
  const api = new NativeRouterOsApi(target.host, target.port || 8728, 8000);
  await api.connect();
  try {
    await api.login(target.username, target.password);
    const existing = await api.command('/ip/hotspot/user/print', [`?name=${user.username}`]);

    if (existing.length > 0 && existing[0]['.id']) {
      const id = existing[0]['.id'];
      await api.command('/ip/hotspot/user/set', [
        `=.id=${id}`,
        `=password=${user.password}`,
        `=profile=${user.profile}`,
        `=limit-uptime=${user.limitUptime}`,
        `=comment=${user.comment}`,
        '=disabled=no',
      ]);
      try {
        await api.command('/ip/hotspot/user/reset-counters', [`=.id=${id}`]);
      } catch {
        // Ignora caso versão não suporte
      }
    } else {
      await api.command('/ip/hotspot/user/add', [
        `=name=${user.username}`,
        `=password=${user.password}`,
        `=profile=${user.profile}`,
        `=limit-uptime=${user.limitUptime}`,
        `=comment=${user.comment}`,
      ]);
    }

    if (user.ipAddress && !user.skipActiveLogin) {
      try {
        const loginArgs = [
          `=user=${user.username}`,
          `=password=${user.password}`,
          `=ip=${user.ipAddress}`,
        ];
        if (user.macAddress) {
          loginArgs.push(`=mac-address=${user.macAddress}`);
        }
        await api.command('/ip/hotspot/active/login', loginArgs);
      } catch {
        // Caso falhe login ativo via API, o navegador conclui via GET link-login-only
      }
    }
  } finally {
    api.close();
  }
}

/**
 * Cliente nativo leve para RouterOS API (v6 e v7+) usando `node:net`.
 */
class NativeRouterOsApi {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private pendingResolve: ((sentences: Array<Record<string, string>>) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private collected: Array<Record<string, string>> = [];
  private currentSentence: Record<string, string> = {};

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 8000,
  ) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(this.port, this.host);
      this.socket = socket;
      socket.setTimeout(this.timeoutMs);

      const onError = (err: Error) => {
        if (this.pendingReject) {
          this.pendingReject(err);
          this.pendingResolve = null;
          this.pendingReject = null;
        }
        reject(err);
      };

      socket.once('error', onError);
      socket.once('timeout', () => {
        socket.destroy();
        onError(new Error(`MikroTik API timeout (${this.timeoutMs}ms)`));
      });

      socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.processBuffer();
      });

      socket.once('connect', () => {
        socket.removeListener('error', onError);
        resolve();
      });
    });
  }

  async login(username: string, password: string): Promise<void> {
    const res = await this.command('/login', [`=name=${username}`, `=password=${password}`]);
    if (res[0]?.ret) {
      // Fallback para RouterOS v6 antigo (< 6.43) com challenge MD5
      const challenge = Buffer.from(res[0].ret, 'hex');
      const md5 = crypto
        .createHash('md5')
        .update(Buffer.concat([Buffer.from([0]), Buffer.from(password, 'utf8'), challenge]))
        .digest('hex');
      await this.command('/login', [`=name=${username}`, `=response=00${md5}`]);
    }
  }

  command(cmd: string, params: string[] = []): Promise<Array<Record<string, string>>> {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) {
        return reject(new Error('Socket MikroTik desconectado'));
      }
      this.collected = [];
      this.currentSentence = {};
      this.pendingResolve = resolve;
      this.pendingReject = reject;

      const words = [cmd, ...params];
      const chunks = words.map((w) => encodeWord(w));
      chunks.push(Buffer.from([0]));
      this.socket.write(Buffer.concat(chunks));
    });
  }

  close(): void {
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
  }

  private processBuffer(): void {
    while (this.buffer.length > 0) {
      const decoded = decodeLength(this.buffer);
      if (!decoded) return;
      const { length, offset } = decoded;
      if (this.buffer.length < offset + length) return;

      const word = this.buffer.subarray(offset, offset + length).toString('utf8');
      this.buffer = this.buffer.subarray(offset + length);

      if (length === 0) {
        const tag = this.currentSentence._type;
        if (tag === '!re') {
          this.collected.push({ ...this.currentSentence });
        } else if (tag === '!done') {
          if (Object.keys(this.currentSentence).length > 1) {
            this.collected.push({ ...this.currentSentence });
          }
          const res = this.pendingResolve;
          this.pendingResolve = null;
          this.pendingReject = null;
          res?.(this.collected);
        } else if (tag === '!trap' || tag === '!fatal') {
          const msg = this.currentSentence.message || 'Erro retornado pelo MikroTik';
          const rej = this.pendingReject;
          this.pendingResolve = null;
          this.pendingReject = null;
          rej?.(new Error(msg));
        }
        this.currentSentence = {};
      } else if (word.startsWith('!')) {
        this.currentSentence._type = word;
      } else if (word.startsWith('=')) {
        const eqIdx = word.indexOf('=', 1);
        if (eqIdx > 1) {
          const key = word.slice(1, eqIdx);
          const val = word.slice(eqIdx + 1);
          this.currentSentence[key] = val;
        }
      }
    }
  }
}

function encodeWord(word: string): Buffer {
  const body = Buffer.from(word, 'utf8');
  const len = body.length;
  let lenBuf: Buffer;
  if (len < 0x80) {
    lenBuf = Buffer.from([len]);
  } else if (len < 0x4000) {
    lenBuf = Buffer.from([(len >> 8) | 0x80, len & 0xff]);
  } else if (len < 0x200000) {
    lenBuf = Buffer.from([(len >> 16) | 0xc0, (len >> 8) & 0xff, len & 0xff]);
  } else {
    lenBuf = Buffer.from([
      (len >> 24) | 0xe0,
      (len >> 16) & 0xff,
      (len >> 8) & 0xff,
      len & 0xff,
    ]);
  }
  return Buffer.concat([lenBuf, body]);
}

function decodeLength(buf: Buffer): { length: number; offset: number } | null {
  if (buf.length === 0) return null;
  const b0 = buf[0];
  if ((b0 & 0x80) === 0) return { length: b0, offset: 1 };
  if ((b0 & 0xc0) === 0x80) {
    if (buf.length < 2) return null;
    return { length: ((b0 & 0x3f) << 8) | buf[1], offset: 2 };
  }
  if ((b0 & 0xe0) === 0xc0) {
    if (buf.length < 3) return null;
    return { length: ((b0 & 0x1f) << 16) | (buf[1] << 8) | buf[2], offset: 3 };
  }
  if (buf.length < 4) return null;
  return {
    length: ((b0 & 0x0f) << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3],
    offset: 4,
  };
}
