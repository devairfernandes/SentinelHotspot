import { env } from '../config/env.js';
import { formatCpf, onlyDigits } from '../utils/cpf.js';

export interface IxcLookupResult {
  isClient: boolean;
  isBlocked?: boolean;
  clientId?: string;
  clientName?: string;
  source: 'ixc' | 'mock' | 'cache';
  reason?: string;
}

export interface IxcTenantConfig {
  tenantId?: number;
  baseUrl?: string;
  apiToken?: string;
  checkContract?: boolean;
}

interface IxcResponse<T> {
  total?: number;
  registros?: T[];
}

interface IxcClienteRow {
  id: string;
  razao: string;
  ativo: string;
  cnpj_cpf: string;
}

interface IxcContratoRow {
  id: string;
  status: string;
  status_internet?: string;
  status_velocidade?: string;
}

const ixcCache = new Map<string, { result: IxcLookupResult; expiresAt: number }>();

export function clearIxcCache(): void {
  ixcCache.clear();
}

/**
 * Consulta o ERP IXC Soft para verificar se o CPF pertence a um cliente ativo,
 * com suporte a credenciais por tenant, cache em memória e detecção de bloqueio.
 */
export async function checkClientInIxc(
  rawCpf: string,
  config?: IxcTenantConfig,
): Promise<IxcLookupResult> {
  const digits = onlyDigits(rawCpf);
  const rawBaseUrl = config?.baseUrl || env.IXC_BASE_URL;
  const apiToken = config?.apiToken || env.IXC_API_TOKEN;
  const checkContract = config?.checkContract ?? env.IXC_CHECK_CONTRACT;

  if (env.IXC_MOCK_MODE || !rawBaseUrl || !apiToken) {
    const lastDigit = Number(digits.slice(-1));
    if (lastDigit === 9) {
      return {
        isClient: false,
        isBlocked: true,
        clientId: `MOCK-BLK-${digits.slice(0, 4)}`,
        clientName: 'Cliente Bloqueado Simulado',
        source: 'mock',
        reason: 'Mock: CPF terminado em 9 = cliente bloqueado',
      };
    }

    const isClient = lastDigit % 2 === 0;
    return {
      isClient,
      isBlocked: false,
      clientId: isClient ? `MOCK-${digits.slice(0, 4)}` : undefined,
      clientName: isClient ? 'Cliente Simulado IXC' : undefined,
      source: 'mock',
      reason: isClient ? 'Mock: CPF par = cliente ativo' : 'Mock: CPF ímpar = visitante',
    };
  }

  const cacheKey = `${config?.tenantId ?? 1}:${digits}`;
  const cached = ixcCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.result, source: 'cache' };
  }

  const result = await queryIxcApi(digits, rawBaseUrl, apiToken, checkContract);

  if (env.IXC_CACHE_TTL_MINUTES > 0) {
    ixcCache.set(cacheKey, {
      result,
      expiresAt: Date.now() + env.IXC_CACHE_TTL_MINUTES * 60 * 1000,
    });
  }

  return result;
}

async function queryIxcApi(
  digits: string,
  rawBaseUrl: string,
  apiToken: string,
  checkContract: boolean,
): Promise<IxcLookupResult> {
  const baseUrl = rawBaseUrl.replace(/\/+$/, '').replace(/\/webservice\/v1$/i, '');
  const authHeader = `Basic ${Buffer.from(apiToken).toString('base64')}`;

  const candidates = [formatCpf(digits), digits];
  let foundClient: IxcClienteRow | undefined;

  for (const queryCpf of candidates) {
    const res = await fetch(`${baseUrl}/webservice/v1/cliente`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
        ixcsoft: 'listar',
      },
      body: JSON.stringify({
        qtype: 'cliente.cnpj_cpf',
        query: queryCpf,
        oper: '=',
        page: '1',
        rp: '5',
        sortname: 'cliente.id',
        sortorder: 'desc',
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      throw new Error(`IXC API HTTP ${res.status} ao consultar cliente`);
    }

    const data = (await res.json()) as IxcResponse<IxcClienteRow>;
    const active = data.registros?.find((r) => r.ativo === 'S');
    if (active) {
      foundClient = active;
      break;
    }
  }

  if (!foundClient) {
    return {
      isClient: false,
      isBlocked: false,
      source: 'ixc',
      reason: 'CPF não encontrado ou inativo no IXC',
    };
  }

  if (checkContract) {
    const contractRes = await fetch(`${baseUrl}/webservice/v1/cliente_contrato`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
        ixcsoft: 'listar',
      },
      body: JSON.stringify({
        qtype: 'cliente_contrato.id_cliente',
        query: foundClient.id,
        oper: '=',
        page: '1',
        rp: '20',
        sortname: 'cliente_contrato.id',
        sortorder: 'desc',
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!contractRes.ok) {
      throw new Error(`IXC API HTTP ${contractRes.status} ao consultar contratos`);
    }

    const contractData = (await contractRes.json()) as IxcResponse<IxcContratoRow>;
    const contracts = contractData.registros ?? [];
    const isContractBlocked = (c: IxcContratoRow) =>
      c.status === 'A' &&
      ((c.status_internet && c.status_internet !== 'A') || c.status_velocidade === 'R');

    const hasBlockedContract = contracts.some(isContractBlocked);
    const hasUnblockedContract = contracts.some(
      (c) => c.status === 'A' && c.status_internet === 'A' && c.status_velocidade !== 'R',
    );

    if (!hasUnblockedContract || hasBlockedContract) {
      return {
        isClient: false,
        isBlocked: hasBlockedContract,
        clientId: foundClient.id,
        clientName: foundClient.razao,
        source: 'ixc',
        reason: hasBlockedContract
          ? 'Cliente com contrato bloqueado ou velocidade reduzida no IXC'
          : 'Cliente encontrado, mas sem contrato ativo no IXC',
      };
    }
  }

  return {
    isClient: true,
    isBlocked: false,
    clientId: foundClient.id,
    clientName: foundClient.razao,
    source: 'ixc',
  };
}
