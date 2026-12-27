import { act, createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

type AppStateStatus = 'active' | 'background' | 'inactive';

const testState = vi.hoisted(() => ({
  user: { id: 'user-a', displayName: 'Pessoa Ficticia', email: 'ficticia@example.invalid' } as { id: string; displayName: string; email: string } | null,
  accessToken: 'token-a' as string | null,
  isRestoring: false,
  isLocalOnly: false,
  appStateListeners: new Set<(next: AppStateStatus) => void>(),
  networkListeners: new Set<(event: { isConnected?: boolean; isInternetReachable?: boolean }) => void>(),
  notifyRefreshHint: vi.fn(),
}));

vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (event: string, listener: (state: AppStateStatus) => void) => {
      if (event === 'change') testState.appStateListeners.add(listener);
      return { remove: () => testState.appStateListeners.delete(listener) };
    },
  },
}));

vi.mock('expo-network', () => ({
  addNetworkStateListener: (listener: (event: { isConnected?: boolean; isInternetReachable?: boolean }) => void) => {
    testState.networkListeners.add(listener);
    return { remove: () => testState.networkListeners.delete(listener) };
  },
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
}));

vi.mock('expo-file-system', () => ({
  Directory: class {},
  File: class {},
  Paths: { document: '/documentos' },
}));

vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    user: testState.user,
    accessToken: testState.accessToken,
    isRestoring: testState.isRestoring,
    isLocalOnly: testState.isLocalOnly,
    authorizedRequest: async <T,>(operation: (token: string) => Promise<T>) => {
      // Item 14: na sessão local (aberta sem internet) as escritas não saem para a rede.
      if (testState.isLocalOnly) throw new OfflineReadError('/api/v1/finance/expenses');
      return operation(testState.accessToken ?? 'sem-token');
    },
    signOut: vi.fn(),
  }),
}));

vi.mock('@/core/refresh/refresh-context', () => ({
  useNotifyRefreshHint: () => testState.notifyRefreshHint,
}));

import { useOffline, type OfflineContextValue } from './context';
import { createMemoryStorage, type OfflineApi } from './controller';
import { OfflineProvider } from './offline-context';
import type { OfflineQueue } from './types';
import { ApiError, OfflineReadError } from '@/core/api/request';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];
let latest: OfflineContextValue | null = null;

/** Idempotency-Key que o finance-service declara: UUID (versão 4, variante RFC). */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function Probe() {
  latest = useOffline();
  return createElement('Text', null, `items:${latest.items.map(item => `${item.op}:${item.status}`).join(',') || 'none'}|online:${latest.online}|pending:${latest.hasPending}|offline:${latest.offline}`);
}
(Probe as unknown as { displayName?: string }).displayName = 'Probe';

async function flush(ticks = 20) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

function textOf(root: Root): string {
  const content = (instance: TestInstance): string => instance.children.map(child => (typeof child === 'string' ? child : content(child))).join('');
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(content).join(' | ');
}

function makeApi() {
  const calls: string[] = [];
  const api: OfflineApi = {
    createExpense: vi.fn(async (_token: string, payload, key) => { calls.push(`POST expense ${payload.description} ${key}`); return { id: 'srv-1' }; }),
    createIncome: vi.fn(async (_token: string, payload, key) => { calls.push(`POST income ${payload.description} ${key}`); return { id: 'srv-2' }; }),
    deleteExpense: vi.fn(async (_token: string, id, expected) => { calls.push(`DELETE expense ${id} ${expected ?? ''}`); return undefined; }),
    deleteIncome: vi.fn(async (_token: string, id) => { calls.push(`DELETE income ${id}`); return undefined; }),
    updateExpense: vi.fn(async (_token: string, id, payload, expected) => { calls.push(`PUT expense ${id} ${payload.description} ${expected ?? ''}`); return { id }; }),
    updateIncome: vi.fn(async (_token: string, id, payload, expected) => { calls.push(`PUT income ${id} ${payload.description} ${expected ?? ''}`); return { id }; }),
  };
  return { api, calls };
}

const expensePayload = { description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-24', category: 'FOOD' };

const queuedExpense: OfflineQueue = {
  version: 1,
  items: [{
    op: 'create', id: 'local:a1', resource: 'expense', payload: expensePayload, idempotencyKey: '11111111-1111-4111-8111-111111111111',
    status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z',
  }],
};

async function renderProvider(storage = createMemoryStorage(), apiBundle = makeApi(), checkOnlineImpl: () => Promise<boolean> = vi.fn(async () => true)) {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<OfflineProvider storage={storage} apiImpl={apiBundle.api} checkOnlineImpl={checkOnlineImpl}><Probe /></OfflineProvider>);
    await flush();
  });
  roots.push(root);
  return { root, api: apiBundle, checkOnlineImpl };
}

describe('OfflineProvider', () => {
  beforeEach(() => {
    testState.user = { id: 'user-a', displayName: 'Pessoa Ficticia', email: 'ficticia@example.invalid' };
    testState.accessToken = 'token-a';
    testState.isRestoring = false;
    testState.isLocalOnly = false;
    testState.appStateListeners.clear();
    testState.networkListeners.clear();
    testState.notifyRefreshHint.mockReset();
    latest = null;
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => { root.unmount(); await flush(4); });
    }
  });

  it('loads the account queue on sign-in, shows it and sends it in order when online', async () => {
    const storage = createMemoryStorage({ 'user-a': queuedExpense });
    const { root, api } = await renderProvider(storage);
    await act(async () => { await flush(); });

    // A fila carregada é enviada sozinha assim que o provedor assume a conta.
    expect(api.calls).toEqual(['POST expense Cafe ficticio 11111111-1111-4111-8111-111111111111']);
    expect(textOf(root)).toBe('items:none|online:true|pending:false|offline:false');
    expect(testState.notifyRefreshHint).toHaveBeenCalledOnce();
    expect(storage.data['user-a']!.items).toEqual([]);
  });

  it('keeps the queue pending when the real connectivity check fails and syncs when the network returns', async () => {
    const storage = createMemoryStorage({ 'user-a': queuedExpense });
    let online = false;
    const checkOnlineImpl = vi.fn(async () => online);
    const { root, api } = await renderProvider(storage, makeApi(), checkOnlineImpl);
    await act(async () => { await flush(); });

    expect(api.calls).toEqual([]);
    expect(textOf(root)).toContain('items:create:pending|online:false|pending:true');

    online = true;
    await act(async () => {
      for (const listener of testState.networkListeners) listener({ isConnected: true, isInternetReachable: true });
      await flush();
    });

    expect(api.calls).toEqual(['POST expense Cafe ficticio 11111111-1111-4111-8111-111111111111']);
    expect(textOf(root)).toContain('items:none|online:true|pending:false');
  });

  it('syncs again when the app returns to the foreground', async () => {
    const storage = createMemoryStorage({ 'user-a': queuedExpense });
    let online = false;
    const checkOnlineImpl = vi.fn(async () => online);
    const { api } = await renderProvider(storage, makeApi(), checkOnlineImpl);
    await act(async () => { await flush(); });
    expect(api.calls).toEqual([]);

    online = true;
    await act(async () => {
      for (const listener of testState.appStateListeners) listener('active');
      await flush();
    });
    expect(api.calls).toEqual(['POST expense Cafe ficticio 11111111-1111-4111-8111-111111111111']);
  });

  it('submits a new transaction through the queue: sent when online, queued when offline', async () => {
    const storage = createMemoryStorage();
    const bundle = makeApi();
    let online = true;
    const { root } = await renderProvider(storage, bundle, async () => online);
    await act(async () => { await flush(); });

    let result: string | undefined;
    await act(async () => {
      result = await latest!.submitCreate('expense', expensePayload);
      await flush();
    });
    expect(result).toBe('sent');
    expect(bundle.calls).toHaveLength(1);
    expect(textOf(root)).toContain('items:none');

    online = false;
    await act(async () => { await latest!.syncNow(); await flush(); });
    await act(async () => {
      result = await latest!.submitCreate('income', { description: 'Freela ficticio', amount: 300, transactionDate: '2026-12-24' });
      await flush();
    });
    expect(result).toBe('queued');
    expect(bundle.calls).toHaveLength(1);
    expect(textOf(root)).toContain('items:create:pending|online:false|pending:true');
    expect(storage.data['user-a']!.items).toHaveLength(1);
    const queued = storage.data['user-a']!.items[0]!;
    expect(queued).toMatchObject({ op: 'create', resource: 'income' });
    // Chave real persistida é UUID v4 (não qualquer texto: o servidor recusa qualquer outra coisa).
    if (queued.op !== 'create') throw new Error('expected create');
    expect(queued.idempotencyKey).toMatch(UUID_V4);
    // O id local leva o prefixo da fila + UUID v4 (não base36).
    expect(queued.id.replace(/^local:/, '')).toMatch(UUID_V4);
  });

  it('removes a local item by fusion, without calling the server, and queues removal of server items', async () => {
    const storage = createMemoryStorage();
    const bundle = makeApi();
    let online = false;
    const { root } = await renderProvider(storage, bundle, async () => online);
    await act(async () => { await flush(); });

    await act(async () => {
      await latest!.submitCreate('expense', expensePayload);
      await flush();
    });
    const localId = latest!.items[0]!.id;
    let removal: string | undefined;
    await act(async () => {
      removal = await latest!.removeEntry('expense', localId, { description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-24' });
      await flush();
    });
    expect(removal).toBe('cancelled');
    expect(latest!.items).toEqual([]);
    expect(bundle.calls).toEqual([]);

    await act(async () => {
      removal = await latest!.removeEntry('expense', 'srv-9', { description: 'Mercado ficticio', amount: 50, transactionDate: '2026-12-01' }, '2026-12-01T10:00:00Z');
      await flush();
    });
    expect(removal).toBe('queued');
    expect(textOf(root)).toContain('items:delete:pending');

    online = true;
    await act(async () => { await latest!.syncNow(); await flush(); });
    expect(bundle.calls).toEqual(['DELETE expense srv-9 2026-12-01T10:00:00Z']);
    expect(latest!.items).toEqual([]);
  });

  it('retries and discards failed items on request', async () => {
    const storage = createMemoryStorage();
    const bundle = makeApi();
    let online = true;
    const { root } = await renderProvider(storage, bundle, async () => online);
    await act(async () => { await flush(); });

    (bundle.api.createExpense as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new ApiError('O valor precisa ser maior que zero.', 422));
    let error: unknown;
    await act(async () => {
      try {
        await latest!.submitCreate('expense', expensePayload);
      } catch (caught) {
        error = caught;
      }
      await flush();
    });
    // Erro de validação do servidor falha na hora: não fica na fila e a mensagem chega à tela.
    expect((error as Error).message).toBe('O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.');
    expect(latest!.items).toEqual([]);

    // Falha temporária esgota as tentativas e deixa o item como "não sincronizou".
    vi.useFakeTimers();
    try {
      (bundle.api.createExpense as ReturnType<typeof vi.fn>).mockRejectedValue(new ApiError('indisponivel', 503));
      await act(async () => {
        await latest!.submitCreate('expense', expensePayload);
        await flush();
      });
      expect(textOf(root)).toContain('items:create:pending');
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); await flush(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(8000); await flush(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); await flush(); });
      expect(textOf(root)).toContain('items:create:failed');
      const failed = latest!.items[0]!;
      expect(failed.error).toContain('servidor');

      (bundle.api.createExpense as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'srv-ok' });
      await act(async () => { await latest!.retry(failed.id); await flush(); });
      expect(latest!.items).toEqual([]);

      // Descarte de um item que falhou de novo.
      (bundle.api.createExpense as ReturnType<typeof vi.fn>).mockRejectedValue(new ApiError('Valor invalido', 400));
      await act(async () => { await latest!.syncNow(); await flush(); });
      await act(async () => {
        await latest!.submitCreate('income', { description: 'Entrada ficticia', amount: 10, transactionDate: '2026-12-24' });
        await flush();
      });
      expect(latest!.items).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps queues isolated per account and follows the signed-in user', async () => {
    const storage = createMemoryStorage({
      'user-a': queuedExpense,
      'user-b': {
        version: 1,
        items: [{
          op: 'create', id: 'local:b1', resource: 'income',
          payload: { description: 'Receita da conta B', amount: 77, transactionDate: '2026-12-24' },
          idempotencyKey: '22222222-2222-4222-8222-222222222222', status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z',
        }],
      },
    });
    let online = false;
    const bundle = makeApi();
    const { root } = await renderProvider(storage, bundle, async () => online);
    await act(async () => { await flush(); });
    expect(textOf(root)).toContain('items:create:pending');

    testState.user = { id: 'user-b', displayName: 'Outra Pessoa', email: 'outra@example.invalid' };
    testState.accessToken = 'token-b';
    await act(async () => {
      root.render(<OfflineProvider storage={storage} apiImpl={bundle.api} checkOnlineImpl={async () => online}><Probe /></OfflineProvider>);
      await flush();
    });
    // O item visível agora é o da conta B (ainda não enviado).
    expect(latest!.items[0]).toMatchObject({ id: 'local:b1', resource: 'income' });

    online = true;
    await act(async () => { await latest!.syncNow(); await flush(); });
    expect(bundle.calls).toEqual(['POST income Receita da conta B 22222222-2222-4222-8222-222222222222']);
    expect(bundle.api.createExpense).not.toHaveBeenCalled();

    // Sair não apaga a fila da conta A no disco; ela volta ao entrar de novo.
    testState.user = null;
    testState.accessToken = null;
    await act(async () => {
      root.render(<OfflineProvider storage={storage} apiImpl={bundle.api} checkOnlineImpl={async () => online}><Probe /></OfflineProvider>);
      await flush();
    });
    expect(latest!.items).toEqual([]);
    expect(storage.data['user-a']!.items).toHaveLength(1);

    testState.user = { id: 'user-a', displayName: 'Pessoa Ficticia', email: 'ficticia@example.invalid' };
    testState.accessToken = 'token-a';
    await act(async () => {
      root.render(<OfflineProvider storage={storage} apiImpl={bundle.api} checkOnlineImpl={async () => online}><Probe /></OfflineProvider>);
      await flush();
    });
    expect(bundle.calls).toEqual(['POST income Receita da conta B 22222222-2222-4222-8222-222222222222', 'POST expense Cafe ficticio 11111111-1111-4111-8111-111111111111']);
    expect(latest!.items).toEqual([]);
  });

  it('edits through the queue: sends with the known version online, queues offline and exposes conflicts', async () => {
    const storage = createMemoryStorage();
    const bundle = makeApi();
    let online = true;
    const { root } = await renderProvider(storage, bundle, async () => online);
    await act(async () => { await flush(); });

    const payload = { description: 'Cafe editado', amount: 15, transactionDate: '2026-12-24', category: 'FOOD' };
    let result: Awaited<ReturnType<OfflineContextValue['submitUpdate']>> | undefined;
    await act(async () => {
      result = await latest!.submitUpdate('expense', 'srv-9', payload, '2026-12-24T10:00:00Z');
      await flush();
    });
    expect(result).toEqual({ status: 'sent' });
    expect(bundle.calls).toEqual(['PUT expense srv-9 Cafe editado 2026-12-24T10:00:00Z']);

    online = false;
    await act(async () => { await latest!.syncNow(); await flush(); });
    await act(async () => {
      result = await latest!.submitUpdate('income', 'srv-inc', { description: 'Freela editado', amount: 350, transactionDate: '2026-12-24' }, '2026-12-24T11:00:00Z');
      await flush();
    });
    expect(result).toEqual({ status: 'queued' });
    expect(textOf(root)).toContain('items:update:pending|online:false|pending:true');
    expect(bundle.calls).toHaveLength(1);
  });

  it('keeps tracking the connection with no signed-in account, without touching any queue', async () => {
    testState.user = null;
    testState.accessToken = null;
    let online = false;
    const bundle = makeApi();
    const { root } = await renderProvider(createMemoryStorage(), bundle, async () => online);
    await act(async () => { await flush(); });
    expect(textOf(root)).toContain('online:false');
    expect(bundle.calls).toEqual([]);

    online = true;
    await act(async () => {
      for (const listener of testState.networkListeners) listener({ isConnected: true, isInternetReachable: true });
      await flush();
    });
    expect(textOf(root)).toContain('online:true');
    expect(bundle.calls).toEqual([]);
  });

  it('flips the shared connection state to offline right away when the device reports no network', async () => {
    let reachable = true;
    const checkOnlineImpl = vi.fn(async () => reachable);
    const { root } = await renderProvider(createMemoryStorage(), makeApi(), checkOnlineImpl);
    await act(async () => { await flush(); });
    expect(textOf(root)).toContain('online:true');

    // A rede do aparelho caiu: o estado compartilhado muda na hora, sem esperar o próximo /health.
    reachable = false;
    await act(async () => {
      for (const listener of testState.networkListeners) listener({ isConnected: false, isInternetReachable: false });
      await flush();
    });
    expect(textOf(root)).toContain('online:false');

    // O botão "Verificar conexão" consulta de novo na hora, mesmo com a fila vazia.
    reachable = true;
    await act(async () => { expect(await latest!.refreshOnline()).toBe(true); await flush(); });
    expect(textOf(root)).toContain('online:true');
  });

  it('only reports offline after a real check failed (not while the first check is still pending)', async () => {
    let finish!: (value: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    const { root } = await renderProvider(createMemoryStorage(), makeApi(), () => pending);
    // Antes da primeira confirmação, online é falso mas a tela não deve se declarar sem conexão.
    expect(textOf(root)).toContain('online:false|pending:false|offline:false');

    await act(async () => { finish(false); await flush(); });
    expect(textOf(root)).toContain('online:false|pending:false|offline:true');

    await act(async () => { expect(await latest!.refreshOnline()).toBe(false); await flush(); });
    expect(textOf(root)).toContain('offline:true');
  });

  it('generates the real queue Idempotency-Key as a UUID v4 and sends it in the POST (not the provider id)', async () => {
    // Sem apiImpl: provider real; só o fetch é dublado para ver o cabeçalho que sai de fato.
    const requests: Array<{ method: string; path: string; key: string | null }> = [];
    const responses: unknown[] = [];
    const fetchDouble = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = String(url).replace(/^https?:\/\/[^/]+/, '');
      const headers = new Headers(init?.headers);
      requests.push({ method, path, key: headers.get('Idempotency-Key') });
      if (method === 'POST') {
        const next = responses.shift();
        if (next instanceof Error) throw next;
        return Response.json(next ?? { id: 'srv-created' }, { status: 201 });
      }
      throw new Error('Unexpected request: ' + method + ' ' + path);
    });
    vi.stubGlobal('fetch', fetchDouble);
    const Crypto = await import('expo-crypto');
    const uuidSpy = vi.spyOn(Crypto, 'randomUUID');
    try {
      const storage = createMemoryStorage();
      let online = true;
      const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
      const checkOnlineImpl = vi.fn(async () => online);
      try {
        await act(async () => {
          root.render(<OfflineProvider storage={storage} checkOnlineImpl={checkOnlineImpl}><Probe /></OfflineProvider>);
          await flush();
        });

        // Online: o POST sai com a chave UUID v4 gerada pelo expo-crypto (não com o id local).
        let result: string | undefined;
        await act(async () => {
          result = await latest!.submitCreate('expense', expensePayload);
          await flush();
        });
        expect(result).toBe('sent');
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ method: 'POST', path: '/api/v1/finance/expenses' });
        expect(requests[0]!.key).toMatch(UUID_V4);
        expect(requests[0]!.key).not.toMatch(/^local:/);
        // O gerador forte (expo-crypto.randomUUID) foi o que produziu a chave que chegou ao header.
        const generated = uuidSpy.mock.results.map(entry => entry.value as string);
        expect(generated).toContain(requests[0]!.key);
        expect(storage.data['user-a']!.items).toEqual([]);

        // Offline: a criação fica na fila com a chave UUID já gravada e a envia igual quando a rede volta.
        online = false;
        await act(async () => { await latest!.syncNow(); await flush(); });
        await act(async () => {
          result = await latest!.submitCreate('income', { description: 'Freela ficticio', amount: 80, transactionDate: '2026-12-24' });
          await flush();
        });
        expect(result).toBe('queued');
        const queued = storage.data['user-a']!.items[0]!;
        expect(queued.op).toBe('create');
        if (queued.op === 'create') {
          expect(queued.id).toMatch(/^local:/);
          expect(queued.idempotencyKey).toMatch(UUID_V4);
          expect(queued.idempotencyKey).not.toBe(queued.id.replace(/^local:/, ''));
        }
        online = true;
        await act(async () => { await latest!.syncNow(); await flush(); });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toMatchObject({ method: 'POST', path: '/api/v1/finance/incomes' });
        expect(requests[1]!.key).toMatch(UUID_V4);
        expect(requests[1]!.key).toBe((queued as { idempotencyKey: string }).idempotencyKey);
        expect(uuidSpy.mock.results.map(entry => entry.value as string)).toContain(requests[1]!.key);
        expect(latest!.items).toEqual([]);
      } finally {
        await act(async () => { root.unmount(); await flush(4); });
      }
    } finally {
      uuidSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('regenerates a legacy base36 key only at send time (persisted before the API call), keeps a valid UUID key untouched, and Tentar de novo sends a UUID', async () => {
    const validKey = '44444444-4444-4444-8444-444444444444';
    const legacyKey = 'mfx7u1k2-a1b2c3d4';
    const storage = createMemoryStorage({
      'user-a': {
        version: 1,
        items: [
          // Chave UUID válida: pode ter criado; tem de ser reenviada igual (replay idempotente).
          { op: 'create', id: 'local:ok', resource: 'expense', payload: expensePayload, idempotencyKey: validKey, status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z' },
          // Chave legada fora do formato UUID, já failed (3 retentativas estouradas com 400 terminal).
          { op: 'create', id: 'local:old', resource: 'income', payload: { description: 'Receita antiga', amount: 30, transactionDate: '2026-12-24' }, idempotencyKey: legacyKey, status: 'failed', attempts: 4, error: 'O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.', errorKind: 'terminal', createdAt: '2026-12-24T09:00:00Z' },
        ],
      },
    });
    // Captura, no instante de cada POST, o que está gravado no disco (prova de persistir ANTES do POST).
    const posted: Array<{ desc: string; key: string; diskKey: string | undefined; diskStatus: string | undefined }> = [];
    const bundle = makeApi();
    bundle.api.createExpense = vi.fn(async (_token: string, payload, key: string) => {
      const disk = storage.data['user-a']!.items.find(item => item.id === 'local:ok');
      posted.push({ desc: payload.description, key, diskKey: disk?.op === 'create' ? disk.idempotencyKey : undefined, diskStatus: disk?.status });
      return { id: 'srv-ok' };
    });
    bundle.api.createIncome = vi.fn(async (_token: string, payload, key: string) => {
      const disk = storage.data['user-a']!.items.find(item => item.id === 'local:old');
      posted.push({ desc: payload.description, key, diskKey: disk?.op === 'create' ? disk.idempotencyKey : undefined, diskStatus: disk?.status });
      return { id: 'srv-old' };
    });
    let online = false;
    await renderProvider(storage, bundle, async () => online);
    await act(async () => { await flush(); });

    // Na carga e offline nada é migrado: a chave legada continua a persistida e o item segue failed.
    const beforeSend = storage.data['user-a']!.items.find(item => item.id === 'local:old')!;
    if (beforeSend.op !== 'create') throw new Error('expected create');
    expect(beforeSend.idempotencyKey).toBe(legacyKey);
    expect(beforeSend.status).toBe('failed');
    expect(posted).toEqual([]);

    // A rede volta: o item pending válido sai com a PRÓPRIA chave (não é regenerada).
    online = true;
    await act(async () => { await latest!.syncNow(); await flush(); });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ desc: expensePayload.description, key: validKey, diskKey: validKey });
    expect(posted[0]!.diskStatus).toBe('sending');
    expect(storage.data['user-a']!.items.find(item => item.id === 'local:ok')).toBeUndefined();

    // "Tentar de novo" no legado: a chave é regenerada ANTES do POST e já está no disco quando o POST sai.
    await act(async () => { await latest!.retry('local:old'); await flush(); });
    expect(posted).toHaveLength(2);
    const sent = posted[1]!;
    expect(sent.desc).toBe('Receita antiga');
    expect(sent.key).toMatch(UUID_V4);
    expect(sent.key).not.toBe(legacyKey);
    expect(sent.diskKey).toBe(sent.key);
    expect(sent.diskStatus).toBe('sending');
    expect(storage.data['user-a']!.items).toEqual([]);
    expect(latest!.items).toEqual([]);
  });

  it('confirms a lost-response delete through the real API probe: GET by id 404 means removed, 200 means still pending until a later probe', async () => {
    // Sem apiImpl: o provider usa o api de verdade (core/offline/offline-context.tsx), só o fetch é dublado.
    const requests: string[] = [];
    let serverGone = true;
    const fetchDouble = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${String(url).replace(/^https?:\/\/[^/]+/, '')}`);
      if (method === 'DELETE') throw new TypeError('Network request failed');
      if (method === 'GET' && /\/(expenses|incomes)\/srv-/.test(String(url))) {
        if (serverGone) return Response.json({ title: 'Not Found' }, { status: 404 });
        return Response.json({ id: 'srv-9', description: 'Mercado ficticio', amount: 50, transactionDate: '2026-12-01', category: 'FOOD' }, { status: 200 });
      }
      throw new Error('Unexpected request: ' + method + ' ' + String(url));
    });
    vi.stubGlobal('fetch', fetchDouble);
    try {
      const storage = createMemoryStorage();
      let online = true;
      const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
      const checkOnlineImpl = vi.fn(async () => online);
      try {
        await act(async () => {
          root.render(<OfflineProvider storage={storage} checkOnlineImpl={checkOnlineImpl}><Probe /></OfflineProvider>);
          await flush();
        });

        // DELETE cuja resposta se perdeu; o servidor apagou. A reconsulta (GET por id) devolve 404.
        let removal: string | undefined;
        await act(async () => {
          removal = await latest!.removeEntry('expense', 'srv-9', { description: 'Mercado ficticio', amount: 50, transactionDate: '2026-12-01' }, '2026-12-01T10:00:00Z');
          await flush();
        });
        expect(removal).toBe('done');
        expect(latest!.items).toEqual([]);
        expect(requests).toEqual(['DELETE /api/v1/finance/expenses/srv-9', 'GET /api/v1/finance/expenses/srv-9']);
        expect(storage.data['user-a']!.items).toEqual([]);
        expect(textOf(root)).not.toContain('delete:');

        // Outro lançamento: resposta perdida e o servidor ainda tem o item (GET 200). Fica "não
        // sincronizou" com a mensagem honesta; a fila não some nem dá a remoção por feita.
        serverGone = false;
        vi.useFakeTimers();
        try {
          await act(async () => {
            await latest!.removeEntry('income', 'srv-10', { description: 'Freela ficticio', amount: 80, transactionDate: '2026-12-02' });
            await flush();
          });
          expect(latest!.items).toHaveLength(1);
          await act(async () => { await vi.advanceTimersByTimeAsync(2000); await flush(); });
          await act(async () => { await vi.advanceTimersByTimeAsync(8000); await flush(); });
          await act(async () => { await vi.advanceTimersByTimeAsync(30000); await flush(); });
          const failed = latest!.items[0]!;
          expect(failed).toMatchObject({ op: 'delete', status: 'failed', errorKind: 'retryable' });
          expect(failed.error).toBe('Não foi possível confirmar se o lançamento foi removido. Verifique a sua conexão: assim que o servidor responder, a lista é atualizada sozinha.');
          expect(failed.error).not.toContain('continua na sua lista');
          const deletesSoFar = requests.filter(entry => entry.startsWith('DELETE')).length;

          // A rede cai e volta; agora a reconsulta (404) confirma a remoção sem novo DELETE.
          online = false;
          await act(async () => { await latest!.syncNow(); await flush(); });
          serverGone = true;
          online = true;
          await act(async () => { await latest!.syncNow(); await flush(); });
          expect(latest!.items).toEqual([]);
          expect(requests.filter(entry => entry.startsWith('DELETE')).length).toBe(deletesSoFar);
          expect(requests[requests.length - 1]).toBe('GET /api/v1/finance/incomes/srv-10');
          expect(storage.data['user-a']!.items).toEqual([]);
        } finally {
          vi.useRealTimers();
        }
      } finally {
        await act(async () => { root.unmount(); await flush(4); });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('exposes a safe default when used without the provider', async () => {
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    await act(async () => {
      root.render(createElement(Probe));
      await flush();
    });
    roots.push(root);
    expect(textOf(root)).toContain('items:none|online:true|pending:false');
    await expect(latest!.submitCreate('expense', expensePayload)).rejects.toThrow();
  });

  it('item 14 (C4): na sessão local a fila fica pendente sem contar falha e drena sozinha quando a sessão vira de verdade', async () => {
    const storage = createMemoryStorage({ 'user-a': queuedExpense });
    testState.isLocalOnly = true;
    const bundle = makeApi();
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    await act(async () => {
      root.render(<OfflineProvider storage={storage} apiImpl={bundle.api} checkOnlineImpl={async () => true}><Probe /></OfflineProvider>);
      await flush();
    });
    roots.push(root);

    // Ainda sem internet de verdade: nada foi enviado, o item continua na fila, sem falha contada.
    expect(bundle.calls).toEqual([]);
    expect(latest!.items).toHaveLength(1);
    expect(latest!.items[0]).toMatchObject({ op: 'create', status: 'pending', attempts: 0 });
    expect(storage.data['user-a']!.items).toHaveLength(1);

    // A sessão foi renovada com o servidor: o provedor drena a fila sozinho, uma vez.
    testState.isLocalOnly = false;
    await act(async () => {
      root.render(<OfflineProvider storage={storage} apiImpl={bundle.api} checkOnlineImpl={async () => true}><Probe /></OfflineProvider>);
      await flush();
    });
    expect(bundle.calls).toEqual(['POST expense Cafe ficticio 11111111-1111-4111-8111-111111111111']);
    expect(latest!.items).toEqual([]);
    expect(storage.data['user-a']!.items).toEqual([]);
  });
});
