import { getReadGateway } from '@/core/offline/read-gateway';

import { apiUrl } from './config';

const REQUEST_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  /** Corpo do problema (RFC 7807) quando o servidor enviou um; ex.: `current` no 409 STALE_VERSION. */
  readonly problem: Record<string, unknown> | null;

  constructor(message: string, status: number, code: string | null = null, problem: Record<string, unknown> | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.problem = problem;
  }
}

/** GET numa sessão aberta sem rede: não houve resposta do servidor, logo a sessão não foi julgada. */
export class OfflineReadError extends Error {
  constructor(readonly path: string) {
    super('Sem conexão com o servidor.');
    this.name = 'OfflineReadError';
  }
}

function isRead(method: string | undefined): boolean {
  return !method || method.toUpperCase() === 'GET';
}

export async function request<T>(
  path: string,
  { timeoutMs = REQUEST_TIMEOUT_MS, ...options }: RequestInit & { timeoutMs?: number } = {},
  accessToken?: string | null,
): Promise<T> {
  const gateway = getReadGateway();
  // Item 14: com a opção «abrir sem internet» ligada e a sessão aberta sem rede, só há leitura e
  // só da cache desta conta. Nada sai para a rede nesta sessão com token: escritas ficam na fila
  // offline e leituras vêm da cache (ou falham com OfflineReadError, que não é um 401 e por isso
  // nunca dispara renovação). Pedidos sem token (login, renovar a sessão, logout) continuam a
  // poder falar com o servidor — é por aí que a sessão volta a ser de verdade quando a rede volta.
  if (gateway?.localOnly && accessToken) {
    if (!isRead(options.method) || !gateway.has(path)) throw new OfflineReadError(path);
    return gateway.read(path) as T;
  }

  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');
  headers.set('skip_zrok_interstitial', 'true');
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const callerSignal = options.signal;
  const abortFromCaller = () => controller.abort();
  if (callerSignal?.aborted) controller.abort();
  callerSignal?.addEventListener('abort', abortFromCaller, { once: true });

  try {
    const response = await fetch(apiUrl(path), { ...options, headers, signal: controller.signal });
    if (!response.ok) {
      const detail = await response.json().catch(() => null) as { detail?: string; title?: string; code?: string } | null;
      throw new ApiError(
        detail?.detail || detail?.title || 'Não foi possível concluir a solicitação.',
        response.status,
        typeof detail?.code === 'string' ? detail.code : null,
        detail && typeof detail === 'object' && !Array.isArray(detail) ? detail as Record<string, unknown> : null,
      );
    }
    if (response.status === 204) return undefined as T;
    if (response.status === 202) {
      const body = await response.text();
      if (!body.trim()) return undefined as T;
      return JSON.parse(body) as T;
    }
    const body = await response.json() as T;
    // Item 14: só leituras autenticadas (token do utilizador) alimentam a cache de dados locais.
    if (accessToken && isRead(options.method)) getReadGateway()?.record(path, body);
    return body;
  } catch (error) {
    if (controller.signal.aborted && !callerSignal?.aborted) {
      throw new ApiError('A solicitação demorou mais que o esperado. Tente novamente.', 408);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    callerSignal?.removeEventListener('abort', abortFromCaller);
  }
}
