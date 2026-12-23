import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/core/api/request';
import {
  DEFAULT_BACKOFF_MS,
  OfflineController,
  OfflineSubmitError,
  createMemoryStorage,
  type OfflineApi,
  type OfflineControllerDeps,
} from './controller';
import { parseQueue } from './queue';
import type { OfflineQueue } from './types';

type ServerCall = { method: string; path: string; key?: string; expected?: string; body?: unknown };

function makeServer() {
  const calls: ServerCall[] = [];
  const state = { nextCreate: null as null | (() => Promise<unknown>), nextDelete: null as null | (() => Promise<unknown>) };
  const api: OfflineApi = {
    createExpense: async (_token, payload, key) => {
      calls.push({ method: 'POST', path: '/finance/expenses', key, body: payload });
      return state.nextCreate ? state.nextCreate() : { id: 'srv-expense-1' };
    },
    createIncome: async (_token, payload, key) => {
      calls.push({ method: 'POST', path: '/finance/incomes', key, body: payload });
      return state.nextCreate ? state.nextCreate() : { id: 'srv-income-1' };
    },
    deleteExpense: async (_token, id, expected) => {
      calls.push({ method: 'DELETE', path: `/finance/expenses/${id}`, expected });
      return state.nextDelete ? state.nextDelete() : undefined;
    },
    deleteIncome: async (_token, id, expected) => {
      calls.push({ method: 'DELETE', path: `/finance/incomes/${id}`, expected });
      return state.nextDelete ? state.nextDelete() : undefined;
    },
  };
  return { api, calls, state };
}

type HarnessOptions = Partial<OfflineControllerDeps> & { online?: boolean };

function makeController(options: HarnessOptions = {}) {
  const server = makeServer();
  const storage = createMemoryStorage();
  const synced = vi.fn();
  const online = { value: options.online ?? true };
  let counter = 0;
  const { online: _ignored, ...deps } = options;
  const controller = new OfflineController({
    storage,
    api: server.api,
    authorizedRequest: async <T,>(operation: (token: string) => Promise<T>) => operation('token'),
    onSynced: synced,
    newId: () => `id-${++counter}`,
    ...deps,
    checkOnline: deps.checkOnline ?? (async () => online.value),
  });
  return { controller, server, storage, synced, online };
}

const payload = { description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-24', category: 'FOOD' };
const summary = { description: 'Mercado ficticio', amount: 50, transactionDate: '2026-12-01' };

async function settle(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('offline queue controller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends immediately when online and leaves the queue empty', async () => {
    const { controller, server, storage } = makeController();
    await controller.setActiveUser('user-a');
    const result = await controller.submitCreate({ resource: 'expense', payload });

    expect(result).toBe('sent');
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]).toMatchObject({ method: 'POST', path: '/finance/expenses', key: 'id-2', body: payload });
    expect(controller.items()).toEqual([]);
    expect(storage.data['user-a'].items).toEqual([]);
  });

  it('queues creates and a delete while offline and keeps them across an app restart', async () => {
    const first = makeController();
    await first.controller.setActiveUser('user-a');
    first.online.value = false;

    expect(await first.controller.submitCreate({ resource: 'expense', payload })).toBe('queued');
    expect(await first.controller.submitCreate({ resource: 'income', payload: { description: 'Entrada ficticia', amount: 100, transactionDate: '2026-12-24' } })).toBe('queued');
    expect(await first.controller.removeEntry({ resource: 'expense', serverId: 'srv-77', expectedUpdatedAt: '2026-12-01T10:00:00Z', summary })).toBe('queued');
    expect(first.server.calls).toHaveLength(0);
    expect(first.controller.items().map(item => `${item.op}:${item.status}`)).toEqual(['create:pending', 'create:pending', 'delete:pending']);

    const persisted = JSON.parse(JSON.stringify(first.storage.data)) as Record<string, OfflineQueue>;
    const restarted = makeController({ storage: createMemoryStorage(persisted) });
    await restarted.controller.setActiveUser('user-a');
    await settle();

    expect(restarted.server.calls.map(call => `${call.method} ${call.path}`)).toEqual([
      'POST /finance/expenses',
      'POST /finance/incomes',
      'DELETE /finance/expenses/srv-77',
    ]);
    expect(restarted.server.calls[2]).toMatchObject({ expected: '2026-12-01T10:00:00Z' });
    expect(restarted.server.calls[0]!.key).toBe('id-2');
    expect(restarted.controller.items()).toEqual([]);
  });

  it('treats an item left as sending by a crash as pending again after reload', () => {
    const stored: OfflineQueue = {
      version: 1,
      items: [{ op: 'create', id: 'local:1', resource: 'expense', payload, idempotencyKey: 'key-1', status: 'sending', attempts: 0, createdAt: '2026-12-24T10:00:00Z' }],
    };
    expect(parseQueue(JSON.stringify(stored)).items[0]!.status).toBe('pending');
  });

  it('drops malformed queue contents safely', () => {
    expect(parseQueue('not json').items).toEqual([]);
    expect(parseQueue('{"version":99,"items":[]}').items).toEqual([]);
    expect(parseQueue(JSON.stringify({ version: 1, items: [{ op: 'create', id: 'x' }, { op: 'unknown' }] })).items).toEqual([]);
  });

  it('retries 503/504/timeout with growing waits and the same Idempotency-Key until the server confirms', async () => {
    const { controller, server, synced } = makeController();
    await controller.setActiveUser('user-a');
    server.state.nextCreate = vi.fn()
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockRejectedValueOnce(new ApiError('gateway', 504))
      .mockRejectedValueOnce(new ApiError('demorou', 408))
      .mockResolvedValueOnce({ id: 'srv-created-once' });

    const result = await controller.submitCreate({ resource: 'expense', payload });
    expect(result).toBe('queued');
    expect(server.calls).toHaveLength(1);
    expect(controller.items()[0]!.status).toBe('pending');

    await settle(DEFAULT_BACKOFF_MS[0]!);
    expect(server.calls).toHaveLength(2);
    expect(controller.items()[0]!.status).toBe('pending');

    await settle(DEFAULT_BACKOFF_MS[1]!);
    expect(server.calls).toHaveLength(3);

    await settle(DEFAULT_BACKOFF_MS[2]!);
    expect(server.calls).toHaveLength(4);
    expect(controller.items()).toEqual([]);
    expect(new Set(server.calls.map(call => call.key))).toEqual(new Set(['id-2']));
    expect(server.calls.every(call => JSON.stringify(call.body) === JSON.stringify(payload))).toBe(true);
    expect(synced).toHaveBeenCalledOnce();
  });

  it('marks the item as not synced after the retries are exhausted and keeps the same key for Tentar de novo', async () => {
    const { controller, server } = makeController();
    await controller.setActiveUser('user-a');
    server.state.nextCreate = vi.fn()
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockResolvedValueOnce({ id: 'srv-ok' });

    await controller.submitCreate({ resource: 'expense', payload });
    await settle(DEFAULT_BACKOFF_MS[0]!);
    await settle(DEFAULT_BACKOFF_MS[1]!);
    await settle(DEFAULT_BACKOFF_MS[2]!);

    expect(server.calls).toHaveLength(4);
    const failed = controller.items()[0]!;
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('servidor');
    expect(failed.nextAttemptAt).toBeUndefined();

    await controller.retry(failed.id);
    expect(controller.items()).toEqual([]);
    expect(server.calls).toHaveLength(5);
    expect(new Set(server.calls.map(call => call.key)).size).toBe(1);
  });

  it('renews the session on 401 and replays the same item without losing it', async () => {
    let token = 'expired-token';
    const refresh = vi.fn(async () => { token = 'fresh-token'; return token; });
    const seenTokens: string[] = [];
    const server = makeServer();
    const inner = server.api;
    const api: OfflineApi = {
      ...inner,
      createExpense: async (t, p, key) => {
        seenTokens.push(t);
        if (t === 'expired-token') throw new ApiError('expirado', 401);
        return inner.createExpense(t, p, key);
      },
    };
    const controller = new OfflineController({
      storage: createMemoryStorage(),
      api,
      authorizedRequest: async <T,>(operation: (t: string) => Promise<T>) => {
        try {
          return await operation(token);
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            const next = await refresh();
            if (next) return operation(next);
          }
          throw error;
        }
      },
      checkOnline: async () => true,
      newId: (() => { let n = 0; return () => `id-${++n}`; })(),
    });
    await controller.setActiveUser('user-a');

    expect(await controller.submitCreate({ resource: 'expense', payload })).toBe('sent');
    expect(refresh).toHaveBeenCalledOnce();
    expect(seenTokens).toEqual(['expired-token', 'fresh-token']);
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.key).toBe('id-2');
    expect(controller.items()).toEqual([]);
  });

  it('keeps the item pending and stops the round when the session cannot be renewed', async () => {
    const server = makeServer();
    server.state.nextCreate = async () => { throw new ApiError('expirado', 401); };
    const controller = new OfflineController({
      storage: createMemoryStorage(),
      api: server.api,
      authorizedRequest: async <T,>(operation: (t: string) => Promise<T>) => operation('token'),
      checkOnline: async () => true,
      newId: (() => { let n = 0; return () => `id-${++n}`; })(),
    });
    await controller.setActiveUser('user-a');

    expect(await controller.submitCreate({ resource: 'expense', payload })).toBe('queued');
    const item = controller.items()[0]!;
    expect(item.status).toBe('pending');
    expect(item.error).toContain('sessão expirou');
    expect(server.calls).toHaveLength(1);

    await settle(120000);
    expect(server.calls).toHaveLength(1);
  });

  it('fails fast on a terminal 4xx without retrying and surfaces the reason on immediate submit', async () => {
    const { controller, server } = makeController();
    await controller.setActiveUser('user-a');
    server.state.nextCreate = vi.fn().mockRejectedValueOnce(new ApiError('Valor invalido', 422));

    await expect(controller.submitCreate({ resource: 'expense', payload })).rejects.toBeInstanceOf(OfflineSubmitError);
    expect(server.calls).toHaveLength(1);
    await settle(120000);
    expect(server.calls).toHaveLength(1);
    expect(controller.items()).toEqual([]);
  });

  it('fails a terminal create immediately with specific guidance for each refusal', async () => {
    const { controller, server } = makeController();
    await controller.setActiveUser('user-a');
    await settle();
    server.state.nextCreate = vi.fn().mockRejectedValueOnce(new ApiError('Valor invalido', 422));
    await expect(controller.submitCreate({ resource: 'expense', payload })).rejects.toThrow('Confira os dados e toque em Descartar');
    expect(controller.items()).toEqual([]);

    server.state.nextCreate = vi.fn().mockRejectedValueOnce(new ApiError('Conflito', 409));
    await expect(controller.submitCreate({ resource: 'expense', payload })).rejects.toThrow('O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.');
    expect(controller.items()).toEqual([]);
    await settle(120000);
    expect(server.calls).toHaveLength(2);
  });

  it('keeps the item as failed with a specific message when the server reports the key was reused', async () => {
    const storage = createMemoryStorage({
      'user-a': {
        version: 1,
        items: [{ op: 'create', id: 'local:fixed', resource: 'expense', payload, idempotencyKey: 'key-fixed', status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z' }],
      },
    });
    const server = makeServer();
    server.state.nextCreate = async () => { throw new ApiError('Key reused', 409, 'IDEMPOTENCY_KEY_REUSED'); };
    const controller = new OfflineController({
      storage,
      api: server.api,
      authorizedRequest: async <T,>(operation: (t: string) => Promise<T>) => operation('token'),
      checkOnline: async () => true,
    });
    await controller.setActiveUser('user-a');
    await settle();

    const item = controller.items()[0]!;
    expect(item.status).toBe('failed');
    expect(item.error).toContain('conflito');
    expect(server.calls).toHaveLength(1);
  });

  it('treats 404 on delete as already removed and treats 409 stale as failed with guidance', async () => {
    const { controller, server } = makeController();
    await controller.setActiveUser('user-a');
    await settle();
    server.state.nextDelete = async () => { throw new ApiError('nao encontrado', 404); };
    expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-gone', summary })).toBe('done');
    expect(controller.items()).toEqual([]);

    server.state.nextDelete = async () => { throw new ApiError('mudou', 409, 'STALE_VERSION'); };
    expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-changed', summary })).toBe('failed');
    const stale = controller.items()[0]!;
    expect(stale.error).toBe('Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.');
    expect(stale.errorKind).toBe('terminal');

    // Tentar de novo reenvia a mesma remoção; se o servidor aceitar, some.
    server.state.nextDelete = null;
    await controller.retry(stale.id);
    expect(controller.items()).toEqual([]);
    // Foram 3 DELETE no total: o 404, o 409 e o reenvio do Tentar de novo.
    expect(server.calls.filter(call => call.method === 'DELETE')).toHaveLength(3);
  });

  it('sends one DELETE when the person taps Remover twice on the same item', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { controller, server } = makeController();
    await controller.setActiveUser('user-a');
    await settle();
    server.state.nextDelete = vi.fn(async () => { await gate; return undefined; });

    const first = controller.removeEntry({ resource: 'expense', serverId: 'srv-1', summary });
    await settle();
    const second = await controller.removeEntry({ resource: 'expense', serverId: 'srv-1', summary });
    expect(second).toBe('queued');
    expect(controller.items().map(item => item.status)).toEqual(['sending']);
    release();
    expect(await first).toBe('done');

    expect(server.calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
    expect(controller.items()).toEqual([]);
  });

  it('merges create and remove of the same unsynced item into nothing sent', async () => {
    const { controller, server, online, storage } = makeController();
    await controller.setActiveUser('user-a');
    await settle();
    online.value = false;
    await controller.syncNow();

    expect(await controller.submitCreate({ resource: 'expense', payload })).toBe('queued');
    const localId = controller.items()[0]!.id;
    expect(localId.startsWith('local:')).toBe(true);

    expect(await controller.removeEntry({ resource: 'expense', serverId: localId, summary: { description: payload.description, amount: payload.amount, transactionDate: payload.transactionDate } })).toBe('cancelled');
    expect(controller.items()).toEqual([]);
    expect(storage.data['user-a'].items).toEqual([]);

    online.value = true;
    await controller.syncNow();
    expect(server.calls).toHaveLength(0);
  });

  it('keeps queues apart when the account changes and never sends one account queue with another token', async () => {
    const server = makeServer();
    const storage = createMemoryStorage();
    const tokens: string[] = [];
    let counter = 0;
    const online = { value: false };
    let activeToken = 'token-a';
    const controller = new OfflineController({
      storage,
      api: {
        ...server.api,
        createExpense: async (token, p, key) => { tokens.push(token); return server.api.createExpense(token, p, key); },
      },
      authorizedRequest: async <T,>(operation: (t: string) => Promise<T>) => operation(activeToken),
      checkOnline: async () => online.value,
      newId: () => `id-${++counter}`,
    });

    await controller.setActiveUser('user-a');
    expect(await controller.submitCreate({ resource: 'expense', payload })).toBe('queued');

    await controller.setActiveUser('user-b');
    await settle();
    expect(controller.items()).toEqual([]);
    online.value = true;
    await controller.syncNow();
    expect(server.calls).toHaveLength(0);

    expect(await controller.submitCreate({ resource: 'expense', payload: { ...payload, description: 'Conta B' } })).toBe('sent');
    expect(tokens).toEqual(['token-a']);
    expect(server.calls[0]!.body).toMatchObject({ description: 'Conta B' });

    await controller.setActiveUser('user-a');
    await settle();
    expect(tokens).toEqual(['token-a', 'token-a']);
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1]!.body).toMatchObject({ description: payload.description });
    expect(controller.itemsFor('user-a')).toEqual([]);
    expect(controller.itemsFor('user-b')).toEqual([]);
  });

  it('does not call the server while offline and syncs as soon as the network returns', async () => {
    const { controller, server, online } = makeController();
    await controller.setActiveUser('user-a');
    await settle();
    online.value = false;
    await controller.syncNow();
    expect(controller.isOnline).toBe(false);

    await controller.submitCreate({ resource: 'income', payload: { description: 'Entrada', amount: 10, transactionDate: '2026-12-24' } });
    expect(server.calls).toHaveLength(0);
    expect(controller.items()[0]!.status).toBe('pending');

    online.value = true;
    await controller.syncNow();
    expect(controller.isOnline).toBe(true);
    expect(server.calls).toHaveLength(1);
    expect(controller.items()).toEqual([]);
  });

  it('discards a failed item locally without sending anything else', async () => {
    const { controller, server } = makeController();
    await controller.setActiveUser('user-a');
    await settle();
    server.state.nextCreate = vi.fn()
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockRejectedValueOnce(new ApiError('indisponivel', 503));

    await controller.submitCreate({ resource: 'expense', payload });
    await settle(DEFAULT_BACKOFF_MS[0]!);
    await settle(DEFAULT_BACKOFF_MS[1]!);
    await settle(DEFAULT_BACKOFF_MS[2]!);
    const item = controller.items()[0]!;
    expect(item.status).toBe('failed');
    expect(server.calls.filter(call => call.method === 'POST')).toHaveLength(4);

    await controller.discard(item.id);
    expect(controller.items()).toEqual([]);
    await settle(120000);
    expect(server.calls.filter(call => call.method === 'POST')).toHaveLength(4);
  });

  it('never replays the previous account item with the new account token after an account switch', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const server = makeServer();
    const storage = createMemoryStorage();
    const tokensUsed: string[] = [];
    let counter = 0;
    const api: OfflineApi = {
      ...server.api,
      createExpense: async (token, p, key) => {
        tokensUsed.push(token);
        if (token === 'token-a-expirado') throw new ApiError('expirado', 401);
        return server.api.createExpense(token, p, key);
      },
    };
    // A primeira tentativa da conta A recebe 401; a renovação só termina depois da troca de conta.
    const authorizedRequest = async <T,>(operation: (t: string) => Promise<T>): Promise<T> => {
      try {
        return await operation('token-a-expirado');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          await gate;
          return operation('token-renovado');
        }
        throw error;
      }
    };
    const controller = new OfflineController({
      storage,
      api,
      authorizedRequest,
      checkOnline: async () => true,
      newId: () => `id-${++counter}`,
    });
    await controller.setActiveUser('user-a');
    await settle();
    const pending = controller.submitCreate({ resource: 'expense', payload });
    await settle();
    await settle();

    await controller.setActiveUser('user-b');
    release();
    expect(await pending).toBe('queued');

    expect(tokensUsed).toEqual(['token-a-expirado']);
    expect(server.calls).toHaveLength(0);
    expect(controller.itemsFor('user-b')).toEqual([]);
    const left = controller.itemsFor('user-a')[0]!;
    expect(left.status).toBe('pending');
    expect(left.error).toBeUndefined();
    expect(storage.data['user-a']!.items).toHaveLength(1);
    expect(storage.data['user-a']!.items[0]!.status).toBe('pending');
  });

  it('keeps the completed send for the original account when the account changes after the request started', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const server = makeServer();
    const storage = createMemoryStorage();
    let counter = 0;
    const controller = new OfflineController({
      storage,
      api: {
        ...server.api,
        createExpense: async (token, p, key) => { await gate; return server.api.createExpense(token, p, key); },
      },
      authorizedRequest: async <T,>(operation: (t: string) => Promise<T>) => operation('token-a'),
      checkOnline: async () => true,
      newId: () => `id-${++counter}`,
    });
    await controller.setActiveUser('user-a');
    await settle();
    const pending = controller.submitCreate({ resource: 'expense', payload });
    await settle();
    expect(controller.items()[0]!.status).toBe('sending');
    expect(storage.data['user-a']!.items[0]!.status).toBe('sending');

    await controller.setActiveUser('user-b');
    release();
    expect(await pending).toBe('sent');

    expect(server.calls).toHaveLength(1);
    expect(controller.itemsFor('user-b')).toEqual([]);
    expect(storage.data['user-a']!.items).toEqual([]);
  });

  it('keeps working in memory when the storage throws on save', async () => {
    const server = makeServer();
    const failingStorage = {
      load: async () => ({ version: 1 as const, items: [] }),
      save: async () => { throw new Error('disco cheio'); },
    };
    const controller = new OfflineController({
      storage: failingStorage,
      api: server.api,
      authorizedRequest: async <T,>(operation: (t: string) => Promise<T>) => operation('token'),
      checkOnline: async () => true,
      newId: (() => { let n = 0; return () => `id-${++n}`; })(),
    });
    await controller.setActiveUser('user-a');
    expect(await controller.submitCreate({ resource: 'expense', payload })).toBe('sent');
    expect(controller.items()).toEqual([]);
    expect(server.calls).toHaveLength(1);
  });

  it('retries quickly when the network comes back after a temporary failure', async () => {
    const { controller, server, online } = makeController();
    await controller.setActiveUser('user-a');
    await settle();
    server.state.nextCreate = vi.fn()
      .mockRejectedValueOnce(new ApiError('indisponivel', 503))
      .mockResolvedValueOnce({ id: 'srv-ok' });

    await controller.submitCreate({ resource: 'expense', payload });
    expect(controller.items()[0]!.status).toBe('pending');
    expect(controller.items()[0]!.nextAttemptAt).toBeDefined();

    online.value = false;
    await controller.syncNow();
    expect(controller.isOnline).toBe(false);
    online.value = true;
    await controller.syncNow();
    expect(server.calls).toHaveLength(2);
    expect(controller.items()).toEqual([]);
  });
});
