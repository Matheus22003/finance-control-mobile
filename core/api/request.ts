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

export async function request<T>(
  path: string,
  { timeoutMs = REQUEST_TIMEOUT_MS, ...options }: RequestInit & { timeoutMs?: number } = {},
  accessToken?: string | null,
): Promise<T> {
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
    return await response.json() as T;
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
