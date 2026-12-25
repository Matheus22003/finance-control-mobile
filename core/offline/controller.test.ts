import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/core/api/request';
import {
  DEFAULT_BACKOFF_MS,
  OfflineController,
  OfflineSubmitError,
  UNCONFIRMED_DELETE_MESSAGE,
  createMemoryStorage,
  type OfflineApi,
  type OfflineControllerDeps,
} from './controller';
import { parseQueue } from './queue';

/** Formato do Idempotency-Key que o finance-service declara (UUID, versão 4). */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

import type { OfflineQueue } from './types';

type ServerCall = { method: string; path: string; key?: string; expected?: string; body?: unknown };

function makeServer() {
  const calls: ServerCall[] = [];
  const probes: Array<{ resource: string; id: string }> = [];
  const state = {
    nextCreate: null as null | (() => Promise<unknown>),
    nextDelete: null as null | (() => Promise<unknown>),
    nextUpdate: null as null | (() => Promise<unknown>),
    /** Resposta da reconsulta por id depois de DELETE sem resposta: true = já não existe (404). */
    deleteGone: null as null | (() => Promise<boolean>),
  };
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
    updateExpense: async (_token, id, payload, expected) => {
      calls.push({ method: 'PUT', path: `/finance/expenses/${id}`, expected, body: payload });
      return state.nextUpdate ? state.nextUpdate() : { id };
    },
    updateIncome: async (_token, id, payload, expected) => {
      calls.push({ method: 'PUT', path: `/finance/incomes/${id}`, expected, body: payload });
      return state.nextUpdate ? state.nextUpdate() : { id };
    },
    confirmDeleteGone: async (_token, resource, serverId) => {
      probes.push({ resource, id: serverId });
      return state.deleteGone ? state.deleteGone() : false;
    },
  };
  return { api, calls, state, probes };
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
    expect(server.calls[0]).toMatchObject({ method: 'POST', path: '/finance/expenses', body: payload });
    expect(server.calls[0]!.key).toMatch(UUID_V4);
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
    expect(restarted.server.calls[0]!.key).toMatch(UUID_V4);
    expect(restarted.controller.items()).toEqual([]);
  });

  it('treats an item left as sending by a crash as pending again after reload', () => {
    const stored: OfflineQueue = {
      version: 1,
      items: [{ op: 'create', id: 'local:1', resource: 'expense', payload, idempotencyKey: 'key-1', status: 'sending', attempts: 0, createdAt: '2026-12-24T10:00:00Z' }],
    };
    expect(parseQueue(JSON.stringify(stored)).items[0]!.status).toBe('pending');
  });

  // Achado 1 do b21: o cartão de Pendências já mostrou a MESMA remoção duas vezes, com o
  // contador somando as duas. A lista do mês deduplica por serverId; o cartão desenha a fila
  // como ela está. Um arquivo com duas remoções do mesmo lançamento é herdado de versão anterior:
  // ao ler, a fila consolida uma entrada por (op, serverId).
  describe('a queue loaded from disk never keeps two operations of the same kind for one entry', () => {
    const deleteItem = (id: string, serverId: string, extra: Record<string, unknown> = {}) => ({
      op: 'delete' as const, id, resource: 'expense' as const, serverId,
      summary: { description: 'QA21 um', amount: 11.11, transactionDate: '2026-12-20' },
      status: 'failed' as const, attempts: 1, createdAt: '2026-12-25T13:16:32Z', ...extra,
    });
    const conflict = {
      itemId: 'delete:b',
      local: { description: 'QA21 um', amount: 11.11, transactionDate: '2026-12-20', category: 'FOOD' },
      server: { description: 'QA21 um', amount: 11.99, transactionDate: '2026-12-25', category: 'FOOD' },
      serverUpdatedAt: '2026-12-25T13:31:47Z',
    };

    it('keeps one delete per entry and prefers the one carrying the conflict', () => {
      const parsed = parseQueue(JSON.stringify({ version: 1, items: [
        deleteItem('delete:a', 'srv-1'),
        deleteItem('delete:b', 'srv-1', { errorKind: 'conflict', conflict }),
        deleteItem('delete:c', 'srv-2'),
      ] }));
      // Duas linhas no cartão para dois lançamentos reais, e o contador bate com as linhas.
      expect(parsed.items).toHaveLength(2);
      expect(parsed.items.map(item => item.op === 'delete' ? item.serverId : '')).toEqual(['srv-1', 'srv-2']);
      const kept = parsed.items[0]!;
      expect(kept).toMatchObject({ op: 'delete', serverId: 'srv-1', errorKind: 'conflict' });
      expect(kept.op === 'delete' ? kept.conflict?.serverUpdatedAt : null).toBe('2026-12-25T13:31:47Z');
    });

    it('keeps the more advanced state when both duplicates are alive', () => {
      // O "enviando" é rebaixado a pendente ao carregar, então o rank que decide aqui é
      // pendente > falha: a duplicata que ainda vai ser enviada sobrevive à que já falhou.
      // As datas são invertidas de propósito (a falha é a MAIS NOVA) para que só o rank decida.
      const parsed = parseQueue(JSON.stringify({ version: 1, items: [
        deleteItem('delete:a', 'srv-1', { status: 'failed', errorKind: 'retryable', createdAt: '2026-12-25T12:00:00Z' }),
        deleteItem('delete:b', 'srv-1', { status: 'pending', errorKind: undefined, createdAt: '2026-12-25T10:00:00Z' }),
      ] }));
      expect(parsed.items).toHaveLength(1);
      expect(parsed.items[0]).toMatchObject({ op: 'delete', id: 'delete:b', status: 'pending' });

      // E o "enviando" de um reinício vira pendente mantendo-se o sobrevivente.
      const sending = parseQueue(JSON.stringify({ version: 1, items: [
        deleteItem('delete:c', 'srv-2', { status: 'failed', errorKind: 'retryable', createdAt: '2026-12-25T12:00:00Z' }),
        deleteItem('delete:d', 'srv-2', { status: 'sending', errorKind: undefined, createdAt: '2026-12-25T10:00:00Z' }),
      ] }));
      expect(sending.items).toHaveLength(1);
      expect(sending.items[0]).toMatchObject({ op: 'delete', id: 'delete:d', status: 'pending' });
    });

    it('the surviving duplicate never loses the optimistic guard (expectedUpdatedAt)', () => {
      // Só o descartado trazia a versão de referência: sem preservá-la, o próximo DELETE sairia
      // incondicional e poderia apagar algo que mudou em outro aparelho.
      const parsed = parseQueue(JSON.stringify({ version: 1, items: [
        deleteItem('delete:a', 'srv-1', { status: 'failed', errorKind: 'retryable', expectedUpdatedAt: '2026-12-01T10:00:00Z', createdAt: '2026-12-25T10:00:00Z' }),
        deleteItem('delete:b', 'srv-1', { status: 'failed', errorKind: 'retryable', createdAt: '2026-12-25T11:00:00Z' }),
      ] }));
      expect(parsed.items).toHaveLength(1);
      const kept = parsed.items[0]!;
      expect(kept.id).toBe('delete:b');
      expect(kept.op === 'delete' ? kept.expectedUpdatedAt : null).toBe('2026-12-01T10:00:00Z');
    });

    it('collapses duplicated edits too, and leaves different entries alone', () => {
      const edit = (id: string, serverId: string) => ({
        op: 'update' as const, id, resource: 'expense' as const, serverId,
        expectedUpdatedAt: '2026-12-20T10:00:00Z',
        payload: { description: 'Cafe', amount: 15, transactionDate: '2026-12-24', category: 'FOOD' },
        status: 'failed' as const, attempts: 1, createdAt: '2026-12-25T13:16:32Z',
      });
      const parsed = parseQueue(JSON.stringify({ version: 1, items: [
        edit('update:a', 'srv-1'), edit('update:b', 'srv-1'),
        deleteItem('delete:c', 'srv-2'), edit('update:d', 'srv-3'),
      ] }));
      expect(parsed.items).toHaveLength(3);
      expect(parsed.items.map(item => item.op)).toEqual(['update', 'delete', 'update']);
    });

    it('a second Remover on the same entry never adds another operation, even in conflict', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      server.state.nextDelete = vi.fn().mockRejectedValue(new ApiError('Stale version', 409, 'STALE_VERSION', {
        code: 'STALE_VERSION',
        current: { id: 'srv-exp', description: 'QA21 um', amount: 11.99, transactionDate: '2026-12-25', category: 'FOOD', updatedAt: '2026-12-25T13:31:47Z' },
      }));
      const removeSummary = { description: 'QA21 um', amount: 11.11, transactionDate: '2026-12-20' };

      expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', summary: removeSummary })).toBe('failed');
      const firstId = controller.items()[0]!.id;
      // Toques repetidos no mesmo Remover, com a remoção em conflito: nenhum id novo, nenhum DELETE.
      expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-exp', summary: removeSummary })).toBe('failed');
      expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-exp', summary: removeSummary })).toBe('failed');
      expect(controller.items()).toHaveLength(1);
      expect(controller.items()[0]!.id).toBe(firstId);
      expect(server.calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
    });
  });

  it('drops malformed queue contents safely', () => {
    expect(parseQueue('not json').items).toEqual([]);
    expect(parseQueue('{"version":99,"items":[]}').items).toEqual([]);
    expect(parseQueue(JSON.stringify({ version: 1, items: [{ op: 'create', id: 'x' }, { op: 'unknown' }] })).items).toEqual([]);
  });

  it('validates update items and conflict state from disk', () => {
    const valid = {
      op: 'update', id: 'update:1', resource: 'expense', serverId: 'srv-1', expectedUpdatedAt: '2026-12-20T10:00:00Z',
      payload: { description: 'Cafe editado', amount: 15, transactionDate: '2026-12-24', category: 'FOOD' },
      status: 'failed', attempts: 1, errorKind: 'conflict',
      conflict: { itemId: 'update:1', local: { description: 'Cafe editado', amount: 15, transactionDate: '2026-12-24', category: 'FOOD' }, server: { description: 'Cafe servidor', amount: 20, transactionDate: '2026-12-21', category: 'FOOD' }, serverUpdatedAt: '2026-12-24T12:00:00Z' },
      createdAt: '2026-12-24T10:00:00Z',
    };
    const parsed = parseQueue(JSON.stringify({ version: 1, items: [valid] }));
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({ op: 'update', errorKind: 'conflict', conflict: { serverUpdatedAt: '2026-12-24T12:00:00Z' } });
    const { expectedUpdatedAt: _omit, ...withoutVersion } = valid;
    expect(parseQueue(JSON.stringify({ version: 1, items: [withoutVersion] })).items).toEqual([]);
    expect(parseQueue(JSON.stringify({ version: 1, items: [{ ...valid, payload: { description: 'x', amount: -1, transactionDate: '2026-12-24' } }] })).items).toEqual([]);
    expect(parseQueue(JSON.stringify({ version: 1, items: [{ ...valid, conflict: { itemId: 'update:1' } }] })).items).toEqual([]);
    expect(parseQueue(JSON.stringify({ version: 1, items: [{ ...valid, errorKind: 'bogus' }] })).items).toEqual([]);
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
    expect(server.calls.every(call => call.key === server.calls[0]!.key)).toBe(true);
    expect(server.calls[0]!.key).toMatch(UUID_V4);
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
    expect(server.calls[0]!.key).toMatch(UUID_V4);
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

  it('keeps the item as failed with a specific message when the server reports the key was reused', async () => {    const storage = createMemoryStorage({
      'user-a': {
        version: 1,
        items: [{ op: 'create', id: 'local:fixed', resource: 'expense', payload, idempotencyKey: '33333333-3333-4333-8333-333333333333', status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z' }],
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

  describe('delete without a confirmed response (response lost after the server deleted)', () => {
    it('confirms the removal by rechecking the server instead of reporting that the item is still there', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      // O servidor apaga (204) e a resposta se perde no caminho: o fetch rejeita sem status.
      server.state.nextDelete = vi.fn().mockRejectedValueOnce(new TypeError('Network request failed'));
      server.state.deleteGone = async () => true;

      expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-gone', summary })).toBe('done');
      // Um único DELETE (sem repetir a remoção) e uma reconsulta por id; a fila fica vazia.
      expect(server.calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
      expect(server.probes).toEqual([{ resource: 'expense', id: 'srv-gone' }]);
      expect(controller.items()).toEqual([]);
    });

    it('treats a timed-out or 5xx delete the same way: probe first, then confirm without resending', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      server.state.nextDelete = vi.fn().mockRejectedValueOnce(new ApiError('A solicitação demorou mais que o esperado.', 408));
      server.state.deleteGone = async () => true;
      expect(await controller.removeEntry({ resource: 'income', serverId: 'srv-inc', summary })).toBe('done');
      expect(server.probes).toEqual([{ resource: 'income', id: 'srv-inc' }]);
      expect(server.calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
      expect(controller.items()).toEqual([]);
    });

    it('keeps the honest unconfirmed message when the server still has the item and re-probes when the network is back', async () => {
      const { controller, server, online, storage } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      // Resposta perdida em todas as tentativas, e o servidor NÃO apagou: a reconsulta acha o lançamento.
      server.state.nextDelete = vi.fn().mockRejectedValue(new TypeError('Network request failed'));
      server.state.deleteGone = async () => false;

      expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-kept', summary })).toBe('queued');
      await settle(DEFAULT_BACKOFF_MS[0]!);
      await settle(DEFAULT_BACKOFF_MS[1]!);
      await settle(DEFAULT_BACKOFF_MS[2]!);
      const failed = controller.items()[0]!;
      expect(failed.status).toBe('failed');
      expect(failed.errorKind).toBe('retryable');
      // A mensagem não afirma que o lançamento continua na lista.
      expect(failed.error).toBe(UNCONFIRMED_DELETE_MESSAGE);
      expect(failed.error).not.toContain('continua na sua lista');
      // Cada tentativa sem resposta foi reconsultada; a que achou o item seguiu para nova tentativa.
      expect(server.probes.length).toBeGreaterThanOrEqual(1);
      const deletesAfterFailure = server.calls.filter(call => call.method === 'DELETE').length;

      // A rede cai e volta; agora o servidor já não tem o item (apagado por outra via): a reconsulta
      // confirma e o item some da fila sem nenhum DELETE novo nem "Tentar de novo".
      online.value = false;
      await controller.syncNow();
      server.state.deleteGone = async () => true;
      online.value = true;
      await controller.syncNow();
      await settle();
      expect(controller.items()).toEqual([]);
      expect(server.calls.filter(call => call.method === 'DELETE')).toHaveLength(deletesAfterFailure);
      expect(storage.data['user-a']!.items).toEqual([]);
    });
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

  describe('editing offline', () => {
    const updatePayload = { description: 'Cafe editado', amount: 15, transactionDate: '2026-12-24', category: 'FOOD' };

    it('sends an edit immediately with the known updatedAt when online', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();

      const result = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });

      expect(result).toEqual({ status: 'sent' });
      expect(server.calls).toHaveLength(1);
      expect(server.calls[0]).toMatchObject({ method: 'PUT', path: '/finance/expenses/srv-exp', expected: '2026-12-24T10:00:00Z', body: updatePayload });
      expect(controller.items()).toEqual([]);
    });

    it('queues the edit offline, keeps it across restart and sends it with X-Expected-Updated-At later', async () => {
      const first = makeController();
      await first.controller.setActiveUser('user-a');
      await settle();
      first.online.value = false;
      await first.controller.syncNow();

      const result = await first.controller.submitUpdate({ resource: 'income', serverId: 'srv-inc', expectedUpdatedAt: '2026-12-24T11:00:00Z', payload: { description: 'Freela editado', amount: 60, transactionDate: '2026-12-24' } });
      expect(result).toEqual({ status: 'queued' });
      expect(first.server.calls).toHaveLength(0);
      expect(first.controller.items()[0]).toMatchObject({ op: 'update', status: 'pending', serverId: 'srv-inc', expectedUpdatedAt: '2026-12-24T11:00:00Z' });

      const persisted = JSON.parse(JSON.stringify(first.storage.data)) as Record<string, OfflineQueue>;
      const restarted = makeController({ storage: createMemoryStorage(persisted) });
      await restarted.controller.setActiveUser('user-a');
      await settle();

      expect(restarted.server.calls).toHaveLength(1);
      expect(restarted.server.calls[0]).toMatchObject({ method: 'PUT', path: '/finance/incomes/srv-inc', expected: '2026-12-24T11:00:00Z' });
      expect(restarted.controller.items()).toEqual([]);
    });

    it('retries the edit with the same expected version on 503 and keeps the newer content when edited twice offline', async () => {
      const { controller, server, online } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      online.value = false;
      await controller.syncNow();

      await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });
      await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: { ...updatePayload, amount: 20 } });
      expect(controller.items()).toHaveLength(1);
      expect(controller.items()[0]).toMatchObject({ op: 'update', payload: { amount: 20 }, expectedUpdatedAt: '2026-12-24T10:00:00Z' });

      server.state.nextUpdate = vi.fn()
        .mockRejectedValueOnce(new ApiError('indisponivel', 503))
        .mockResolvedValueOnce({ id: 'srv-exp' });
      online.value = true;
      await controller.syncNow();
      expect(controller.items()[0]).toMatchObject({ status: 'pending', attempts: 1, nextAttemptAt: expect.any(String) });

      await settle(DEFAULT_BACKOFF_MS[0]!);
      expect(server.calls.filter(call => call.method === 'PUT')).toHaveLength(2);
      expect(server.calls[0]).toMatchObject({ expected: '2026-12-24T10:00:00Z', body: { amount: 20 } });
      expect(server.calls[1]).toMatchObject({ expected: '2026-12-24T10:00:00Z', body: { amount: 20 } });
      expect(controller.items()).toEqual([]);
    });

    it('enqueues a conflict with the server current state on 409 STALE_VERSION and does not retry it automatically', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      const current = { id: 'srv-exp', description: 'Mercado do servidor', amount: 99.9, transactionDate: '2026-12-20', category: 'FOOD', updatedAt: '2026-12-24T12:30:00.123456Z' };
      server.state.nextUpdate = vi.fn().mockRejectedValue(new ApiError('Stale version', 409, 'STALE_VERSION', { code: 'STALE_VERSION', current }));

      const result = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });

      expect(result.status).toBe('conflict');
      if (result.status !== 'conflict') throw new Error('expected conflict');
      expect(result.conflict).toEqual({
        itemId: result.itemId,
        local: { description: 'Cafe editado', amount: 15, transactionDate: '2026-12-24', category: 'FOOD' },
        server: { description: 'Mercado do servidor', amount: 99.9, transactionDate: '2026-12-20', category: 'FOOD' },
        serverUpdatedAt: '2026-12-24T12:30:00.123456Z',
      });
      const item = controller.items()[0]!;
      expect(item).toMatchObject({ op: 'update', status: 'failed', errorKind: 'conflict' });
      expect(server.calls).toHaveLength(1);

      // Tentar de novo sozinho não resolve conflito e não gera novo PUT.
      await controller.retry(item.id);
      await settle(120000);
      expect(server.calls).toHaveLength(1);
      expect(controller.items()[0]!.errorKind).toBe('conflict');

      // Reinício preserva o conflito para a tela poder resolvê-lo depois.
      const restarted = parseQueue(JSON.stringify(controller.items().length ? { version: 1, items: controller.items() } : null));
      expect(restarted.items[0]).toMatchObject({ errorKind: 'conflict', conflict: { serverUpdatedAt: '2026-12-24T12:30:00.123456Z' } });
    });

    it('resolves a conflict by keeping the phone version: replays with the server version as expected and succeeds', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      const current = { id: 'srv-exp', description: 'Mercado do servidor', amount: 99.9, transactionDate: '2026-12-20', category: 'FOOD', updatedAt: '2026-12-24T12:30:00Z' };
      server.state.nextUpdate = vi.fn().mockRejectedValueOnce(new ApiError('Stale version', 409, 'STALE_VERSION', { code: 'STALE_VERSION', current }));
      const result = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });
      if (result.status !== 'conflict') throw new Error('expected conflict');

      server.state.nextUpdate = null;
      expect(await controller.resolveConflict(result.itemId, { type: 'use-local' })).toBe('sent');

      const puts = server.calls.filter(call => call.method === 'PUT');
      expect(puts).toHaveLength(2);
      expect(puts[1]).toMatchObject({ path: '/finance/expenses/srv-exp', expected: '2026-12-24T12:30:00Z', body: updatePayload });
      expect(controller.items()).toEqual([]);
    });

    it('resolves a conflict by keeping the server version: drops the edit without another request', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      server.state.nextUpdate = vi.fn().mockRejectedValueOnce(new ApiError('Stale version', 409, 'STALE_VERSION', { code: 'STALE_VERSION', current: { description: 'Servidor', amount: 5, transactionDate: '2026-12-20', category: 'FOOD', updatedAt: '2026-12-24T12:30:00Z' } }));
      const result = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });
      if (result.status !== 'conflict') throw new Error('expected conflict');

      expect(await controller.resolveConflict(result.itemId, { type: 'use-server' })).toBe('discarded');
      expect(controller.items()).toEqual([]);
      expect(server.calls).toHaveLength(1);
    });

    it('resolves a conflict by keeping both: the phone version becomes a new entry with the same fields', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      server.state.nextUpdate = vi.fn().mockRejectedValueOnce(new ApiError('Stale version', 409, 'STALE_VERSION', { code: 'STALE_VERSION', current: { description: 'Servidor', amount: 5, transactionDate: '2026-12-20', category: 'FOOD', updatedAt: '2026-12-24T12:30:00Z' } }));
      const result = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });
      if (result.status !== 'conflict') throw new Error('expected conflict');

      expect(await controller.resolveConflict(result.itemId, { type: 'keep-both', description: 'Cafe editado (copia do celular)' })).toBe('sent');
      expect(controller.items()).toEqual([]);
      const posts = server.calls.filter(call => call.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ path: '/finance/expenses', body: { description: 'Cafe editado (copia do celular)', amount: 15, transactionDate: '2026-12-24', category: 'FOOD' }, key: expect.any(String) });
    });

    it('keeps both offline when the new entry cannot be sent yet', async () => {
      const { controller, server, online } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      server.state.nextUpdate = vi.fn().mockRejectedValueOnce(new ApiError('Stale version', 409, 'STALE_VERSION', { code: 'STALE_VERSION', current: { description: 'Servidor', amount: 5, transactionDate: '2026-12-20', category: 'FOOD', updatedAt: '2026-12-24T12:30:00Z' } }));
      const result = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });
      if (result.status !== 'conflict') throw new Error('expected conflict');

      online.value = false;
      await controller.syncNow();
      expect(await controller.resolveConflict(result.itemId, { type: 'keep-both' })).toBe('queued');
      expect(controller.items()).toHaveLength(1);
      expect(controller.items()[0]).toMatchObject({ op: 'create', status: 'pending', resource: 'expense', payload: { description: 'Cafe editado', amount: 15 } });

      online.value = true;
      await controller.syncNow();
      expect(controller.items()).toEqual([]);
      expect(server.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    });

    it('treats 404 on edit as terminal with guidance and does not keep retrying', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      server.state.nextUpdate = vi.fn().mockRejectedValueOnce(new ApiError('nao encontrado', 404));

      await expect(controller.submitUpdate({ resource: 'income', serverId: 'srv-gone', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: { description: 'X', amount: 1, transactionDate: '2026-12-24' } })).rejects.toThrow('não existe mais no servidor');
      expect(controller.items()).toEqual([]);
      await settle(120000);
      expect(server.calls).toHaveLength(1);
    });

    it('edits a local-only entry in place without calling the server; the send uses the new content', async () => {
      const { controller, server, online } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      online.value = false;
      await controller.syncNow();
      await controller.submitCreate({ resource: 'expense', payload: { description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-24', category: 'FOOD' } });
      const localId = controller.items()[0]!.id;
      expect(localId.startsWith('local:')).toBe(true);

      const result = await controller.submitUpdate({ resource: 'expense', serverId: localId, payload: { description: 'Cafe maior', amount: 18, transactionDate: '2026-12-24', category: 'FOOD' } });
      expect(result).toEqual({ status: 'queued' });
      expect(controller.items()).toHaveLength(1);
      expect(controller.items()[0]).toMatchObject({ op: 'create', id: localId, payload: { description: 'Cafe maior', amount: 18 } });
      const localItem = controller.items()[0]!;
      expect(localItem.op === 'create' ? localItem.idempotencyKey : null).toMatch(UUID_V4);
      expect(server.calls).toHaveLength(0);

      online.value = true;
      await controller.syncNow();
      expect(server.calls).toHaveLength(1);
      expect(server.calls[0]).toMatchObject({ method: 'POST', body: { description: 'Cafe maior', amount: 18 } });
      expect(server.calls[0]!.key).toMatch(UUID_V4);
      expect(controller.items()).toEqual([]);
    });

    it('replaces a pending delete of the same entry, and removes a pending edit when the entry is deleted', async () => {
      const { controller, server, online } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      online.value = false;
      await controller.syncNow();
      await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });
      expect(controller.items()[0]!.op).toBe('update');

      // Remover offline depois de editar: parte da versão do servidor e dispensa a edição pendente.
      expect(await controller.removeEntry({ resource: 'expense', serverId: 'srv-exp', summary: { description: 'Cafe', amount: 15, transactionDate: '2026-12-24' } })).toBe('queued');
      expect(controller.items()).toHaveLength(1);
      expect(controller.items()[0]).toMatchObject({ op: 'delete', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z' });

      online.value = true;
      await controller.syncNow();
      expect(server.calls).toHaveLength(1);
      expect(server.calls[0]).toMatchObject({ method: 'DELETE', path: '/finance/expenses/srv-exp', expected: '2026-12-24T10:00:00Z' });
    });

    it('turning a delete into an edit conflict keeps the removal at conflict state with the server snapshot', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      const current = { id: 'srv-exp', description: 'Servidor mudou', amount: 77, transactionDate: '2026-12-21', category: 'OTHER', updatedAt: '2026-12-24T13:00:00Z' };
      server.state.nextDelete = vi.fn().mockRejectedValue(new ApiError('Stale version', 409, 'STALE_VERSION', { code: 'STALE_VERSION', current }));
      const summary = { description: 'Cafe', amount: 15, transactionDate: '2026-12-24' };

      const result = await controller.removeEntry({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', summary });
      expect(result).toBe('failed');
      const item = controller.items()[0]!;
      expect(item).toMatchObject({ op: 'delete', errorKind: 'conflict', conflict: { local: summary, server: { description: 'Servidor mudou', amount: 77, transactionDate: '2026-12-21', category: 'OTHER' }, serverUpdatedAt: '2026-12-24T13:00:00Z' } });

      // "Remover mesmo assim": repete a remoção usando a versão atual do servidor.
      const itemId = item.id;
      server.state.nextDelete = null;
      expect(await controller.resolveConflict(itemId, { type: 'use-local' })).toBe('sent');
      expect(server.calls.filter(call => call.method === 'DELETE')).toHaveLength(2);
      expect(server.calls[1]).toMatchObject({ expected: '2026-12-24T13:00:00Z' });
      expect(controller.items()).toEqual([]);
    });

    it('an edit conflict left on disk blocks a new edit of the same entry and returns the conflict again', async () => {
      const { controller, server } = makeController();
      await controller.setActiveUser('user-a');
      await settle();
      server.state.nextUpdate = vi.fn().mockRejectedValueOnce(new ApiError('Stale version', 409, 'STALE_VERSION', { code: 'STALE_VERSION', current: { description: 'Servidor', amount: 5, transactionDate: '2026-12-20', category: 'FOOD', updatedAt: '2026-12-24T12:30:00Z' } }));
      const first = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: updatePayload });
      if (first.status !== 'conflict') throw new Error('expected conflict');

      const second = await controller.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload: { ...updatePayload, amount: 50 } });
      expect(second).toEqual(first);
      expect(server.calls).toHaveLength(1);
    });
  });
  it('keeps the Idempotency-Key UUID v4 even when injected newId returns a non-UUID id (legacy provider generator shape)', async () => {
    // O provider antigo injetava um gerador base36. A chave do POST nunca pode sair dele.
    const legacyNewId = () => 'mfx7u1k2-a1b2c3d4';
    const { controller, server } = makeController({ newId: legacyNewId });
    await controller.setActiveUser('user-a');
    await settle();

    expect(await controller.submitCreate({ resource: 'expense', payload })).toBe('sent');
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.key).toMatch(UUID_V4);
    expect(server.calls[0]!.key).not.toBe('mfx7u1k2-a1b2c3d4');

    // Edição e remoção de item do servidor não mandam Idempotency-Key; o id local do item
    // continua vindo do gerador injetado (não é cabeçalho HTTP).
    const { controller: c2, server: s2, online } = makeController({ newId: legacyNewId });
    await c2.setActiveUser('user-a');
    await settle();
    online.value = false;
    await c2.syncNow();
    await c2.submitCreate({ resource: 'income', payload: { description: 'Entrada', amount: 40, transactionDate: '2026-12-24' } });
    await c2.submitUpdate({ resource: 'expense', serverId: 'srv-exp', expectedUpdatedAt: '2026-12-24T10:00:00Z', payload });
    expect(await c2.removeEntry({ resource: 'income', serverId: 'srv-inc', summary })).toBe('queued');
    const queued = c2.items();
    expect(queued.map(item => item.id)).toEqual(['local:mfx7u1k2-a1b2c3d4', 'update:mfx7u1k2-a1b2c3d4', 'delete:mfx7u1k2-a1b2c3d4']);
    expect(queued[0]!.op === 'create' ? queued[0]!.idempotencyKey : null).toMatch(UUID_V4);

    online.value = true;
    await c2.syncNow();
    expect(s2.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect(s2.calls.find(call => call.method === 'POST')!.key).toMatch(UUID_V4);
    expect(s2.calls.find(call => call.method === 'PUT')).not.toHaveProperty('key');
    expect(s2.calls.find(call => call.method === 'DELETE')).not.toHaveProperty('key');
    expect(c2.items()).toEqual([]);
  });

  it('regenerates a legacy non-UUID create key at send time, persists it before the POST, keeps valid UUID keys untouched', async () => {
    const legacyKey = 'mfx7u1k2-a1b2c3d4';
    const validKey = '55555555-5555-4555-8555-555555555555';
    const legacyStorage = createMemoryStorage({
      'user-a': {
        version: 1,
        items: [
          { op: 'create', id: 'local:old', resource: 'expense', payload, idempotencyKey: legacyKey, status: 'pending', attempts: 0, createdAt: '2026-12-24T09:00:00Z' },
          { op: 'create', id: 'local:ok', resource: 'income', payload: { description: 'Valida', amount: 20, transactionDate: '2026-12-24' }, idempotencyKey: validKey, status: 'pending', attempts: 0, createdAt: '2026-12-24T09:10:00Z' },
        ],
      },
    });
    // Antes do envio: a chave legada continua a persistida na carga (nada é migrado ao carregar).
    const before = makeController({ storage: legacyStorage, online: false });
    await before.controller.setActiveUser('user-a');
    await settle();
    const beforeSend = legacyStorage.data['user-a']!.items.find(item => item.id === 'local:old')!;
    if (beforeSend.op !== 'create') throw new Error('expected create');
    expect(beforeSend.idempotencyKey).toBe(legacyKey);
    expect(before.server.calls).toHaveLength(0);

    // No envio: a chave legada é regenerada e persistida ANTES do POST.
    const { controller, server, online } = makeController({ storage: legacyStorage, online: false });
    let persistedAtPost: string | undefined;
    let validAtPost: string | undefined;
    let keyAtPost: string | undefined;
    server.state.nextCreate = vi.fn(async () => {
      const items = legacyStorage.data['user-a']?.items ?? [];
      const storedOld = items.find(item => item.id === 'local:old');
      const storedOk = items.find(item => item.id === 'local:ok');
      if (storedOld && persistedAtPost === undefined) persistedAtPost = storedOld.op === 'create' ? storedOld.idempotencyKey : undefined;
      if (storedOk && validAtPost === undefined) validAtPost = storedOk.op === 'create' ? storedOk.idempotencyKey : undefined;
      if (keyAtPost === undefined) keyAtPost = server.calls[server.calls.length - 1]!.key;
      return { id: 'srv-old' };
    });
    await controller.setActiveUser('user-a');
    await settle();
    online.value = true;
    await controller.syncNow();

    // O POST da chave legada saiu com a chave nova, e o disco já tinha essa mesma chave antes do POST.
    expect(keyAtPost).toMatch(UUID_V4);
    expect(keyAtPost).not.toBe(legacyKey);
    expect(persistedAtPost).toBe(keyAtPost);
    // A chave válida foi preservada (disco e POST usaram exatamente a mesma UUID original).
    expect(validAtPost).toBe(validKey);
    expect(server.calls[0]!.key).toBe(keyAtPost);
    expect(server.calls[1]!.key).toBe(validKey);
    expect(controller.items()).toEqual([]);
    expect(legacyStorage.data['user-a']!.items).toEqual([]);
  });

  it('re-sends a legacy failed item with a new UUID on Tentar de novo, never the old invalid key', async () => {
    const legacyKey = 'mfx7u1k2-a1b2c3d4';
    const legacyStorage = createMemoryStorage({
      'user-a': {
        version: 1,
        items: [{ op: 'create', id: 'local:stuck', resource: 'expense', payload, idempotencyKey: legacyKey, status: 'failed', attempts: 4, error: 'O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.', errorKind: 'terminal', createdAt: '2026-12-24T09:00:00Z' }],
      },
    });
    const { controller, server } = makeController({ storage: legacyStorage });
    await controller.setActiveUser('user-a');
    await settle();
    expect(controller.items()[0]).toMatchObject({ status: 'failed', errorKind: 'terminal' });
    expect(server.calls).toHaveLength(0);
    await controller.retry('local:stuck');
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.key).toMatch(UUID_V4);
    expect(server.calls[0]!.key).not.toBe(legacyKey);
    expect(controller.items()).toEqual([]);
    expect(legacyStorage.data['user-a']!.items).toEqual([]);
  });

  it('a legacy failed item refused with 400 again keeps the NEW persisted UUID and the next Tentar de novo reuses it (no loop of new keys)', async () => {
    const legacyKey = 'mfx7u1k2-a1b2c3d4';
    const legacyStorage = createMemoryStorage({
      'user-a': {
        version: 1,
        items: [{ op: 'create', id: 'local:stuck', resource: 'income', payload: { description: 'Receita antiga', amount: 30, transactionDate: '2026-12-24' }, idempotencyKey: legacyKey, status: 'failed', attempts: 4, error: 'terminal', errorKind: 'terminal', createdAt: '2026-12-24T09:00:00Z' }],
      },
    });
    const { controller, server } = makeController({ storage: legacyStorage });
    await controller.setActiveUser('user-a');
    await settle();
    server.state.nextCreate = vi.fn().mockRejectedValueOnce(new ApiError('O servidor não aceitou este lançamento.', 400));
    await controller.retry('local:stuck');
    const after400 = legacyStorage.data['user-a']!.items[0]!;
    if (after400.op !== 'create') throw new Error('expected create');
    expect(after400.status).toBe('failed');
    expect(after400.idempotencyKey).toMatch(UUID_V4);
    expect(after400.idempotencyKey).not.toBe(legacyKey);
    // A chave agora é válida: o próximo Tentar de novo reenvia a MESMA chave (não gera outra).
    server.state.nextCreate = null;
    await controller.retry('local:stuck');
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1]!.key).toBe(after400.idempotencyKey);
    expect(controller.items()).toEqual([]);
  });

  it('takes the Idempotency-Key from expo-crypto (proved by spying the expo-crypto module), never from the local-id generator', async () => {
    const Crypto = await import('expo-crypto');
    const spy = vi.spyOn(Crypto, 'randomUUID');
    try {
      const { controller, server } = makeController({ newId: () => 'mfx7u1k2-a1b2c3d4' });
      await controller.setActiveUser('user-a');
      await settle();
      expect(await controller.submitCreate({ resource: 'expense', payload })).toBe('sent');
      expect(await controller.submitCreate({ resource: 'income', payload: { description: 'Entrada', amount: 30, transactionDate: '2026-12-24' } })).toBe('sent');
      expect(server.calls).toHaveLength(2);
      const [first, second] = server.calls.map(call => call.key);
      expect(first).toMatch(UUID_V4);
      expect(second).toMatch(UUID_V4);
      expect(first).not.toBe(second);
      // A chave veio do expo-crypto (gerador forte), não de Math.random nem do id local.
      const returned = spy.mock.results.map(result => result.value as string);
      expect(returned).toEqual(expect.arrayContaining([first, second]));
    } finally {
      spy.mockRestore();
    }
  });

});
