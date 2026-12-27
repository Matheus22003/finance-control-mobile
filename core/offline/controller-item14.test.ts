import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OfflineReadError } from '@/core/api/request';
import {
  OfflineController,
  createMemoryStorage,
  type OfflineApi,
  type OfflineControllerDeps,
} from './controller';
import type { OfflineQueue } from './types';

/**
 * Item 14 (C4) — com a opção «abrir sem internet» ligada, a sessão local não fala com a rede: o que
 * a pessoa cria sem internet fica na fila e só sai quando a sessão é renovada. Estas provas usam o
 * OfflineController real contra um servidor dublado que aplica idempotência por chave e regista a
 * ordem exata das chamadas.
 */

type Call = { method: string; body?: Record<string, unknown>; key?: string };

/** Servidor dublado com a mesma regra do BFF: a mesma Idempotency-Key devolve o mesmo resultado. */
function makeIdempotentServer() {
  const calls: Call[] = [];
  const created: Array<{ id: string; description: string }> = [];
  const byKey = new Map<string, { id: string; description: string }>();
  let loseNextResponse = false;
  const api: OfflineApi = {
    createExpense: async (_token, payload, key) => {
      calls.push({ method: 'POST', body: payload as unknown as Record<string, unknown>, key });
      const existing = byKey.get(key);
      if (existing) return existing;
      const entry = { id: `srv-${created.length + 1}`, description: payload.description };
      byKey.set(key, entry);
      created.push(entry);
      if (loseNextResponse) {
        loseNextResponse = false;
        // O servidor criou, mas a resposta perdeu-se pelo caminho.
        throw new TypeError('Network request failed');
      }
      return entry;
    },
    createIncome: async () => ({ id: 'srv-income' }),
    deleteExpense: async () => undefined,
    deleteIncome: async () => undefined,
    updateExpense: async (_token, _id, payload) => {
      calls.push({ method: 'PUT', body: payload as unknown as Record<string, unknown> });
      return { id: _id };
    },
    updateIncome: async () => undefined,
  };
  return {
    api,
    calls,
    created,
    loseNextResponse: () => { loseNextResponse = true; },
    posts: () => calls.filter(call => call.method === 'POST'),
  };
}

type Mode = 'online' | 'offline-net' | 'local-session';

function makeHarness(initial?: Record<string, OfflineQueue>) {
  const server = makeIdempotentServer();
  const storage = createMemoryStorage(initial);
  const mode = { value: 'online' as Mode };
  const online = { value: true };
  let counter = 0;
  const controller = new OfflineController({
    storage,
    api: server.api,
    authorizedRequest: async <T,>(operation: (token: string) => Promise<T>): Promise<T> => {
      // É aqui que a sessão local se distingue: com token local, o request lança OfflineReadError
      // para tudo o que tem token (escrita incluída), sem chamar a rede.
      if (mode.value === 'local-session') throw new OfflineReadError('/api/v1/finance/expenses');
      if (mode.value === 'offline-net') throw new TypeError('Network request failed');
      return operation('token');
    },
    checkOnline: async () => online.value,
    newId: () => `id-${++counter}`,
    backoffMs: [5, 5, 5],
    ...({} as Partial<OfflineControllerDeps>),
  });
  return { controller, server, storage, mode, online };
}

const createPayload = (description: string) => ({ description, amount: 12.5, transactionDate: '2026-12-27', category: 'FOOD' });

describe('item 14 — C4: sincronizar quando a rede volta, sem duplicar nem perder a fila', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('C4 (não perde fila): o que foi criado na sessão local fica pendente, sem contar falha, e sai quando a sessão é renovada', async () => {
    const { controller, server, storage, mode, online } = makeHarness();
    online.value = false;
    mode.value = 'local-session';
    await controller.setActiveUser('user-a');

    const result = await controller.submitCreate({ resource: 'expense', payload: createPayload('Cafe ficticio') });
    expect(result).toBe('queued');
    expect(controller.items()).toHaveLength(1);
    expect(controller.items()[0]).toMatchObject({ status: 'pending', attempts: 0 });
    expect(controller.items()[0]!.error).toBeUndefined();
    expect(controller.items()[0]!.errorKind).toBeUndefined();
    expect(server.posts()).toHaveLength(0);
    // Persistido no disco da conta: sobrevive a um fecho do app.
    expect(storage.data['user-a']!.items).toHaveLength(1);

    // A rede volta e a sessão é renovada: a fila drena com o token de verdade, uma vez.
    mode.value = 'online';
    online.value = true;
    await controller.syncNow();
    expect(server.posts()).toHaveLength(1);
    expect(server.created).toHaveLength(1);
    expect(controller.items()).toHaveLength(0);
    expect(storage.data['user-a']!.items).toHaveLength(0);
  });

  it('C4 (não perde fila — contagem antes/depois): três criações offline, três enviadas, nenhuma perdida', async () => {
    const { controller, server, mode, online } = makeHarness();
    online.value = false;
    mode.value = 'local-session';
    await controller.setActiveUser('user-a');
    for (const name of ['Cafe', 'Onibus', 'Farmacia']) {
      await controller.submitCreate({ resource: 'expense', payload: createPayload(name) });
    }
    const before = controller.items().length;
    expect(before).toBe(3);
    expect(server.posts()).toHaveLength(0);

    mode.value = 'online';
    online.value = true;
    await controller.syncNow();
    expect(server.posts()).toHaveLength(3);
    expect(server.created.map(entry => entry.description)).toEqual(['Cafe', 'Onibus', 'Farmacia']);
    expect(controller.items()).toHaveLength(0);
  });

  it('C4 (não duplica — resposta perdida): o POST criou no servidor mas a resposta não chegou; o reenvio usa a mesma chave e não duplica', async () => {
    const { controller, server, storage, mode, online } = makeHarness();
    online.value = false;
    mode.value = 'local-session';
    await controller.setActiveUser('user-a');
    await controller.submitCreate({ resource: 'expense', payload: createPayload('Mercado ficticio') });
    const keyFirst = controller.items()[0]!;
    expect(keyFirst.op).toBe('create');
    const idempotencyKey = keyFirst.op === 'create' ? keyFirst.idempotencyKey : '';

    // A rede volta; o servidor cria e a resposta perde-se (TypeError).
    mode.value = 'online';
    online.value = true;
    server.loseNextResponse();
    await controller.syncNow();
    // O servidor já tem 1; o item continua na fila à espera da próxima tentativa.
    expect(server.created).toHaveLength(1);
    expect(controller.items()).toHaveLength(1);
    expect(controller.items()[0]!.status).toBe('pending');
    const stillQueued = controller.items()[0]!;
    expect(stillQueued.op === 'create' ? stillQueued.idempotencyKey : '').toBe(idempotencyKey);

    // Passada a espera, o reenvio sai com a MESMA chave: o servidor reconhece e devolve o mesmo resultado.
    await vi.advanceTimersByTimeAsync(10);
    expect(server.posts()).toHaveLength(2);
    expect(server.posts()[0]!.key).toBe(idempotencyKey);
    expect(server.posts()[1]!.key).toBe(idempotencyKey);
    expect(server.created).toHaveLength(1);
    expect(controller.items()).toHaveLength(0);
    expect(storage.data['user-a']!.items).toHaveLength(0);
  });

  it('C4 (não inventa ordem): duas operações criadas por ordem chegam ao servidor pela mesma ordem', async () => {
    const { controller, server, mode, online } = makeHarness();
    online.value = false;
    mode.value = 'local-session';
    await controller.setActiveUser('user-a');
    await controller.submitCreate({ resource: 'expense', payload: createPayload('Primeiro') });
    await controller.submitCreate({ resource: 'expense', payload: createPayload('Segundo') });
    const queuedOrder = controller.items().map(item => (item.op === 'create' ? item.payload.description : ''));
    expect(queuedOrder).toEqual(['Primeiro', 'Segundo']);
    // Duas criações pendentes na mesma rodada: a fila em memória mantém a ordem de entrada.
    expect(controller.items()[1]!.status).toBe('pending');

    mode.value = 'online';
    online.value = true;
    await controller.syncNow();
    expect(server.posts().map(call => call.body?.description)).toEqual(['Primeiro', 'Segundo']);
  });

  it('C4: operações criadas offline ANTES de a opção existir continuam na fila e são enviadas (a opção não mexe na fila)', async () => {
    const pending: OfflineQueue = {
      version: 1,
      items: [{
        op: 'create', id: 'local:antigo', resource: 'expense', payload: createPayload('Antes da opcao'), idempotencyKey: '22222222-2222-4222-8222-222222222222',
        status: 'pending', attempts: 0, createdAt: '2026-12-26T10:00:00Z',
      }],
    };
    const { controller, server, storage, mode, online } = makeHarness({ 'user-a': pending });
    online.value = false;
    mode.value = 'local-session';
    await controller.setActiveUser('user-a');
    // A primeira rodada do controller corre em microtarefas: deixa-a terminar (sem avançar o
    // relógio, para a espera agendada não disparar).
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    // A fila antiga está lá e não foi tocada.
    expect(controller.items()).toHaveLength(1);
    expect(controller.items()[0]!.status).toBe('pending');
    expect(server.posts()).toHaveLength(0);

    mode.value = 'online';
    online.value = true;
    await controller.syncNow();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.key).toBe('22222222-2222-4222-8222-222222222222');
    expect(controller.items()).toHaveLength(0);
    expect(storage.data['user-a']!.items).toHaveLength(0);
  });

  it('C4: numa sessão local, uma remoção de item do servidor fica na fila como pendente (não é dada como feita nem como falhada)', async () => {
    const { controller, server, mode, online } = makeHarness();
    online.value = false;
    mode.value = 'local-session';
    await controller.setActiveUser('user-a');
    const result = await controller.removeEntry({ resource: 'expense', serverId: 'srv-9', summary: { description: 'Mercado', amount: 50, transactionDate: '2026-12-01' }, expectedUpdatedAt: '2026-12-01T10:00:00Z' });
    expect(result).toBe('queued');
    expect(controller.items()).toHaveLength(1);
    expect(controller.items()[0]).toMatchObject({ op: 'delete', status: 'pending', attempts: 0 });
    expect(server.calls).toHaveLength(0);
    // Sem resposta do servidor para uma remoção: não é dada como falhada nem como feita.
  });

  it('C4: sem rede no modo normal (sessão de verdade), o que já existia continua igual: a fila espera e drena', async () => {
    // Regressão do comportamento anterior: nada disto depende da sessão local.
    const { controller, server, mode, online } = makeHarness();
    online.value = false;
    mode.value = 'offline-net';
    await controller.setActiveUser('user-a');
    const result = await controller.submitCreate({ resource: 'expense', payload: createPayload('Rede caiu') });
    expect(result).toBe('queued');
    expect(controller.items()[0]!.status).toBe('pending');
    mode.value = 'online';
    online.value = true;
    await controller.syncNow();
    expect(server.posts()).toHaveLength(1);
    expect(controller.items()).toHaveLength(0);
  });
});

describe('item 14 — mutação M9: a rodada para na sessão local e o item NÃO é perdido nem dado como falhado', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('M9: com o servidor inalcançável na sessão local, o item continua pendente com a mesma chave e é enviado uma vez quando a rede volta', async () => {
    const { controller, server, storage, mode, online } = makeHarness();
    online.value = false;
    mode.value = 'local-session';
    await controller.setActiveUser('user-a');
    await controller.submitCreate({ resource: 'expense', payload: createPayload('Cafe ficticio') });
    const queued = controller.items()[0]!;
    expect(queued.op).toBe('create');
    if (queued.op !== 'create') throw new Error('expected create');
    const originalKey = queued.idempotencyKey;

    // Várias rodadas seguidas enquanto a sessão continua local: nada sai, nada é descartado.
    await controller.syncNow();
    await controller.syncNow();
    expect(controller.items()).toHaveLength(1);
    expect(controller.items()[0]).toMatchObject({ id: queued.id, status: 'pending', attempts: 0 });
    expect(storage.data['user-a']!.items).toHaveLength(1);
    expect(server.posts()).toHaveLength(0);

    // A rede volta e a sessão renova: sai uma vez, com a mesma chave, e a fila fica vazia.
    mode.value = 'online';
    online.value = true;
    await controller.syncNow();
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]!.key).toBe(originalKey);
    expect(server.created).toHaveLength(1);
    expect(controller.items()).toEqual([]);
    expect(storage.data['user-a']!.items).toEqual([]);
  });
});
