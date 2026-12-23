import { afterEach, describe, expect, it, vi } from 'vitest';

import { convertTransaction, createExpense, createIncome, deleteExpense, deleteIncome, updateExpense, updateIncome } from './finance-api';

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

function stubJsonResponse() {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, status: 200, json: async () => ({ id: 'x' }) } as unknown as Response));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sentHeaders(fetchMock: ReturnType<typeof stubJsonResponse>, call = 0): Headers {
  return fetchMock.mock.calls[call]![1]!.headers as Headers;
}

describe('offline write contract headers', () => {
  it('sends the Idempotency-Key on create and keeps the JSON body intact', async () => {
    const fetchMock = stubJsonResponse();
    const payload = { description: 'Mercado', amount: 10, transactionDate: '2026-12-24', category: 'FOOD' };
    await createExpense('token', payload, { idempotencyKey: '11111111-1111-4111-8111-111111111111' });

    const init = fetchMock.mock.calls[0]![1]!;
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/v1\/finance\/expenses$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(payload);
    expect(sentHeaders(fetchMock).get('Idempotency-Key')).toBe('11111111-1111-4111-8111-111111111111');
    expect(sentHeaders(fetchMock).get('X-Expected-Updated-At')).toBeNull();
    expect(sentHeaders(fetchMock).get('Authorization')).toBe('Bearer token');
  });

  it('sends the Idempotency-Key on income create too', async () => {
    const fetchMock = stubJsonResponse();
    await createIncome('token', { description: 'Freela', amount: 50, transactionDate: '2026-12-24' }, { idempotencyKey: 'key-income' });
    expect(sentHeaders(fetchMock).get('Idempotency-Key')).toBe('key-income');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({ description: 'Freela', amount: 50, transactionDate: '2026-12-24' });
  });

  it('omits the optional headers when no options are passed, keeping older servers compatible', async () => {
    const fetchMock = stubJsonResponse();
    await createExpense('token', { description: 'Mercado', amount: 10, transactionDate: '2026-12-24', category: 'FOOD' });
    await deleteIncome('token', 'income-1');
    expect(sentHeaders(fetchMock, 0).get('Idempotency-Key')).toBeNull();
    expect(sentHeaders(fetchMock, 1).get('X-Expected-Updated-At')).toBeNull();
    expect(sentHeaders(fetchMock, 1).get('Idempotency-Key')).toBeNull();
  });

  it('sends X-Expected-Updated-At on delete and on update', async () => {
    const fetchMock = stubJsonResponse();
    await deleteExpense('token', 'expense-1', { expectedUpdatedAt: '2026-12-23T10:00:00Z' });
    await deleteIncome('token', 'income-1', { expectedUpdatedAt: '2026-12-23T11:00:00Z' });
    await updateExpense('token', 'expense-1', { description: 'Mercado', amount: 12, transactionDate: '2026-12-24', category: 'FOOD' }, { expectedUpdatedAt: '2026-12-23T10:00:00Z' });
    await updateIncome('token', 'income-1', { description: 'Freela', amount: 60, transactionDate: '2026-12-24' }, { expectedUpdatedAt: '2026-12-23T11:00:00Z' });

    expect(fetchMock.mock.calls.map(call => call[1]!.method)).toEqual(['DELETE', 'DELETE', 'PUT', 'PUT']);
    expect(fetchMock.mock.calls.map((_, index) => sentHeaders(fetchMock, index).get('X-Expected-Updated-At'))).toEqual([
      '2026-12-23T10:00:00Z', '2026-12-23T11:00:00Z', '2026-12-23T10:00:00Z', '2026-12-23T11:00:00Z',
    ]);
    expect(sentHeaders(fetchMock, 0).get('Idempotency-Key')).toBeNull();
    expect(sentHeaders(fetchMock, 2).get('Idempotency-Key')).toBeNull();
  });
});
