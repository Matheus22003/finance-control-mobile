import { afterEach, describe, expect, it, vi } from 'vitest';

import { convertTransaction } from './finance-api';

type FetchArguments = [input: string, init?: RequestInit];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('convertTransaction', () => {
  it('posts the conversion to the authenticated BFF and returns the new transaction id', async () => {
    const responseBody = {
      sourceId: 'old-transaction-id',
      sourceType: 'INCOME',
      id: 'new-transaction-id',
      type: 'EXPENSE',
      description: 'Mercado',
      amount: 48.75,
      transactionDate: '2026-12-08',
      category: 'FOOD',
      recurringTransactionId: null,
      createdAt: '2026-12-08T12:00:00Z',
      updatedAt: '2026-12-08T12:00:00Z',
    };
    const fetchMock = vi.fn<(...args: FetchArguments) => Promise<Response>>(async () => ({
      ok: true,
      status: 200,
      json: async () => responseBody,
    } as unknown as Response));
    vi.stubGlobal('fetch', fetchMock);

    const input = {
      sourceType: 'INCOME' as const,
      targetType: 'EXPENSE' as const,
      description: 'Mercado',
      amount: 48.75,
      transactionDate: '2026-12-08',
      category: 'FOOD',
    };
    const result = await convertTransaction('access-token', 'old-transaction-id', input);

    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Headers;
    expect(url).toMatch(/\/api\/v1\/finance\/transactions\/old-transaction-id\/conversion$/);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(input);
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(result.id).toBe('new-transaction-id');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
