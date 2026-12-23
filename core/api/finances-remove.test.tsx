import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import FinancesScreen from '@/app/(tabs)/finances';
import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  accessToken: 'token' as string | null,
  refresh: vi.fn(),
  alert: vi.fn(),
  push: vi.fn(),
}));

const authorizedRequest = (operation: (token: string) => Promise<unknown>, options?: { replayOnUnauthorized?: boolean }) =>
  withAuthorizedAccessToken(testState.accessToken, testState.refresh, operation, options);

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: testState.alert },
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
    .join(' | ');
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

const firstExpense = { id: 'expense-1', description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24', category: 'FOOD' };
const secondExpense = { id: 'expense-2', description: 'Onibus ficticio', amount: 10, transactionDate: '2026-12-23', category: 'TRANSPORT' };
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

type Server = { expenses: Array<typeof firstExpense>; deleteGate: ReturnType<typeof createDeferred<Response>> | null };

let server: Server;
let fetchMock: ReturnType<typeof vi.fn>;

function installServer() {
  server = { expenses: [firstExpense, secondExpense], deleteGate: null };
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'DELETE') {
      const gate = server.deleteGate;
      const response = gate ? await gate.promise : new Response(null, { status: 204 });
      if (response.ok) server.expenses = server.expenses.filter(item => !String(url).endsWith(item.id));
      return response;
    }
    if (String(url).includes('/finance/expenses')) return json(server.expenses);
    if (String(url).includes('/finance/incomes')) return json([]);
    if (String(url).includes('/finance/budgets')) return json(budget);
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

async function pressRemoveAt(root: Root, index: number) {
  const button = removeButtons(root)[index]!;
  await act(async () => {
    button.props.onPress?.();
    await flushMicrotasks();
  });
}

describe('removing a transaction from the finances list', () => {
  beforeEach(() => {
    testState.accessToken = 'token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    installServer();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.unstubAllGlobals();
  });

  it('hides the item immediately, sends only one delete request and keeps the confirmed result', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');

    await pressRemoveAt(root, 0);

    expect(deletes()).toHaveLength(1);
    expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-1');
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });

    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(testState.alert).not.toHaveBeenCalled();
    expect(expenseReads().length).toBeGreaterThanOrEqual(2);
  });

  it('restores the item and explains the failure when the server refuses the delete', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    expect(getAllText(root)).not.toContain('Mercado ficticio');

    await act(async () => {
      server.deleteGate!.resolve(json({ detail: 'erro' }, 500));
      await flushMicrotasks();
    });

    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(testState.alert).toHaveBeenCalledOnce();
    expect(testState.alert).toHaveBeenCalledWith(
      'Não foi possível remover o lançamento',
      'O lançamento continua na sua lista. Verifique a conexão e tente novamente.',
    );
  });

  it('sends a single delete request when the person taps Remover twice on the same item', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();
    const button = removeButtons(root)[0]!;

    await act(async () => {
      button.props.onPress?.();
      button.props.onPress?.();
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('clears the optimistic hide when a reload brings the item back from the server', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    expect(getAllText(root)).not.toContain('Mercado ficticio');

    const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      refreshControl.props.onRefresh?.();
      await flushMicrotasks();
    });

    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(deletes()).toHaveLength(1);

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });
    expect(getAllText(root)).not.toContain('Mercado ficticio');
  });
});
