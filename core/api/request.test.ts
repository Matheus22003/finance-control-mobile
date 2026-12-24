import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, request } from '@/core/api/request';

type FetchArguments = [input: string, init?: RequestInit];

function respondWith(status: number, body: unknown = null): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  } as unknown as Response;
}

function stubFetch(response: Response) {
  const fetchMock = vi.fn<(...args: FetchArguments) => Promise<Response>>(async () => response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('request', () => {
  it('sends the bearer token and bypasses the tunnel interstitial when authenticated', async () => {
    const fetchMock = stubFetch(respondWith(200, { ok: true }));

    await request('/api/v1/dashboard', {}, 'access-token');

    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Headers;
    expect(url).toMatch(/^https:\/\/.+\/api\/v1\/dashboard$/);
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(headers.get('Accept')).toBe('application/json');
    expect(headers.get('skip_zrok_interstitial')).toBe('true');
  });

  it('omits the bearer token for anonymous calls', async () => {
    const fetchMock = stubFetch(respondWith(200, { ok: true }));

    await request('/api/v1/auth/login', { method: 'POST', body: '{}' });

    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Headers;
    expect(headers.get('Authorization')).toBeNull();
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('exposes the http status on failures so callers can react to 401', async () => {
    stubFetch(respondWith(401, { detail: 'The supplied email or password is invalid.' }));

    await expect(request('/api/v1/debts', {}, 'expired')).rejects.toThrowError(
      expect.objectContaining({ status: 401, message: 'The supplied email or password is invalid.' }),
    );
  });

  it('keeps the problem code so callers can explain the exact failure', async () => {
    stubFetch(respondWith(422, { detail: 'PDF relies on encryption.', code: 'PDF_PASSWORD_REQUIRED' }));

    const error = await request('/api/v1/finance/pdf-imports', {}, 'token').catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).code).toBe('PDF_PASSWORD_REQUIRED');
  });

  it('leaves the code empty when the problem has none', async () => {
    stubFetch(respondWith(409, { detail: 'This import is already confirmed.' }));

    const error = await request('/api/v1/finance/pdf-imports/1/confirm', {}, 'token').catch((failure: unknown) => failure);

    expect((error as ApiError).code).toBeNull();
  });

  it('keeps the problem body so a version conflict can carry the current server state', async () => {
    const current = { id: 'exp-1', description: 'Mercado', amount: 12.34, transactionDate: '2026-12-24', category: 'FOOD', updatedAt: '2026-12-24T12:00:00Z' };
    stubFetch(respondWith(409, {
      title: 'Stale version',
      detail: 'The expense changed since it was read. The current state is in the current property.',
      code: 'STALE_VERSION',
      current,
    }));

    const error = await request('/api/v1/finance/expenses/exp-1', { method: 'PUT', body: '{}' }, 'token').catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).code).toBe('STALE_VERSION');
    expect((error as ApiError).problem).toMatchObject({ code: 'STALE_VERSION', current });
    expect((error as ApiError).message).toBe('The expense changed since it was read. The current state is in the current property.');
  });

  it('falls back to the problem title when no detail is present', async () => {
    stubFetch(respondWith(403, { title: 'Email not confirmed' }));

    const error = await request('/api/v1/debts', {}, 'token').catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe('Email not confirmed');
    expect((error as ApiError).status).toBe(403);
  });

  it('resolves with undefined for empty 204 responses', async () => {
    stubFetch(respondWith(204));

    await expect(request('/api/v1/debts/debt-id', { method: 'DELETE' }, 'token')).resolves.toBeUndefined();
  });

  it('parses json accepted responses', async () => {
    stubFetch(respondWith(202, { email: 'new@example.com', message: 'Check your email.' }));

    await expect(request('/api/v1/auth/register', { method: 'POST', body: '{}' })).resolves.toEqual({
      email: 'new@example.com',
      message: 'Check your email.',
    });
  });

  it('resolves with undefined for empty 202 responses', async () => {
    stubFetch(respondWith(202));

    await expect(request('/api/v1/auth/resend-confirmation', { method: 'POST', body: '{}' })).resolves.toBeUndefined();
  });

  it('converts a request timeout into a retryable API error', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('Request aborted.')), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = expect(request('/api/v1/dashboard')).rejects.toMatchObject({
      message: 'A solicitação demorou mais que o esperado. Tente novamente.',
      status: 408,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
  });

  it('keeps the timeout active while reading the response body', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_: string, init?: RequestInit) => Promise.resolve({
      ok: true,
      status: 200,
      json: () => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Response body aborted.')), { once: true });
      }),
    } as unknown as Response));
    vi.stubGlobal('fetch', fetchMock);

    const result = expect(request('/api/v1/dashboard')).rejects.toMatchObject({
      message: 'A solicitação demorou mais que o esperado. Tente novamente.',
      status: 408,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
  });
});
