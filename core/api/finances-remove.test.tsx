import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import FinancesScreen from '@/app/(tabs)/finances';
import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';
import { formatMonth, localMonth, shiftMonth } from '@/core/finance/month';
import type { OfflineItem } from '@/core/offline/types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type OfflineSnapshot = { items: OfflineItem[]; online: boolean };

const testState = vi.hoisted(() => ({
  accessToken: 'token' as string | null,
  refresh: vi.fn(),
  alert: vi.fn(),
  push: vi.fn(),
  offline: {
    snapshot: { items: [], online: true } as OfflineSnapshot,
    listeners: new Set<() => void>(),
    removeEntry: vi.fn(),
    retry: vi.fn(),
    discard: vi.fn(),
    resolveConflict: vi.fn(),
  },
}));

function setOffline(next: Partial<OfflineSnapshot>) {
  testState.offline.snapshot = { ...testState.offline.snapshot, ...next };
  for (const listener of [...testState.offline.listeners]) listener();
}

const authorizedRequest = (operation: (token: string) => Promise<unknown>, options?: { replayOnUnauthorized?: boolean }) =>
  withAuthorizedAccessToken(testState.accessToken, testState.refresh, operation, options);

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: testState.alert },
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    RefreshControl: host('RefreshControl'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('expo-router', () => ({
  router: { push: testState.push },
}));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children, refreshControl }: { children?: ReactNode; refreshControl?: ReactNode }) =>
      React.createElement('Screen', null, refreshControl, children),
  };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({ accessToken: testState.accessToken, isRestoring: false, authorizedRequest }),
}));
vi.mock('@/core/offline/context', async () => {
  const React = await import('react');
  return {
    OfflineSubmitError: class OfflineSubmitError extends Error {},
    useOffline: () => {
      const snapshot = React.useSyncExternalStore(
        (listener: () => void) => {
          testState.offline.listeners.add(listener);
          return () => { testState.offline.listeners.delete(listener); };
        },
        () => testState.offline.snapshot,
      );
      return React.useMemo(() => ({
        items: snapshot.items,
        online: snapshot.online,
        hasPending: snapshot.items.some(item => item.status === 'pending' || item.status === 'sending'),
        submitCreate: async () => 'sent',
        submitUpdate: async () => ({ status: 'sent' }),
        resolveConflict: (...args: unknown[]) => testState.offline.resolveConflict(...args),
        removeEntry: (...args: unknown[]) => testState.offline.removeEntry(...args),
        retry: (id: string) => testState.offline.retry(id),
        discard: (id: string) => testState.offline.discard(id),
        syncNow: async () => undefined,
      }), [snapshot]);
    },
  };
});
vi.mock('@/core/refresh/refresh-context', async () => {
  const React = await import('react');
  return {
    useScreenRefresh: (load: () => void | Promise<void>) => {
      React.useEffect(() => {
        void load();
      }, [load]);
    },
  };
});

const roots: Root[] = [];

async function flushMicrotasks(ticks = 12) {
  for (let index = 0; index < ticks; index += 1) {
    await Promise.resolve();
  }
}

function getTextContent(instance: TestInstance): string {
  return instance.children
    .map(child => (typeof child === 'string' ? child : getTextContent(child)))
    .join('');
}

function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true })
    .map(getTextContent)
    .join(' | ')
    .replace(/\u00a0/g, ' ');
}

/** Texto da lista "Lançamentos do mês" na ordem em que foi desenhado (entre o título e a seção seguinte). */
function transactionListText(root: Root): string {
  const all = getAllText(root);
  const title = 'Lançamentos do mês | ';
  const start = all.indexOf(title);
  const end = all.indexOf(' | Orçamento mensal', start);
  return all.slice(start + title.length, end < 0 ? undefined : end);
}

/** Os nomes dados, na ordem em que aparecem na lista de lançamentos. */
function transactionNamesInOrder(root: Root, names: string[]): string[] {
  return transactionListText(root).split(' | ').filter(part => names.includes(part));
}

function removeButtons(root: Root): TestInstance[] {
  return root.container.queryAll(
    instance => instance.type === 'Pressable' && getTextContent(instance) === 'Remover',
    { includeSelf: true },
  );
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

const firstExpense = { id: 'expense-1', description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24', category: 'FOOD', updatedAt: '2026-12-24T10:00:00Z' };
const secondExpense = { id: 'expense-2', description: 'Onibus ficticio', amount: 10, transactionDate: '2026-12-23', category: 'TRANSPORT', updatedAt: '2026-12-23T09:00:00Z' };
const budget = { referenceMonth: '2026-12', totalPlanned: 0, totalSpent: 0, totalRemaining: 0, categories: [] };
const projection = {
  referenceDate: '2026-12-23', months: 6, currentRecordedBalance: 0, totalProjectedIncome: 0,
  totalProjectedExpenses: 0, projectedCumulativeBalance: 0, items: [],
};

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

type LedgerRow = Omit<typeof firstExpense, 'updatedAt'> & { updatedAt?: string };
type Server = {
  expenses: LedgerRow[];
  /** Quando definido, o GET de despesas devolve só as linhas do mês pedido em `from`. */
  monthly: Record<string, LedgerRow[]> | null;
  /** Orçamento por mês (GET /finance/budgets?month=); sem entrada, devolve o `budget` padrão. */
  budgets: Record<string, {
    referenceMonth: string; totalPlanned: number; totalSpent: number; totalRemaining: number;
    categories: Array<{ category: string; name: string; planned: number; spent: number; remaining: number; usagePercentage: number }>;
  }> | null;
  deleteGate: ReturnType<typeof createDeferred<Response>> | null;
};

let server: Server;
let fetchMock: ReturnType<typeof vi.fn>;

function rowIdFromUrl(url: string) {
  return String(url).split('/').pop()!;
}

function installServer() {
  server = { expenses: [firstExpense, secondExpense], monthly: null, budgets: null, deleteGate: null };
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'DELETE') {
      const gate = server.deleteGate;
      const response = gate ? await gate.promise : new Response(null, { status: 204 });
      if (response.ok) {
        const id = rowIdFromUrl(url);
        server.expenses = server.expenses.filter(item => item.id !== id);
        for (const rows of Object.values(server.monthly ?? {})) {
          const at = rows.findIndex(item => item.id === id);
          if (at >= 0) rows.splice(at, 1);
        }
      }
      return response;
    }
    if (String(url).includes('/finance/expenses')) {
      if (!server.monthly) return json(server.expenses);
      const month = /[?&]from=(\d{4}-\d{2})/.exec(String(url))?.[1] ?? '';
      return json(server.monthly[month] ?? []);
    }
    if (String(url).includes('/finance/incomes')) return json([]);
    if (String(url).includes('/finance/budgets')) {
      const month = /[?&]month=(\d{4}-\d{2})/.exec(String(url))?.[1] ?? '';
      return json(server.budgets?.[month] ?? budget);
    }
    if (String(url).includes('/finance/goals')) return json([]);
    if (String(url).includes('/finance/recurring-transactions')) return json([]);
    if (String(url).includes('/finance/projections/cash-flow')) return json(projection);
    throw new Error('Unexpected request: ' + String(url));
  });
  vi.stubGlobal('fetch', fetchMock);
}

function deletes() {
  return fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE');
}

function expenseReads() {
  return fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/finance/expenses') && ((init as RequestInit | undefined)?.method ?? 'GET') === 'GET');
}

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<FinancesScreen />);
    await flushMicrotasks();
  });
  roots.push(root);
  return root;
}

function pressedByText(root: Root, text: string): TestInstance {
  return root.container.queryAll(
    instance => instance.type === 'Pressable' && getTextContent(instance) === text,
    { includeSelf: true },
  )[0]!;
}

async function pressRemoveAt(root: Root, index: number) {
  const button = removeButtons(root)[index]!;
  await act(async () => {
    button.props.onPress?.();
    await flushMicrotasks();
  });
}

/** Deixa passar o tempo da janela de proteção do Remover; a linha confirmada só então sai. */
async function settleWindow(ms = 3000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await flushMicrotasks();
  });
}


const money = (value: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value).replace(/\u00a0/g, ' ');

/** Botões acionáveis (Pressable) pelo texto visível ou pelo rótulo de acessibilidade. */
function pressables(root: Root, text: string): TestInstance[] {
  return root.container.queryAll(
    instance => instance.type === 'Pressable' &&
      (getTextContent(instance) === text || instance.props.accessibilityLabel === text),
    { includeSelf: true },
  );
}

/** Toque sem esperar microtarefas (para simular dois toques no mesmo instante). */
async function tap(root: Root, text: string, index = 0) {
  const target = pressables(root, text)[index];
  if (!target) throw new Error(`Expected pressable ${text} at ${index}`);
  await act(async () => {
    target.props.onPress?.();
  });
}

async function press(root: Root, text: string, index = 0) {
  const target = pressables(root, text)[index];
  if (!target) throw new Error(`Expected pressable ${text} at ${index}. Found: ${pressables(root, text).map(getTextContent).join(', ')}`);
  await act(async () => {
    target.props.onPress?.();
    await flushMicrotasks();
  });
}

/** Trecho da lista "Lançamentos do mês" (entre o título e a seção seguinte). */
function listText(root: Root): string {
  const text = getAllText(root);
  return text.split('Lançamentos do mês')[1]!.split('Orçamento mensal')[0]!;
}

function localCreate(overrides: Partial<Extract<OfflineItem, { op: 'create' }>> = {}): OfflineItem {
  return {
    op: 'create',
    id: 'local:1',
    resource: 'expense',
    payload: { description: 'Padaria ficticia', amount: 25, transactionDate: `${localMonth()}-24`, category: 'FOOD' },
    idempotencyKey: 'chave-1',
    status: 'pending',
    attempts: 0,
    createdAt: `${localMonth()}-24T10:00:00Z`,
    ...overrides,
  };
}

function pendingDelete(overrides: Partial<Extract<OfflineItem, { op: 'delete' }>> = {}): OfflineItem {
  return {
    op: 'delete',
    id: 'delete:1',
    resource: 'expense',
    serverId: 'expense-1',
    expectedUpdatedAt: '2026-12-24T10:00:00Z',
    summary: { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24' },
    status: 'pending',
    attempts: 0,
    createdAt: '2026-12-24T11:00:00Z',
    ...overrides,
  };
}

/** A linha da lista em que o valor aparece com o selo de removendo do toque (em voo). */
function inFlightRemoveBadge(root: Root): string | undefined {
  return listText(root).split(' | ').find(part => part === 'Removendo…');
}

describe('removal with the offline queue: protection window and coherence (rebased #46/#47/#48)', () => {
  // A fila de verdade (core/offline/controller) é testada em controller.test.ts e offline-context.test.tsx.
  // Aqui a tela fala com a fila pelo contexto; este mock faz o papel da fila no nível da tela:
  // chama o "servidor" (gate), tira o lançamento da lista do servidor quando confirma e deixa o
  // item como "não sincronizou" na fila quando o servidor recusa.
  const failureMessage = 'O servidor recusou a remoção. O lançamento continua na sua lista; toque em Tentar de novo ou Descartar.';
  let deleteDeferred: ReturnType<typeof createDeferred<'done' | 'failed'>> | null = null;

  function installQueue() {
    testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
      const id = `delete:queue-${serverId}`;
      // Como a fila de verdade: o item entra pendente, vai para envio e só então some ou falha.
      setOffline({ items: [pendingDelete({ id, resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt })] });
      const gate = deleteDeferred;
      const outcome = gate ? await gate.promise : 'done';
      if (outcome === 'done') {
        server.expenses = server.expenses.filter(item => item.id !== serverId);
        for (const rows of Object.values(server.monthly ?? {})) {
          const at = rows.findIndex(item => item.id === serverId);
          if (at >= 0) rows.splice(at, 1);
        }
        setOffline({ items: [] });
        return 'done';
      }
      setOffline({
        items: [pendingDelete({
          id,
          resource: resource as 'expense',
          serverId,
          summary: summary as never,
          expectedUpdatedAt,
          status: 'failed',
          attempts: 1,
          errorKind: 'terminal',
          error: failureMessage,
        })],
      });
      return 'failed';
    });
  }

  /** Lançamentos que a tela mandou remover, na ordem (o id que a fila recebeu). */
  function removedIds(): string[] {
    return testState.offline.removeEntry.mock.calls.map(args => args[1] as string);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    testState.accessToken = 'token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    testState.push.mockReset();
    testState.offline.snapshot = { items: [], online: true };
    testState.offline.listeners.clear();
    testState.offline.removeEntry.mockReset();
    testState.offline.retry.mockReset();
    testState.offline.discard.mockReset();
    deleteDeferred = null;
    installServer();
    installQueue();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps the tapped item in place with a Removendo badge and unchanged total until the server confirms', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');

    await pressRemoveAt(root, 0);

    expect(removedIds()).toEqual(['expense-1']);
    expect(testState.offline.removeEntry).toHaveBeenCalledWith('expense', 'expense-1', { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24' }, '2026-12-24T10:00:00Z');
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Removendo…');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });

    // Confirmado: a linha vira espaço inerte "Removido", sem botão acionável, e o total já não a inclui.
    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removido | − R$ 123,45');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    expect(removeButtons(root)).toHaveLength(1);
    expect(removeButtons(root)[0]!.props.disabled).toBe(true);
    expect(testState.alert).not.toHaveBeenCalled();

    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).not.toContain('Removido');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(removeButtons(root)).toHaveLength(1);
    expect(removeButtons(root)[0]!.props.disabled).toBe(false);
  });

  it('restores the item and explains the failure when the server refuses the delete', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    expect(getAllText(root)).toContain('Removendo…');

    await act(async () => {
      deleteDeferred!.resolve('failed');
      await flushMicrotasks();
    });

    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | não sincronizou | − R$ 123,45');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).not.toContain('Removido');
    expect(getAllText(root)).toContain('R$ 133,45');
    expect(removeButtons(root).every(button => button.props.disabled === false)).toBe(true);
    expect(testState.alert).toHaveBeenCalledOnce();
    expect(testState.alert).toHaveBeenCalledWith('Não foi possível remover o lançamento', failureMessage);
  });

  it('sends a single delete request when the person taps Remover twice on the same item', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    const button = removeButtons(root)[0]!;

    await act(async () => {
      button.props.onPress?.();
      button.props.onPress?.();
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).not.toContain('Removendo…');
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('two rapid taps on Remover of the first item send exactly one request and leave the neighbor intact (b14 defect)', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    const first = removeButtons(root)[0]!;
    const second = removeButtons(root)[1]!;

    // O primeiro toque desabilita o Remover de todos os itens e o item tocado não sai do lugar.
    await act(async () => {
      first.props.onPress?.();
      await flushMicrotasks(2);
    });
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(removeButtons(root).every(button => button.props.disabled === true)).toBe(true);

    // O segundo toque chega antes de a fila confirmar. Mesmo invocando os handlers à força
    // (o do item tocado, que já virou linha com selo sem botão, e o do vizinho), nada é emitido.
    await act(async () => {
      first.props.onPress?.();
      second.props.onPress?.();
      removeButtons(root).forEach(button => button.props.onPress?.());
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).not.toContain('Removendo…');
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
  });

  it('four or five quick taps at the same spot emit a single request', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    const tapped = removeButtons(root)[0]!;

    await act(async () => {
      for (let tap = 0; tap < 5; tap += 1) tapped.props.onPress?.();
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).toContain('Removendo…');
    expect(getAllText(root)).toContain('Onibus ficticio');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
  });

  it('rapid taps on different rows while one removal is pending emit a single request', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await act(async () => {
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks(2);
    });
    // Captura os botões ainda visíveis agora (o do item em envio já virou linha com selo sem botão).
    const remaining = removeButtons(root);
    await act(async () => {
      remaining[0]!.props.onPress?.();
      remaining[remaining.length - 1]!.props.onPress?.();
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).toContain('Onibus ficticio');
    // O selo fica só no item tocado, ainda no lugar; o vizinho nunca entrou em remoção.
    expect(getAllText(root).match(/Removendo…/g)).toHaveLength(1);
    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removendo… | − R$ 123,45');
    expect(getAllText(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | − R$ 10,00');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });

    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).not.toContain('Removendo…');
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
  });

  it('releases the lock after the protection window so the next item can be removed normally', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    // Ainda no espaço inerte: o vizinho está desabilitado e um toque à força não dispara remoção.
    expect(getAllText(root)).toContain('Removido');
    await act(async () => {
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    expect(removedIds()).toEqual(['expense-1']);

    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');

    deleteDeferred = createDeferred<'done' | 'failed'>();
    await pressRemoveAt(root, 0);
    expect(removedIds()).toEqual(['expense-1', 'expense-2']);
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('Removendo…');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(getAllText(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | Removido | − R$ 10,00');
    expect(getAllText(root)).toContain('R$ 0,00');
    await settleWindow();
    expect(getAllText(root)).not.toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('keeps the item, the badge and the total coherent when a reload happens while the removal is pending', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    expect(getAllText(root)).toContain('Removendo…');

    const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      refreshControl.props.onRefresh?.();
      await flushMicrotasks();
    });

    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Removendo…');
    expect(getAllText(root)).toContain('R$ 133,45');
    expect(removedIds()).toEqual(['expense-1']);

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    // O espaço inerte continua segurando o lugar mesmo que uma reconsulta traga o servidor sem o item.
    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removido | − R$ 123,45');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');

    await act(async () => {
      refreshControl.props.onRefresh?.();
      await flushMicrotasks();
    });
    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removido | − R$ 123,45');
    expect(getAllText(root)).toContain('R$ 10,00');

    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
  });

  describe('switching months while a removal is pending', () => {
    const current = localMonth();
    const previous = shiftMonth(current, -1);
    const currentRows = [
      { ...firstExpense, transactionDate: `${current}-24` },
      { ...secondExpense, transactionDate: `${current}-23` },
    ];
    const olderRow = { id: 'expense-old', description: 'Padaria do mes anterior', amount: 42, transactionDate: `${previous}-10`, category: 'FOOD' };

    beforeEach(() => {
      server.expenses = [];
      server.monthly = { [current]: [...currentRows], [previous]: [olderRow] };
    });

    function readsSince(count: number) {
      return expenseReads().slice(count).map(([url]) => String(url));
    }

    it('keeps the list and the label on the month now selected after the server confirms, and the old month does not overwrite it', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      expect(getAllText(root)).toContain(formatMonth(current));
      expect(getAllText(root)).toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain(olderRow.description);

      await pressRemoveAt(root, 0);
      expect(getAllText(root)).toContain('Removendo…');
      expect(removedIds()).toEqual(['expense-1']);

      await act(async () => {
        pressedByText(root, '‹').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).toContain(olderRow.description);
      // A lista do mês novo não mostra o lançamento do mês antigo; ele só segue nas Pendências.
      expect(listText(root)).not.toContain('Mercado ficticio');
      expect(listText(root)).not.toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 42,00');
      expect(listText(root)).not.toContain('Removendo…');

      const readsBeforeConfirm = expenseReads().length;
      await act(async () => {
        deleteDeferred!.resolve('done');
        await flushMicrotasks();
      });

      // A confirmação da remoção de dezembro não pode reconsultar nem pintar o mês antigo.
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).not.toContain(formatMonth(current));
      expect(getAllText(root)).toContain(olderRow.description);
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Onibus ficticio');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 42,00');
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(readsSince(readsBeforeConfirm).every(url => url.includes(`from=${previous}-01`))).toBe(true);
      expect(readsSince(readsBeforeConfirm).some(url => url.includes(`from=${current}-01`))).toBe(false);
      expect(testState.alert).not.toHaveBeenCalled();

      // O mês antigo continua navegável e mostra o que restou lá.
      await act(async () => {
        pressedByText(root, '›').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(current));
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 10,00');
      expect(getAllText(root)).not.toContain(olderRow.description);
      // A trava não ficou presa no mês que voltou.
      expect(removeButtons(root)[0]!.props.disabled).toBe(false);
    });

    it('shows the failure notice while the other month is on screen and does not bring the old month list back', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();

      await pressRemoveAt(root, 0);
      await act(async () => {
        pressedByText(root, '‹').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).toContain(olderRow.description);

      const readsBeforeConfirm = expenseReads().length;
      await act(async () => {
        deleteDeferred!.resolve('failed');
        await flushMicrotasks();
      });

      expect(testState.alert).toHaveBeenCalledOnce();
      expect(testState.alert).toHaveBeenCalledWith('Não foi possível remover o lançamento', failureMessage);
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).not.toContain(formatMonth(current));
      expect(getAllText(root)).toContain(olderRow.description);
      expect(listText(root)).not.toContain('Mercado ficticio');
      expect(listText(root)).not.toContain('Onibus ficticio');
      expect(listText(root)).not.toContain('Removendo…');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 42,00');
      expect(readsSince(readsBeforeConfirm).some(url => url.includes(`from=${current}-01`))).toBe(false);

      // Ao voltar para o mês de origem, o lançamento que falhou continua lá, com o selo da fila.
      await act(async () => {
        pressedByText(root, '›').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(current));
      expect(getAllText(root)).toContain('Mercado ficticio');
      expect(getAllText(root)).toContain('não sincronizou');
      expect(getAllText(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 133,45');
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(removeButtons(root).every(button => button.props.disabled === false)).toBe(true);
    });
  });

  describe('burst of taps after the server confirms quickly (b15 D2 defect)', () => {
    const thirdExpense = { id: 'expense-3', description: 'Cafe ficticio', amount: 20, transactionDate: '2026-12-22', category: 'FOOD' };
    // Total dos tres: R$ 153,45. Removido so o primeiro (R$ 123,45), a lista fica com os dois
    // vizinhos e o total em R$ 30,00. No defeito do b15, os toques seguintes levavam tambem
    // os vizinhos e o total caia para R$ 20,00 ou menos.
    beforeEach(() => {
      server.expenses = [firstExpense, secondExpense, thirdExpense];
      deleteDeferred = null;
    });

    it('five taps about 0.5 s apart at the same spot with the server answering in ~100 ms remove exactly one and keep the neighbors', async () => {
      const root = await renderScreen();
      expect(getAllText(root)).toContain('R$ 153,45');
      expect(removeButtons(root)).toHaveLength(3);

      // O servidor confirma em ms (gate nulo). O mesmo ponto da tela é batido 5 vezes a cada 0,5 s.
      // 1º toque: remoção confirmada; a linha vira o espaço inerte "Removido", sem botão.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        removeButtons(root)[0]?.props.onPress?.();
        await flushMicrotasks();
      });
      expect(removedIds()).toEqual(['expense-1']);
      expect(getAllText(root)).toContain('Removido');
      // Sem o espaço inerte, a linha já teria saído e este ponto passaria a ser o "Remover" do
      // vizinho que subiu. O teste força o handler desse vizinho (mais severo que o toque real,
      // que bateria numa linha sem botão): nada pode ser emitido enquanto o espaço estiver lá.
      expect(removeButtons(root)).toHaveLength(2);
      for (let tap = 2; tap <= 5; tap += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
          removeButtons(root)[0]?.props.onPress?.();
          await flushMicrotasks();
        });
        expect(removedIds()).toEqual(['expense-1']);
        expect(getAllText(root)).toContain('Removido');
        expect(getAllText(root)).toContain('Onibus ficticio');
        expect(getAllText(root)).toContain('R$ 30,00');
      }
      expect(testState.alert).not.toHaveBeenCalled();

      await settleWindow();
      expect(removedIds()).toEqual(['expense-1']);
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-2', 'expense-3']);
    });

    it('taps on another row right after the confirmation are ignored during the protection window', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      // A remoção ja foi confirmada e a linha tocada virou espaco inerte; toques em outra linha
      // (a que subiu ou a de baixo) nao podem disparar nada enquanto o espaco estiver la.
      expect(getAllText(root)).toContain('Removido');
      expect(getAllText(root)).not.toContain('Removendo…');

      for (let tap = 0; tap < 3; tap += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(400);
          const buttons = removeButtons(root);
          buttons[0]?.props.onPress?.();
          buttons[buttons.length - 1]?.props.onPress?.();
          await flushMicrotasks();
        });
      }
      expect(removedIds()).toEqual(['expense-1']);
      expect(getAllText(root)).toContain('Removido');

      await settleWindow();
      expect(removedIds()).toEqual(['expense-1']);
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-2', 'expense-3']);
    });

    it('after the window the next item is removable again and a single tap removes only it', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(getAllText(root)).toContain('Removido');
      await settleWindow();

      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(removeButtons(root).every(button => button.props.disabled === false)).toBe(true);
      deleteDeferred = createDeferred<'done' | 'failed'>();
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1', 'expense-2']);
      expect(getAllText(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | Removendo… | − R$ 10,00');
      expect(getAllText(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');

      await act(async () => {
        deleteDeferred!.resolve('done');
        await flushMicrotasks();
      });
      await settleWindow();
      expect(getAllText(root)).not.toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 20,00');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-3']);
    });

    it('keeps the total coherent with what is visible during the window and after it', async () => {
      const root = await renderScreen();
      expect(getAllText(root)).toContain('R$ 153,45');

      await pressRemoveAt(root, 0);
      expect(getAllText(root)).toContain('Removido');
      expect(getAllText(root)).toContain('Mercado ficticio');
      // O item ainda ocupa a linha, mas ja aparece marcado como removido e nao soma no total.
      expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removido | − R$ 123,45');
      expect(getAllText(root)).toContain('R$ 30,00');

      await settleWindow();
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 30,00');
    });

    it('restores the item with a single notice when the server refuses the delete during a burst', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();

      const tapped = removeButtons(root)[0]!;
      await act(async () => {
        tapped.props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain('Removendo…');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        // O ponto do vizinho que subiu (a linha tocada já está sem botão): nada pode sair.
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      expect(removedIds()).toEqual(['expense-1']);

      await act(async () => {
        deleteDeferred!.resolve('failed');
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | não sincronizou | − R$ 123,45');
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 153,45');
      expect(testState.alert).toHaveBeenCalledOnce();
      expect(testState.alert).toHaveBeenCalledWith('Não foi possível remover o lançamento', failureMessage);
      // A linha que falhou não oferece Editar/Remover na lista: as ações ficam nas Pendências.
      expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
      expect(removeButtons(root)).toHaveLength(2);
      expect(removeButtons(root).every(button => button.props.disabled === false)).toBe(true);

      // Restaurado, o item seguinte ja pode ser removido normalmente.
      deleteDeferred = createDeferred<'done' | 'failed'>();
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1', 'expense-2']);
    });

    it('keeps the Removido line in its own position: removing the middle item does not move it to the top', async () => {
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);

      await pressRemoveAt(root, 1);
      expect(removedIds()).toEqual(['expense-2']);

      // Durante a janela: Novo | Meio "Removido" | Velho. A linha confirmada fica entre as vizinhas,
      // esmaecida e sem botao; nao salta para o topo nem empurra as outras.
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).toContain(
        'Mercado ficticio | 24/12/2026 · Alimentação | − R$ 123,45 | Editar | Remover | Onibus ficticio | 23/12/2026 · Transporte | Removido | − R$ 10,00 | Cafe ficticio | 22/12/2026 · Alimentação | − R$ 20,00 | Editar | Remover',
      );
      expect(transactionListText(root)).not.toContain('Removendo…');
      expect(removeButtons(root)).toHaveLength(2);
      expect(removeButtons(root).every(button => button.props.disabled === true)).toBe(true);
      expect(getAllText(root)).toContain('R$ 143,45');

      await settleWindow();
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 143,45');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-1', 'expense-3']);
    });

    it('keeps the Removido line in its own position: removing the last item does not put it above the newest', async () => {
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];

      await pressRemoveAt(root, 2);
      expect(removedIds()).toEqual(['expense-3']);

      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).toContain(
        'Onibus ficticio | 23/12/2026 · Transporte | − R$ 10,00 | Editar | Remover | Cafe ficticio | 22/12/2026 · Alimentação | Removido | − R$ 20,00',
      );
      expect(getAllText(root)).toContain('R$ 133,45');

      await settleWindow();
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio']);
      expect(transactionListText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 133,45');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-1', 'expense-2']);
    });

    it('keeps the Removido line in its own position even when the reload returns before the window ends', async () => {
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];

      await pressRemoveAt(root, 1);
      // A linha ja saiu do servidor; o espaco inerte continua no lugar original.
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | − R$ 123,45 | Editar | Remover | Onibus ficticio | 23/12/2026 · Transporte | Removido | − R$ 10,00 | Cafe ficticio');

      const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
      await act(async () => {
        refreshControl.props.onRefresh?.();
        await flushMicrotasks();
      });
      // A reconsulta traz o servidor sem o item, mas o espaco continua no lugar original ate a janela acabar.
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | − R$ 123,45 | Editar | Remover | Onibus ficticio | 23/12/2026 · Transporte | Removido | − R$ 10,00 | Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 143,45');

      await settleWindow();
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).not.toContain('Removido');
    });

    it('keeps the inert space, the total and the lock when the person pulls to refresh during the window', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(getAllText(root)).toContain('Removido');

      const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
      await act(async () => {
        refreshControl.props.onRefresh?.();
        await flushMicrotasks();
      });

      // A reconsulta traz o servidor sem o item, mas o espaço continua no lugar ate a janela acabar.
      expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removido | − R$ 123,45');
      expect(getAllText(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');
      expect(removeButtons(root).every(button => button.props.disabled === true)).toBe(true);
      await act(async () => {
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      expect(removedIds()).toEqual(['expense-1']);

      await settleWindow();
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 30,00');
      expect(removeButtons(root).every(button => button.props.disabled === false)).toBe(true);
    });

    it('does not leave a stuck badge when the screen is left and mounted again during the window', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(getAllText(root)).toContain('Removido');

      await act(async () => {
        root.unmount();
      });
      roots.splice(roots.indexOf(root), 1);
      // O temporizador da tela antiga nao pode pintar nem lancar aviso depois de desmontada.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
        await flushMicrotasks();
      });

      const again = await renderScreen();
      expect(getAllText(again)).not.toContain('Mercado ficticio');
      expect(getAllText(again)).not.toContain('Removido');
      expect(getAllText(again)).not.toContain('Removendo…');
      expect(getAllText(again)).toContain('Onibus ficticio');
      expect(getAllText(again)).toContain('Cafe ficticio');
      expect(getAllText(again)).toContain('R$ 30,00');
      expect(removeButtons(again)).toHaveLength(2);
      expect(removeButtons(again).every(button => button.props.disabled === false)).toBe(true);
      expect(testState.alert).not.toHaveBeenCalled();
    });
  });

  describe('changing months while a confirmed removal still holds its space', () => {
    const current = localMonth();
    const previous = shiftMonth(current, -1);
    const olderRow = { id: 'expense-old', description: 'Padaria do mes anterior', amount: 42, transactionDate: `${previous}-10`, category: 'FOOD' };

    beforeEach(() => {
      server.expenses = [];
      server.monthly = {
        [current]: [
          { ...firstExpense, transactionDate: `${current}-24` },
          { ...secondExpense, transactionDate: `${current}-23` },
        ],
        [previous]: [olderRow],
      };
    });

    it('shows no Removido from the other month and frees the next month right away', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(getAllText(root)).toContain('Removido');
      expect(getAllText(root)).toContain('R$ 10,00');

      await act(async () => {
        pressedByText(root, '‹').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).toContain(olderRow.description);
      expect(getAllText(root)).toContain('R$ 42,00');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      const olderButtons = removeButtons(root);
      expect(olderButtons).toHaveLength(1);
      expect(olderButtons[0]!.props.disabled).toBe(false);

      // O espaco inerte do mes anterior nao segura a remocao no mes novo.
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1', 'expense-old']);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).toContain('Padaria do mes anterior | 10/11/2026 · Alimentação | Removido | − R$ 42,00');
      expect(getAllText(root)).toContain('R$ 0,00');

      await settleWindow();
      expect(getAllText(root)).not.toContain(olderRow.description);
      expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
    });
  });
});

describe('finances list with the offline queue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    testState.accessToken = 'token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    testState.push.mockReset();
    testState.offline.snapshot = { items: [], online: true };
    testState.offline.listeners.clear();
    testState.offline.removeEntry.mockReset();
    testState.offline.retry.mockReset();
    testState.offline.discard.mockReset();
    testState.offline.resolveConflict.mockReset();
    installServer();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shows the server entries and the month total when there is nothing queued', async () => {
    const root = await renderScreen();
    const text = getAllText(root);
    expect(text).toContain('Mercado ficticio');
    expect(text).toContain('Onibus ficticio');
    expect(text).toContain(money(133.45));
    expect(text).not.toContain('Pendências');
    expect(text).not.toContain('aguardando sincronizar');
  });

  it('queues the removal with the known updatedAt, keeps the row and the total until the queue confirms, then shows the inert Removido in place', async () => {
    testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
      setOffline({ items: [pendingDelete({ id: 'delete:1', resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt })] });
      return 'queued';
    });
    const root = await renderScreen();

    await tap(root, 'Remover Mercado ficticio');
    await act(async () => { await flushMicrotasks(); });

    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();
    expect(testState.offline.removeEntry).toHaveBeenCalledWith(
      'expense',
      'expense-1',
      { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24' },
      '2026-12-24T10:00:00Z',
    );
    let text = getAllText(root);
    // Remoção na fila: a linha continua no lugar com o selo e o total do mês não muda.
    expect(text).toContain('Pendências (1)');
    expect(text).toContain('Remover: Mercado ficticio');
    expect(text).toContain('aguardando sincronizar');
    expect(listText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | aguardando sincronizar | − R$ 123,45');
    expect(listText(root)).toContain('Onibus ficticio');
    expect(text).toContain(money(133.45));
    expect(text).not.toContain('Removido');
    expect(inFlightRemoveBadge(root)).toBeUndefined();
    // Trava global: enquanto a fila segura a remoção, o Remover dos outros fica desligado e
    // mesmo um toque forçado não enfileira outra remoção.
    const neighbor = pressables(root, 'Remover Onibus ficticio')[0]!;
    expect(neighbor.props.disabled).toBe(true);
    await act(async () => {
      neighbor.props.onPress?.();
      await flushMicrotasks();
    });
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();
    expect(testState.alert).not.toHaveBeenCalled();

    // Recarregar do servidor não ressuscita nem duplica, e o total continua o mesmo.
    const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      refreshControl.props.onRefresh?.();
      await flushMicrotasks();
    });
    text = getAllText(root);
    expect(text).toContain(money(133.45));
    expect(listText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | aguardando sincronizar | − R$ 123,45');
    expect(listText(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | − R$ 10,00');
    expect(text.split('Remover: Mercado ficticio').length - 1).toBe(1);

    // O servidor confirma e a remoção some da fila: a linha vira o espaço inerte "Removido" no
    // lugar original, sem botão, e só então o valor sai do total.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    text = getAllText(root);
    expect(text).not.toContain('Pendências');
    expect(text).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removido | − R$ 123,45');
    expect(text).toContain('Onibus ficticio');
    expect(text).toContain(money(10));
    expect(text).not.toContain(money(133.45));
    expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
    expect(pressables(root, 'Remover Onibus ficticio')[0]!.props.disabled).toBe(true);
    await act(async () => {
      pressables(root, 'Remover Onibus ficticio')[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();

    // Passada a janela de 3 s, a linha sai e o vizinho volta a ser removível.
    await settleWindow();
    text = getAllText(root);
    expect(text).not.toContain('Mercado ficticio');
    expect(text).not.toContain('Removido');
    expect(text).toContain('Onibus ficticio');
    expect(text).toContain(money(10));
    expect(pressables(root, 'Remover Onibus ficticio')[0]!.props.disabled).toBe(false);
  });

  it('shows the sending badge while the removal is in flight and keeps the row and the total', async () => {
    setOffline({ items: [pendingDelete({ status: 'sending' })] });
    const root = await renderScreen();
    const text = getAllText(root);
    expect(text).toContain('Pendências (1)');
    expect(text).toContain('enviando');
    expect(text).not.toContain('Tentar de novo');
    expect(text).not.toContain('Descartar');
    expect(text).toContain('Onibus ficticio');
    expect(text).toContain('Mercado ficticio | 24/12/2026 · Alimentação | enviando | − R$ 123,45');
    expect(text).toContain(money(133.45));
    expect(pressables(root, 'Remover Onibus ficticio')[0]!.props.disabled).toBe(true);
  });

  it('calls the queue only once when Remover is tapped twice quickly', async () => {
    let release!: () => void;
    testState.offline.removeEntry.mockImplementation((...args: unknown[]) => new Promise(resolve => {
      const serverId = args[1] as string;
      release = () => {
        setOffline({ items: [pendingDelete({ serverId })] });
        resolve('queued');
      };
    }));
    const root = await renderScreen();
    const button = pressables(root, 'Remover Mercado ficticio')[0]!;

    await act(async () => {
      button.props.onPress?.();
      button.props.onPress?.();
      await flushMicrotasks();
    });
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();
    // Durante o envio: a linha fica no lugar, esmaecida, com o selo "Removendo…" e o total intacto.
    expect(listText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removendo… | − R$ 123,45');
    expect(getAllText(root)).toContain(money(133.45));
    expect(inFlightRemoveBadge(root)).toBe('Removendo…');

    await act(async () => {
      release();
      await flushMicrotasks();
    });
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();
    const text = getAllText(root);
    expect(text).toContain('Pendências (1)');
    expect(listText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | aguardando sincronizar | − R$ 123,45');
    expect(text).toContain(money(133.45));
  });

  it('brings the entry back with a failed badge, alerts once and offers Tentar de novo and Descartar', async () => {
    testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
      setOffline({ items: [pendingDelete({ id: 'delete:9', resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt })] });
      return 'queued';
    });
    const root = await renderScreen();
    await tap(root, 'Remover Mercado ficticio');
    await act(async () => { await flushMicrotasks(); });
    // Ainda na fila: linha e total intactos.
    expect(listText(root)).toContain('aguardando sincronizar');
    expect(getAllText(root)).toContain(money(133.45));

    await act(async () => {
      setOffline({ items: [pendingDelete({ id: 'delete:9', status: 'failed', attempts: 4, error: 'Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.' })] });
      await flushMicrotasks();
    });

    let text = getAllText(root);
    expect(text).toContain('Mercado ficticio');
    expect(text).toContain('não sincronizou');
    expect(text).toContain('Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.');
    expect(text).toContain(money(133.45));
    expect(text).not.toContain('Removido');
    expect(testState.alert).toHaveBeenCalledOnce();
    expect(testState.alert).toHaveBeenCalledWith('Não foi possível remover o lançamento', 'Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.');
    // Na lista, a linha com falha não oferece Editar nem Remover de novo; as ações ficam nas Pendências.
    expect(pressables(root, 'Editar Mercado ficticio')).toHaveLength(0);
    expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
    expect(pressables(root, 'Editar Onibus ficticio')).toHaveLength(1);
    expect(pressables(root, 'Tentar de novo: Remover: Mercado ficticio')).toHaveLength(1);
    expect(pressables(root, 'Descartar: Remover: Mercado ficticio')).toHaveLength(1);

    // Re-render with the same failure does not alert again.
    await act(async () => {
      setOffline({ online: false });
      await flushMicrotasks();
    });
    expect(testState.alert).toHaveBeenCalledOnce();

    await press(root, 'Tentar de novo: Remover: Mercado ficticio');
    expect(testState.offline.retry).toHaveBeenCalledWith('delete:9');

    // Descartar pede confirmação antes de apagar da fila.
    await press(root, 'Descartar: Remover: Mercado ficticio');
    expect(testState.offline.discard).not.toHaveBeenCalled();
    const allText = getAllText(root);
    expect(allText).toContain('Descartar remoção?');
    expect(allText).toContain('O lançamento continua na sua lista e não será removido.');
    const confirm = pressables(root, 'Descartar').filter(node => node.props.accessibilityLabel === 'Descartar');
    expect(confirm).toHaveLength(1);
    await act(async () => {
      confirm[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    expect(testState.offline.discard).toHaveBeenCalledWith('delete:9');

    // Descartada a falha, o lançamento volta ao normal: sem selo, sem espaço inerte, no total.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    text = getAllText(root);
    expect(text).not.toContain('Descartar remoção?');
    expect(testState.offline.discard).toHaveBeenCalledOnce();
    expect(text).toContain('Mercado ficticio | 24/12/2026 · Alimentação | − R$ 123,45');
    expect(text).not.toContain('Removido');
    expect(text).not.toContain('não sincronizou');
    expect(text).toContain(money(133.45));
    expect(pressables(root, 'Remover Mercado ficticio')[0]!.props.disabled).toBe(false);
  });

  it('does not alert again for a failure that was already in the queue when the screen opened', async () => {
    setOffline({ items: [pendingDelete({ status: 'failed', attempts: 4, error: 'O servidor recusou a remoção.' })] });
    const root = await renderScreen();
    await act(async () => { await flushMicrotasks(); });

    const text = getAllText(root);
    expect(text).toContain('Pendências (1)');
    expect(text).toContain('não sincronizou');
    expect(text).toContain('Tentar de novo');
    expect(text).toContain('Descartar');
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('locks every Remover, including local creates, while a removal waits in the queue', async () => {
    setOffline({ items: [pendingDelete({ status: 'pending' }), localCreate()], online: false });
    const root = await renderScreen();
    const buttons = [...pressables(root, 'Remover Onibus ficticio'), ...pressables(root, 'Remover Padaria ficticia')];
    expect(buttons).toHaveLength(2);
    expect(buttons.every(button => button.props.disabled === true)).toBe(true);
    // A linha que já está sendo removida não oferece outro Remover.
    expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
    await act(async () => {
      for (const button of buttons) button.props.onPress?.();
      await flushMicrotasks();
    });
    expect(testState.offline.removeEntry).not.toHaveBeenCalled();
  });

  it('shows a pending local create in the list, with its badge, included in the month total', async () => {
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    const text = getAllText(root);

    expect(text).toContain('Padaria ficticia');
    expect(text).toContain('aguardando sincronizar');
    expect(text).toContain(money(25));
    expect(text).toContain(money(158.45));
    // Item ainda local pode ser editado (a edição fica no próprio item) e removido sem enviar nada.
    expect(pressables(root, 'Editar Padaria ficticia')).toHaveLength(1);
    expect(pressables(root, 'Remover Padaria ficticia')).toHaveLength(1);
    await tap(root, 'Editar Padaria ficticia');
    expect(testState.push).toHaveBeenCalledWith({ pathname: '/transaction-edit', params: { id: 'local:1', kind: 'expense' } });
    expect(text).toContain('Pendências (1)');
    expect(text).toContain('Despesa · R$ 25,00 · ' + `${localMonth()}-24`);
  });

  it('removing a local create cancels it through the queue without any server call and keeps the inert Removido in place for the window', async () => {
    const item = localCreate();
    testState.offline.removeEntry.mockImplementation(async (_resource: string, serverId: string) => {
      setOffline({ items: testState.offline.snapshot.items.filter(entry => entry.id !== serverId) });
      return 'cancelled';
    });
    setOffline({ items: [item] });
    const root = await renderScreen();
    await tap(root, 'Remover Padaria ficticia');
    await act(async () => { await flushMicrotasks(); });

    expect(testState.offline.removeEntry).toHaveBeenCalledWith('expense', 'local:1', { description: 'Padaria ficticia', amount: 25, transactionDate: `${localMonth()}-24` }, undefined);
    let text = getAllText(root);
    // Cancelada na fila: o valor sai do total e a linha vira o espaço inerte "Removido" no lugar.
    expect(listText(root)).toContain('Padaria ficticia');
    expect(listText(root)).toContain('Removido');
    expect(listText(root)).toContain('− R$ 25,00');
    expect(text).toContain(money(133.45));
    expect(text).not.toContain(money(158.45));
    expect(pressables(root, 'Remover Padaria ficticia')).toHaveLength(0);
    // Trava global durante a janela, inclusive para o vizinho.
    expect(pressables(root, 'Remover Mercado ficticio')[0]!.props.disabled).toBe(true);
    const deletes = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE');
    expect(deletes).toHaveLength(0);

    await settleWindow();
    text = getAllText(root);
    expect(text).not.toContain('Padaria ficticia');
    expect(text).not.toContain('Removido');
    expect(text).toContain(money(133.45));
    expect(text).not.toContain('Pendências');
    expect(pressables(root, 'Remover Mercado ficticio')[0]!.props.disabled).toBe(false);
  });

  it('shows a local create of another month only in Pendencias, not in the current list or total', async () => {
    setOffline({
      items: [localCreate({ id: 'local:2', payload: { description: 'Viagem ficticia', amount: 300, transactionDate: `${shiftMonth(localMonth(), 1)}-10`, category: 'LEISURE' } })],
    });
    const root = await renderScreen();
    const text = getAllText(root);

    expect(text).toContain('Pendências (1)');
    expect(text).toContain('Viagem ficticia');
    expect(text).toContain(money(133.45));
    expect(text).not.toContain(money(433.45));
    const listSection = text.split('Lançamentos do mês')[1]!.split('Orçamento mensal')[0]!;
    expect(listSection).not.toContain('Viagem ficticia');
    expect(listSection).not.toContain('Padaria ficticia');
  });

  it('shows a failed local create with its error and without Editar or Remover on the row', async () => {
    setOffline({ items: [localCreate({ status: 'failed', attempts: 4, error: 'O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.', errorKind: 'retryable' })] });
    const root = await renderScreen();
    const text = getAllText(root);

    expect(text).toContain('não sincronizou');
    expect(text).toContain('O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.');
    expect(pressables(root, 'Tentar de novo: Padaria ficticia')).toHaveLength(1);
    expect(pressables(root, 'Descartar: Padaria ficticia')).toHaveLength(1);
    // A criação que falhou continua visível e contada no total até ser descartada ou enviada.
    expect(text).toContain(money(158.45));
    // Nenhum aviso de remoção para falha de criação.
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('does not alert about loading entries when the device is offline', async () => {
    testState.offline.snapshot = { items: [], online: false };
    fetchMock.mockImplementation(async () => { throw new TypeError('Network request failed'); });
    const root = await renderScreen();
    await act(async () => { await flushMicrotasks(); });

    expect(testState.alert).not.toHaveBeenCalled();
    expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
  });

  it('alerts about loading entries when online and the server fails', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const target = String(url);
      if (target.includes('/finance/expenses')) return json({ detail: 'erro' }, 500);
      if (target.includes('/finance/incomes')) return json([]);
      if (target.includes('/finance/budgets')) return json(budget);
      if (target.includes('/finance/goals')) return json([]);
      if (target.includes('/finance/recurring-transactions')) return json([]);
      if (target.includes('/finance/projections/cash-flow')) return json(projection);
      throw new Error('Unexpected request: ' + target);
    });
    await renderScreen();
    await act(async () => { await flushMicrotasks(); });
    expect(testState.alert).toHaveBeenCalledWith('Não foi possível carregar os lançamentos', 'Tente novamente em instantes.');
  });

  describe('edit conflicts', () => {
    const conflict = {
      itemId: 'update:1',
      local: { description: 'Mercado editado no celular', amount: 150, transactionDate: '2026-12-24', category: 'FOOD' },
      server: { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24', category: 'FOOD' },
      serverUpdatedAt: '2026-12-24T12:30:00Z',
    };
    const conflictedEdit: OfflineItem = {
      op: 'update', id: 'update:1', resource: 'expense', serverId: 'expense-1', expectedUpdatedAt: '2026-12-24T10:00:00Z',
      payload: { description: 'Mercado editado no celular', amount: 150, transactionDate: '2026-12-24', category: 'FOOD' },
      status: 'failed', attempts: 1, errorKind: 'conflict', conflict,
      error: 'Este lançamento mudou em outro aparelho. Escolha qual versão manter.', createdAt: '2026-12-24T12:00:00Z',
    };

    it('shows the server version with a conflict badge and no Editar/Remover on the row, keeping the entry in the total', async () => {
      setOffline({ items: [conflictedEdit] });
      const root = await renderScreen();
      const text = getAllText(root);
      const listSection = text.split('Lançamentos do mês')[1]!.split('Orçamento mensal')[0]!;

      expect(text).toContain('Pendências (1)');
      expect(text).toContain('conflito');
      expect(text).toContain('Alteração: Mercado editado no celular');
      expect(listSection).toContain('Mercado ficticio');
      expect(listSection).not.toContain('Mercado editado no celular');
      expect(text).toContain(money(133.45));
      expect(pressables(root, 'Editar Mercado ficticio')).toHaveLength(0);
      expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
      expect(pressables(root, 'Resolver conflito: Alteração: Mercado editado no celular')).toHaveLength(1);
      expect(pressables(root, 'Tentar de novo: Alteração: Mercado editado no celular')).toHaveLength(0);
      // Conflito já existente ao abrir não dispara alerta nem diálogo por cima da lista.
      expect(testState.alert).not.toHaveBeenCalled();
      expect(text).not.toContain('Alteração em conflito');
    });

    it('opens the side-by-side comparison from Pendencias and resolves with the phone version', async () => {
      testState.offline.resolveConflict.mockResolvedValue('sent');
      setOffline({ items: [conflictedEdit] });
      const root = await renderScreen();

      await press(root, 'Resolver conflito: Alteração: Mercado editado no celular');
      let text = getAllText(root);
      expect(text).toContain('Alteração em conflito');
      expect(text).toContain('Neste celular');
      expect(text).toContain('No servidor');
      expect(text).toContain('Mercado editado no celular');
      expect(text).toContain('Mercado ficticio');
      expect(text).toContain(money(150));
      expect(text).toContain(money(123.45));
      expect(pressables(root, 'Manter o do celular')).toHaveLength(1);
      expect(pressables(root, 'Manter os dois')).toHaveLength(1);
      expect(pressables(root, 'Ficar com o do servidor')).toHaveLength(1);

      await press(root, 'Manter o do celular');
      expect(testState.offline.resolveConflict).toHaveBeenCalledWith('update:1', { type: 'use-local' });
      // O item sai das Pendências assim que a fila confirma e a lista recarrega do servidor.
      await act(async () => {
        setOffline({ items: [] });
        await flushMicrotasks();
      });
      text = getAllText(root);
      expect(text).not.toContain('Alteração em conflito');
      expect(text).not.toContain('Pendências');
    });

    it('resolves with the server version or keeping both', async () => {
      testState.offline.resolveConflict.mockResolvedValue('discarded');
      setOffline({ items: [conflictedEdit] });
      const root = await renderScreen();

      await press(root, 'Resolver conflito: Alteração: Mercado editado no celular');
      await press(root, 'Ficar com o do servidor');
      expect(testState.offline.resolveConflict).toHaveBeenLastCalledWith('update:1', { type: 'use-server' });

      await press(root, 'Resolver conflito: Alteração: Mercado editado no celular');
      await press(root, 'Manter os dois');
      expect(testState.offline.resolveConflict).toHaveBeenLastCalledWith('update:1', { type: 'keep-both' });
    });

    it('keeps the comparison open with the error when the choice cannot be applied now', async () => {
      testState.offline.resolveConflict.mockRejectedValue(new Error('Não foi possível salvar agora. Tente novamente.'));
      setOffline({ items: [conflictedEdit] });
      const root = await renderScreen();

      await press(root, 'Resolver conflito: Alteração: Mercado editado no celular');
      await press(root, 'Manter o do celular');
      const text = getAllText(root);
      expect(text).toContain('Alteração em conflito');
      expect(text).toContain('Não foi possível salvar agora. Tente novamente.');
    });

    it('opens the comparison by itself when an edit that was pending becomes a conflict while the screen is open', async () => {
      const pendingEdit: OfflineItem = {
        op: 'update', id: 'update:1', resource: 'expense', serverId: 'expense-1', expectedUpdatedAt: '2026-12-24T10:00:00Z',
        payload: { description: 'Mercado editado no celular', amount: 150, transactionDate: '2026-12-24', category: 'FOOD' },
        status: 'pending', attempts: 0, createdAt: '2026-12-24T12:00:00Z',
      };
      setOffline({ items: [pendingEdit] });
      const root = await renderScreen();
      expect(getAllText(root)).not.toContain('Alteração em conflito');

      await act(async () => {
        setOffline({ items: [conflictedEdit] });
        await flushMicrotasks();
      });
      const text = getAllText(root);
      expect(text).toContain('Alteração em conflito');
      expect(text).toContain('Mercado editado no celular');
      expect(text).toContain('Mercado ficticio');
      // Não usa Alert para conflito.
      expect(testState.alert).not.toHaveBeenCalled();
    });

    it('shows a removal conflict with the two options to remove anyway or keep the server version', async () => {
      const removalConflict: OfflineItem = {
        op: 'delete', id: 'delete:3', resource: 'expense', serverId: 'expense-1', expectedUpdatedAt: '2026-12-24T10:00:00Z',
        summary: { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24' },
        status: 'failed', attempts: 1, errorKind: 'conflict',
        conflict: { itemId: 'delete:3', local: { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24' }, server: { description: 'Mercado do servidor', amount: 200, transactionDate: '2026-12-22', category: 'OTHER' }, serverUpdatedAt: '2026-12-24T13:00:00Z' },
        error: 'Este lançamento mudou em outro aparelho.', createdAt: '2026-12-24T12:00:00Z',
      };
      testState.offline.resolveConflict.mockResolvedValue('sent');
      setOffline({ items: [removalConflict] });
      const root = await renderScreen();

      const text = getAllText(root);
      expect(text).toContain('conflito');
      expect(text).toContain('Remover: Mercado ficticio');
      expect(text).not.toContain('Tentar de novo: Remover: Mercado ficticio');
      expect(text).not.toContain('Descartar: Remover: Mercado ficticio');

      await press(root, 'Resolver conflito: Remover: Mercado ficticio');
      const dialogText = getAllText(root);
      expect(dialogText).toContain('Remoção em conflito');
      expect(dialogText).toContain('Você quer remover');
      expect(dialogText).toContain('No servidor');
      expect(dialogText).toContain('Mercado do servidor');
      expect(dialogText).toContain(money(200));
      expect(pressables(root, 'Remover mesmo assim')).toHaveLength(1);
      expect(pressables(root, 'Manter o do servidor')).toHaveLength(1);
      expect(pressables(root, 'Manter o do celular')).toHaveLength(0);

      await press(root, 'Remover mesmo assim');
      expect(testState.offline.resolveConflict).toHaveBeenCalledWith('delete:3', { type: 'use-local' });
    });

    it('shows a pending edit of a server entry with the new content and the badge, including in the month total', async () => {
      const pendingEdit: OfflineItem = {
        op: 'update', id: 'update:2', resource: 'expense', serverId: 'expense-1', expectedUpdatedAt: '2026-12-24T10:00:00Z',
        payload: { description: 'Mercado corrigido', amount: 200, transactionDate: '2026-12-24', category: 'FOOD' },
        status: 'pending', attempts: 0, createdAt: '2026-12-24T12:00:00Z',
      };
      setOffline({ items: [pendingEdit] });
      const root = await renderScreen();
      const text = getAllText(root);
      const listSection = text.split('Lançamentos do mês')[1]!.split('Orçamento mensal')[0]!;

      expect(text).toContain('Pendências (1)');
      expect(text).toContain('Alteração: Mercado corrigido');
      expect(text).toContain('aguardando sincronizar');
      expect(listSection).toContain('Mercado corrigido');
      expect(listSection).not.toContain('Mercado ficticio');
      expect(text).toContain(money(210));
      expect(pressables(root, 'Editar Mercado corrigido')).toHaveLength(1);
      expect(pressables(root, 'Remover Mercado corrigido')).toHaveLength(1);
    });

    it('offers Descartar for an edit that failed for good, explaining that the server version stays', async () => {
      const failedEdit: OfflineItem = {
        op: 'update', id: 'update:4', resource: 'expense', serverId: 'expense-1', expectedUpdatedAt: '2026-12-24T10:00:00Z',
        payload: { description: 'Mercado recusado', amount: 99, transactionDate: '2026-12-24', category: 'FOOD' },
        status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor recusou a alteração. Toque em Tentar de novo ou Descartar.', createdAt: '2026-12-24T12:00:00Z',
      };
      testState.offline.discard.mockResolvedValue(undefined);
      setOffline({ items: [failedEdit] });
      const root = await renderScreen();

      expect(pressables(root, 'Tentar de novo: Alteração: Mercado recusado')).toHaveLength(1);
      await press(root, 'Descartar: Alteração: Mercado recusado');
      expect(getAllText(root)).toContain('Descartar alteração?');
      expect(getAllText(root)).toContain('A versão do servidor continua valendo e a alteração feita neste celular será perdida.');
      const confirm = pressables(root, 'Descartar').filter(node => node.props.accessibilityLabel === 'Descartar');
      await act(async () => { confirm[0]!.props.onPress?.(); await flushMicrotasks(); });
      expect(testState.offline.discard).toHaveBeenCalledWith('update:4');
    });
  });
});

describe('b16 physical QA findings: month switch with failing load (E2/E4) and unconfirmed delete (D8)', () => {
  const current = localMonth();
  const previous = shiftMonth(current, -1);
  const currentRows = [
    { ...firstExpense, transactionDate: `${current}-24`, description: 'QA B16 Dois' },
    { ...secondExpense, transactionDate: `${current}-23`, description: 'QA B16 Um' },
  ];
  const olderRow = { id: 'expense-oito', description: 'QA B16 Oito', amount: 40, transactionDate: `${previous}-24`, category: 'FOOD' };

  function installMonthlyServer() {
    server.expenses = [];
    server.monthly = { [current]: [...currentRows], [previous]: [olderRow] };
    // Orçamento por mês, como o BFF devolve em GET /finance/budgets?month=: cada mês com o seu gasto.
    server.budgets = {
      [current]: { ...budget, referenceMonth: current, totalPlanned: 500, totalSpent: 133.45, totalRemaining: 366.55, categories: [{ category: 'FOOD', name: 'Alimentação', planned: 500, spent: 133.45, remaining: 366.55, usagePercentage: 26.69 }] },
      [previous]: { ...budget, referenceMonth: previous, totalPlanned: 400, totalSpent: 40, totalRemaining: 360, categories: [{ category: 'FOOD', name: 'Alimentação', planned: 400, spent: 40, remaining: 360, usagePercentage: 10 }] },
    };
  }

  /** Trecho do cartão "Orçamento mensal" (entre o título e a seção seguinte). */
  function budgetText(root: Root): string {
    const text = getAllText(root);
    return text.split('Orçamento mensal')[1]!.split('Metas financeiras')[0]!;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    testState.accessToken = 'token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    testState.push.mockReset();
    testState.offline.snapshot = { items: [], online: true };
    testState.offline.listeners.clear();
    testState.offline.removeEntry.mockReset();
    testState.offline.retry.mockReset();
    testState.offline.discard.mockReset();
    testState.offline.resolveConflict.mockReset();
    installServer();
    installMonthlyServer();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** O mês selecionado na tela e o total mostrados no cabeçalho do hero. */
  function headerOf(root: Root): string {
    const all = getAllText(root);
    const start = all.indexOf('Despesas registradas no mês | ');
    return start < 0 ? '' : all.slice(start, all.indexOf(' | Importar PDF', start));
  }

  it('E2: switching months while the load fails shows the new month label with an error notice, never the previous month rows or total', async () => {
    const root = await renderScreen();
    expect(headerOf(root)).toContain(formatMonth(current));
    expect(listText(root)).toContain('QA B16 Dois');
    expect(headerOf(root)).toContain(money(133.45));

    // A rede cai: as leituras do mês anterior passam a falhar, como no modo avião do QA.
    const baseFetch = fetchMock.getMockImplementation()! as (url: string, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (((init as RequestInit | undefined)?.method ?? 'GET') === 'GET' && String(url).includes('/finance/')) throw new TypeError('Network request failed');
      return baseFetch(url, init);
    });

    await act(async () => {
      pressedByText(root, '‹').props.onPress?.();
      await flushMicrotasks();
    });

    const all = getAllText(root);
    // O rótulo mudou para o mês novo; a lista e o total do mês anterior não estão na tela.
    expect(headerOf(root)).toContain(formatMonth(previous));
    expect(headerOf(root)).toContain('—');
    expect(headerOf(root)).not.toContain(money(133.45));
    expect(all).not.toContain('QA B16 Dois');
    expect(all).not.toContain('QA B16 Um');
    expect(all).not.toContain('QA B16 Oito');
    expect(all).not.toContain('Nenhum lançamento neste mês.');
    expect(listText(root)).toContain('Não foi possível carregar os lançamentos');
    expect(listText(root)).toContain(`A lista e o total de ${formatMonth(previous)} não puderam ser atualizados agora.`);
    expect(testState.alert).toHaveBeenCalledWith('Não foi possível carregar os lançamentos', 'Tente novamente em instantes.');

    // O cartão "Orçamento mensal" também não mostra o gasto do mês anterior (o "terceiro número"
    // do E4): o orçamento de novembro não veio, então é erro claro, não R$ 40,00 nem R$ 0,00.
    expect(budgetText(root)).toContain(`Não foi possível atualizar o orçamento de ${formatMonth(previous)} agora.`);
    expect(budgetText(root)).not.toContain('R$');
    expect(budgetText(root)).not.toContain('Nenhum orçamento definido');
    expect(all).not.toContain('R$ 133,45 gastos de R$ 500,00');

    // Fica assim (não "volta sozinho" para a lista antiga) enquanto a rede não voltar.
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await flushMicrotasks(); });
    expect(getAllText(root)).not.toContain('QA B16 Oito');
    expect(headerOf(root)).not.toContain(money(133.45));
    expect(budgetText(root)).not.toContain('R$');

    // "Tentar de novo" com a rede de volta carrega o mês novo: aí sim lista, total e orçamento dele.
    fetchMock.mockImplementation(baseFetch);
    await press(root, 'Tentar carregar os lançamentos de novo');
    const after = getAllText(root);
    expect(headerOf(root)).toContain(formatMonth(previous));
    expect(headerOf(root)).toContain(money(40));
    expect(listText(root)).toContain('QA B16 Oito');
    expect(listText(root)).not.toContain('Não foi possível carregar os lançamentos');
    expect(after).not.toContain('QA B16 Dois');
    expect(budgetText(root)).toContain('R$ 40,00 gastos de R$ 400,00');
    expect(budgetText(root)).not.toContain('R$ 133,45');
  });

  it('E2/E4: when only the budget read fails after a month switch, the card reports the error instead of the previous month spending', async () => {
    const root = await renderScreen();
    expect(budgetText(root)).toContain('R$ 133,45 gastos de R$ 500,00');
    const baseFetch = fetchMock.getMockImplementation()! as (url: string, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (((init as RequestInit | undefined)?.method ?? 'GET') === 'GET' && String(url).includes('/finance/budgets')) throw new TypeError('Network request failed');
      return baseFetch(url, init);
    });
    await act(async () => {
      pressedByText(root, '‹').props.onPress?.();
      await flushMicrotasks();
    });
    // Lista e total do mês novo vieram; o orçamento não. O cartão não empresta o de dezembro nem finge "nenhum".
    expect(headerOf(root)).toContain(formatMonth(previous));
    expect(headerOf(root)).toContain(money(40));
    expect(listText(root)).toContain('QA B16 Oito');
    expect(budgetText(root)).toContain(`Não foi possível atualizar o orçamento de ${formatMonth(previous)} agora.`);
    expect(budgetText(root)).not.toContain('R$ 133,45');
    expect(budgetText(root)).not.toContain('R$ 40,00 gastos de R$ 400,00');
    expect(budgetText(root)).not.toContain('Nenhum orçamento definido');
  });

  it('E2/E4 variant: a month with nothing to show after a failing load never borrows the other month list', async () => {
    const root = await renderScreen();
    const baseFetch = fetchMock.getMockImplementation()! as (url: string, init?: RequestInit) => Promise<Response>;
    // O mês anterior não tem lançamentos (lista vazia legítima); o mês novo falha.
    server.monthly = { [current]: [...currentRows], [previous]: [] };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (((init as RequestInit | undefined)?.method ?? 'GET') === 'GET' && String(url).includes('/finance/expenses')) throw new TypeError('Network request failed');
      return baseFetch(url, init);
    });
    await act(async () => {
      pressedByText(root, '‹').props.onPress?.();
      await flushMicrotasks();
    });
    expect(headerOf(root)).toContain(formatMonth(previous));
    expect(listText(root)).toContain('Não foi possível carregar os lançamentos');
    expect(listText(root)).not.toContain('QA B16 Dois');
    expect(listText(root)).not.toContain('Nenhum lançamento neste mês.');
    expect(headerOf(root)).not.toContain(money(133.45));

    // Trocou para o mês seguinte enquanto o novo ainda não chegou: indicador de carga, não "nenhum".
    fetchMock.mockImplementation(baseFetch);
    await act(async () => {
      pressedByText(root, '›').props.onPress?.();
      await flushMicrotasks();
    });
    expect(headerOf(root)).toContain(formatMonth(current));
    expect(listText(root)).toContain('QA B16 Dois');
    expect(headerOf(root)).toContain(money(133.45));
  });

  const unconfirmed = (overrides: Partial<Extract<OfflineItem, { op: 'delete' }>> = {}): OfflineItem => pendingDelete({
    id: 'delete:lost',
    serverId: 'expense-2',
    summary: { description: 'QA B16 Um', amount: 10, transactionDate: `${current}-23` },
    status: 'failed',
    attempts: 4,
    errorKind: 'retryable',
    error: 'Não foi possível confirmar se o lançamento foi removido. Verifique a sua conexão: assim que o servidor responder, a lista é atualizada sozinha.',
    ...overrides,
  });
  /** Fluxo real da tela: a remoção entra na fila (para ou enviando) e só depois termina sem confirmação. */
  async function queueThenLoseResponse(overrides: Partial<Extract<OfflineItem, { op: 'delete' }>> = {}) {
    await act(async () => {
      setOffline({ items: [unconfirmed({ status: 'pending', attempts: 0, error: undefined, errorKind: undefined })] });
      await flushMicrotasks();
    });
    await act(async () => {
      setOffline({ items: [unconfirmed(overrides)] });
      await flushMicrotasks();
    });
  }

  it('D8: a delete whose response was lost does not claim the entry is still in the list; when the queue confirms it is gone, the row leaves list and total', async () => {
    const root = await renderScreen();
    expect(getAllText(root)).toContain('QA B16 Um');
    expect(getAllText(root)).toContain(money(133.45));

    // A fila terminou as tentativas sem confirmação: o servidor pode ter apagado, a resposta se perdeu.
    await queueThenLoseResponse();

    const text = getAllText(root);
    expect(testState.alert).toHaveBeenCalledOnce();
    const [title, message] = testState.alert.mock.calls[0] as [string, string];
    expect(title).toBe('Não foi possível remover o lançamento');
    expect(message).toBe('Não foi possível confirmar se o lançamento foi removido. Verifique a sua conexão: assim que o servidor responder, a lista é atualizada sozinha.');
    expect(message).not.toContain('continua na sua lista');
    // Selo e Pendências usam o mesmo texto honesto.
    expect(text).toContain('não sincronizou');
    expect(text).toContain('Não foi possível confirmar se o lançamento foi removido.');
    expect(text).not.toContain('O lançamento continua na sua lista');

    // Reconsulta: o servidor já não tem o item (o DELETE chegou e a resposta não). A fila confirma a
    // remoção removendo o item; a tela relê o mês e a linha some, com o total só com o que restou.
    server.expenses = server.expenses.filter(item => item.id !== 'expense-2');
    server.monthly = { [current]: currentRows.filter(item => item.id !== 'expense-2'), [previous]: [olderRow] };
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    const after = getAllText(root);
    expect(after).not.toContain('QA B16 Um');
    expect(after).not.toContain('não sincronizou');
    expect(after).not.toContain('Pendências');
    expect(headerOf(root)).toContain(money(123.45));
    expect(headerOf(root)).not.toContain(money(133.45));
    expect(listText(root)).not.toContain('QA B16 Um');
    // Não foi um "Removido" de 3 s: a remoção foi confirmada pela reconsulta, não por um toque agora.
    expect(after).not.toContain('Removido');
    expect(after).toContain('QA B16 Dois');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flushMicrotasks(); });
    expect(getAllText(root)).not.toContain('QA B16 Um');
    expect(getAllText(root)).toContain('QA B16 Dois');
  });

  it('D8: when the server still has the entry, it stays listed and counted with the honest badge', async () => {
    const root = await renderScreen();
    await queueThenLoseResponse();
    expect(listText(root)).toContain('QA B16 Um | 23/12/2026 · Transporte | não sincronizou | − R$ 10,00');
    expect(headerOf(root)).toContain(money(133.45));
    // Nada de "Removido" nem de total descontado: o item continua no servidor e na lista.
    expect(getAllText(root)).not.toContain('Removido');
    // Pendências com Tentar de novo / Descartar.
    expect(pressables(root, 'Tentar de novo: Remover: QA B16 Um')).toHaveLength(1);
    // Reconsulta que acha o item (a fila segue com ele): a lista continua coerente com o servidor.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flushMicrotasks(); });
    expect(listText(root)).toContain('QA B16 Um | 23/12/2026 · Transporte | não sincronizou | − R$ 10,00');
    expect(headerOf(root)).toContain(money(133.45));
    // Descartar uma remoção sem confirmação não afirma que o lançamento continua na lista.
    await press(root, 'Descartar: Remover: QA B16 Um');
    expect(getAllText(root)).toContain('A remoção deixa de ser tentada. Se o lançamento ainda existir no servidor, ele continua na sua lista.');
    expect(getAllText(root)).not.toContain('O lançamento continua na sua lista e não será removido.');
  });
});
