import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { env } from '../config/env.js';
import { getDb } from '../db/database.js';
import { routersRepo, TenantRecord } from '../db/repositories.js';

export interface ProvisionRbResult {
  nasId: string;
  vpnIp: string;
  apiUser: string;
  apiPassword: string;
  clientPublicKey: string;
  vpnAppliedOnServer: boolean;
  script: string;
}

/**
 * Gera par de chaves WireGuard (Curve25519/X25519) nativamente em Node.js.
 */
export function generateWireGuardKeypair(): { privateKey: string; publicKey: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const privDer = privateKey.export({ format: 'der', type: 'pkcs8' });
  const pubDer = publicKey.export({ format: 'der', type: 'spki' });
  return {
    privateKey: privDer.subarray(-32).toString('base64'),
    publicKey: pubDer.subarray(-32).toString('base64'),
  };
}

function getNextVpnIp(): string {
  const db = getDb();
  const prefix = env.WG_SUBNET_PREFIX;
  const rows = db
    .prepare('SELECT host FROM routers WHERE host LIKE ?')
    .all(`${prefix}%`) as Array<{ host: string }>;

  const used = new Set<number>([1, 2]); // .1 é a VPS, .2 é reservado
  for (const r of rows) {
    const oct = Number(r.host.slice(prefix.length));
    if (Number.isInteger(oct) && oct >= 2 && oct <= 254) {
      used.add(oct);
    }
  }

  for (let i = 3; i <= 254; i++) {
    if (!used.has(i)) return `${prefix}${i}`;
  }
  throw new Error('Sem IPs livres na sub-rede VPN 10.99.0.0/24');
}

function getServerPublicKey(): string {
  if (env.WG_SERVER_PUBLIC_KEY) return env.WG_SERVER_PUBLIC_KEY;
  try {
    if (fs.existsSync('/etc/wireguard/server_public.key')) {
      return fs.readFileSync('/etc/wireguard/server_public.key', 'utf8').trim();
    }
  } catch {
    // ignore
  }
  return 'CHAVE_PUBLICA_DA_VPS';
}

function applyPeerOnVps(name: string, publicKey: string, vpnIp: string): boolean {
  if (process.platform !== 'linux') return false;
  try {
    execFileSync('sudo', ['-n', 'wg', 'set', 'wg0', 'peer', publicKey, 'allowed-ips', `${vpnIp}/32`], {
      stdio: 'ignore',
    });
    const peerBlock = `\n# Peer: ${name}\n[Peer]\nPublicKey = ${publicKey}\nAllowedIPs = ${vpnIp}/32\n`;
    execFileSync('sudo', ['-n', 'tee', '-a', '/etc/wireguard/wg0.conf'], {
      input: peerBlock,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Provisiona VPN + roteador no banco do tenant e retorna o script completo
 * pronto para colar no Terminal do MikroTik.
 */
export function generateTenantRbScript(tenant: TenantRecord): ProvisionRbResult {
  const nasId = tenant.slug;
  const vpnIp = getNextVpnIp();
  const apiUser = 'hotspot-api';
  const apiPassword = crypto.randomBytes(8).toString('hex');
  const { privateKey, publicKey } = generateWireGuardKeypair();
  const serverPublicKey = getServerPublicKey();
  const [endpointHost, endpointPort = '51820'] = env.WG_ENDPOINT.split(':');
  const publicHost = env.PUBLIC_URL.replace(/^https?:\/\//, '').split('/')[0];
  const publicBase = env.PUBLIC_URL.replace(/\/+$/, '');

  const vpnAppliedOnServer = applyPeerOnVps(nasId, publicKey, vpnIp);

  // Cadastra ou atualiza o roteador automaticamente no painel do tenant
  const existing = routersRepo.findByNasId(nasId);
  if (!existing) {
    routersRepo.create({
      tenant_id: tenant.id,
      nas_id: nasId,
      name: `RB ${tenant.name}`,
      host: vpnIp,
      port: 8728,
      api_type: 'api',
      username: apiUser,
      password: apiPassword,
      profile_client: 'hotspot-2h',
      profile_visitor: 'hotspot-1h',
      google_review_url: tenant.google_review_url,
      active: 1,
    });
  }

  const script = `# ==========================================================
# Script Completo MikroTik - ${tenant.name} (${nasId})
# Cole tudo no New Terminal do Winbox
# ==========================================================

# 1. Identidade da RB (precisa bater com o NAS ID no painel)
/system identity set name="${nasId}"

# 2. VPN WireGuard Split Tunnel (somente gerencia, sem trafego de clientes)
/interface wireguard add name=wg-hotspot listen-port=51821 private-key="${privateKey}"
/interface wireguard peers add interface=wg-hotspot public-key="${serverPublicKey}" endpoint-address=${endpointHost} endpoint-port=${endpointPort} allowed-address=${env.WG_SUBNET_PREFIX}1/32 persistent-keepalive=25
/ip address add address=${vpnIp}/24 interface=wg-hotspot

# 3. API e Usuario dedicado (liberado apenas pela VPN)
/ip service set api disabled=no port=8728
/user group add name=hotspot-api-group policy=api,read,write
/user add name=${apiUser} group=hotspot-api-group password="${apiPassword}"
/ip firewall filter add chain=input protocol=tcp dst-port=8728 in-interface=wg-hotspot action=accept place-before=0 comment="Hotspot API via VPN"

# 4. Perfis de tempo e Login HTTP-PAP habilitado no Hotspot
/ip hotspot profile set [find] login-by=cookie,http-chap,http-pap
/ip hotspot user profile add name=hotspot-2h session-timeout=2h keepalive-timeout=2m
/ip hotspot user profile add name=hotspot-1h session-timeout=1h keepalive-timeout=2m

# 5. DHCP Option 114 (RFC 8910 / RFC 8908 - Abre Chrome Custom Tabs no Android 12+ com conta Google logada!)
/ip dhcp-server option add code=114 name=capport-hotspot value="'${publicBase}/capport/${tenant.slug}'"
/ip dhcp-server network set [find] dhcp-option=capport-hotspot

# 6. Walled Garden (bloqueia deteccao automatica de internet do Android/iOS e libera portal + Google Review)
/ip hotspot walled-garden add dst-host=connectivitycheck.gstatic.com action=deny
/ip hotspot walled-garden add dst-host=clients3.google.com action=deny
/ip hotspot walled-garden add dst-host=connectivitycheck.android.com action=deny
/ip hotspot walled-garden add dst-host=captive.apple.com action=deny
/ip hotspot walled-garden add dst-host=${publicHost} action=allow
/ip hotspot walled-garden add dst-host=*.sentineldns.net action=allow
/ip hotspot walled-garden add dst-host=g.page action=allow
/ip hotspot walled-garden add dst-host=*.google.com action=allow
/ip hotspot walled-garden add dst-host=*.googleapis.com action=allow
/ip hotspot walled-garden add dst-host=accounts.google.com action=allow
/ip hotspot walled-garden add dst-host=*.gstatic.com action=allow
/ip hotspot walled-garden add dst-host=*.googleusercontent.com action=allow

# 7. Baixa automaticamente o login.html na pasta correta do Hotspot (flash ou padrao)
:if ([:len [/file find name="flash/flash/hotspot"]] > 0) do={
  /tool fetch url="${publicBase}/p/${tenant.slug}/login.html" dst-path=flash/flash/hotspot/login.html
} else={
  :if ([:len [/file find name="flash/hotspot"]] > 0) do={
    /tool fetch url="${publicBase}/p/${tenant.slug}/login.html" dst-path=flash/hotspot/login.html
  } else={
    /tool fetch url="${publicBase}/p/${tenant.slug}/login.html" dst-path=hotspot/login.html
  }
}
`;

  return {
    nasId,
    vpnIp,
    apiUser,
    apiPassword,
    clientPublicKey: publicKey,
    vpnAppliedOnServer,
    script,
  };
}
