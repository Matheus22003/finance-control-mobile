import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import FinancesScreen from '@/app/(tabs)/finances';
import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';
import { formatMonth, localMonth, shiftMonth } from '@/core/finance/month';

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

type LedgerRow = typeof firstExpense;
type Server = {
  expenses: LedgerRow[];
  /** Quando definido, o GET de despesas devolve só as linhas do mês pedido em `from`. */
  monthly: Record<string, LedgerRow[]> | null;
  deleteGate: ReturnType<typeof createDeferred<Response>> | null;
};

let server: Server;
let fetchMock: ReturnType<typeof vi.fn>;

function rowIdFromUrl(url: string) {
  return String(url).split('/').pop()!;
}

function installServer() {
  server = { expenses: [firstExpense, secondExpense], monthly: null, deleteGate: null };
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

describe('removing a transaction from the finances list', () => {
  beforeEach(() => {
    vi.useFakeTimers();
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
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps the tapped item in place with a Removendo badge and unchanged total until the server confirms', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');

    await pressRemoveAt(root, 0);

    expect(deletes()).toHaveLength(1);
    expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-1');
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Removendo…');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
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
    expect(expenseReads().length).toBeGreaterThanOrEqual(2);

    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).not.toContain('Removido');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(removeButtons(root)).toHaveLength(1);
    expect(removeButtons(root)[0]!.props.disabled).toBe(false);
  });

  it('restores the item and explains the failure when the server refuses the delete', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    expect(getAllText(root)).toContain('Removendo…');

    await act(async () => {
      server.deleteGate!.resolve(json({ detail: 'erro' }, 500));
      await flushMicrotasks();
    });

    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).toContain('R$ 133,45');
    expect(removeButtons(root).every(button => button.props.disabled === false)).toBe(true);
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
    expect(getAllText(root)).not.toContain('Removendo…');
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('two rapid taps on Remover of the first item send exactly one DELETE and leave the neighbor intact (b14 defect)', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();
    const [first, second] = removeButtons(root);

    // O primeiro toque desabilita o Remover de todos os itens e o item tocado não sai do lugar.
    await act(async () => {
      first!.props.onPress?.();
      await flushMicrotasks(2);
    });
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(removeButtons(root).every(button => button.props.disabled === true)).toBe(true);

    // O segundo toque chega antes de o servidor responder. Mesmo invocando o handler à força
    // (como o toque que cairia na linha vizinha), nada é emitido e o vizinho não é tocado.
    await act(async () => {
      removeButtons(root)[0]!.props.onPress?.();
      removeButtons(root)[1]!.props.onPress?.();
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);
    expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-1');
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);
    expect(getAllText(root)).not.toContain('Removendo…');
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
  });

  it('four or five quick taps at the same spot emit a single DELETE', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();
    const tapped = removeButtons(root)[0]!;

    await act(async () => {
      for (let tap = 0; tap < 5; tap += 1) tapped.props.onPress?.();
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);
    expect(getAllText(root)).toContain('Removendo…');
    expect(getAllText(root)).toContain('Onibus ficticio');

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
  });

  it('rapid taps on different rows while one removal is pending emit a single DELETE', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();

    await act(async () => {
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks(2);
    });
    await act(async () => {
      removeButtons(root)[1]!.props.onPress?.();
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);
    expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-1');
    expect(getAllText(root)).toContain('Onibus ficticio');
    // O selo fica só no item tocado, ainda no lugar; o vizinho nunca entrou em remoção.
    expect(getAllText(root).match(/Removendo…/g)).toHaveLength(1);
    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removendo… | − R$ 123,45');
    expect(getAllText(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | − R$ 10,00');

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });

    expect(deletes()).toHaveLength(1);
    expect(getAllText(root)).not.toContain('Removendo…');
    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
  });

  it('releases the lock after the protection window so the next item can be removed normally', async () => {
    server.deleteGate = createDeferred<Response>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });
    // Ainda no espaço inerte: o vizinho está desabilitado e um toque à força não dispara DELETE.
    expect(getAllText(root)).toContain('Removido');
    await act(async () => {
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    expect(deletes()).toHaveLength(1);

    await settleWindow();
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');

    server.deleteGate = createDeferred<Response>();
    await pressRemoveAt(root, 0);
    expect(deletes()).toHaveLength(2);
    expect(String(deletes()[1]![0])).toContain('/api/v1/finance/expenses/expense-2');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('Removendo…');

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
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
    server.deleteGate = createDeferred<Response>();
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
    expect(deletes()).toHaveLength(1);

    await act(async () => {
      server.deleteGate!.resolve(new Response(null, { status: 204 }));
      await flushMicrotasks();
    });
    // A reconsulta já não traz o item, mas o espaço inerte continua segurando o lugar.
    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | Removido | − R$ 123,45');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).toContain('Onibus ficticio');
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
      server.deleteGate = createDeferred<Response>();
      const root = await renderScreen();
      expect(getAllText(root)).toContain(formatMonth(current));
      expect(getAllText(root)).toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain(olderRow.description);

      await pressRemoveAt(root, 0);
      expect(getAllText(root)).toContain('Removendo…');
      expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-1');

      await act(async () => {
        pressedByText(root, '‹').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).toContain(olderRow.description);
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 42,00');
      expect(getAllText(root)).not.toContain('Removendo…');

      const readsBeforeConfirm = expenseReads().length;
      await act(async () => {
        server.deleteGate!.resolve(new Response(null, { status: 204 }));
        await flushMicrotasks();
      });

      // A confirmação da remoção de dezembro não pode reconsultar nem pintar o mês antigo.
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).not.toContain(formatMonth(current));
      expect(getAllText(root)).toContain(olderRow.description);
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Onibus ficticio');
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
    });

    it('shows the failure notice while the other month is on screen and does not bring the old month list back', async () => {
      server.deleteGate = createDeferred<Response>();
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
        server.deleteGate!.resolve(json({ detail: 'erro' }, 500));
        await flushMicrotasks();
      });

      expect(testState.alert).toHaveBeenCalledOnce();
      expect(testState.alert).toHaveBeenCalledWith(
        'Não foi possível remover o lançamento',
        'O lançamento continua na sua lista. Verifique a conexão e tente novamente.',
      );
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).not.toContain(formatMonth(current));
      expect(getAllText(root)).toContain(olderRow.description);
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 42,00');
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(readsSince(readsBeforeConfirm).some(url => url.includes(`from=${current}-01`))).toBe(false);

      // Ao voltar para o mês de origem, o lançamento que falhou continua lá e voltou a ser removível.
      await act(async () => {
        pressedByText(root, '›').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(current));
      expect(getAllText(root)).toContain('Mercado ficticio');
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
      server.deleteGate = null;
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
      expect(deletes()).toHaveLength(1);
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
        expect(deletes()).toHaveLength(1);
        expect(getAllText(root)).toContain('Removido');
        expect(getAllText(root)).toContain('Onibus ficticio');
        expect(getAllText(root)).toContain('R$ 30,00');
      }
      expect(testState.alert).not.toHaveBeenCalled();

      await settleWindow();
      expect(deletes()).toHaveLength(1);
      expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-1');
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
      // O DELETE ja foi confirmado e a linha tocada virou espaco inerte; toques em outra linha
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
      expect(deletes()).toHaveLength(1);
      expect(getAllText(root)).toContain('Removido');

      await settleWindow();
      expect(deletes()).toHaveLength(1);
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
      server.deleteGate = createDeferred<Response>();
      await pressRemoveAt(root, 0);
      expect(deletes()).toHaveLength(2);
      expect(String(deletes()[1]![0])).toContain('/api/v1/finance/expenses/expense-2');
      expect(getAllText(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | Removendo… | − R$ 10,00');
      expect(getAllText(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');

      await act(async () => {
        server.deleteGate!.resolve(new Response(null, { status: 204 }));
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
      server.deleteGate = createDeferred<Response>();
      const root = await renderScreen();

      const tapped = removeButtons(root)[0]!;
      await act(async () => {
        tapped.props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain('Removendo…');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        removeButtons(root)[1]!.props.onPress?.();
        await flushMicrotasks();
      });
      expect(deletes()).toHaveLength(1);

      await act(async () => {
        server.deleteGate!.resolve(json({ detail: 'erro' }, 500));
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | − R$ 123,45');
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 153,45');
      expect(testState.alert).toHaveBeenCalledOnce();
      expect(removeButtons(root)).toHaveLength(3);
      expect(removeButtons(root).every(button => button.props.disabled === false)).toBe(true);

      // Restaurado, o item seguinte ja pode ser removido normalmente.
      await pressRemoveAt(root, 1);
      expect(deletes()).toHaveLength(2);
      expect(String(deletes()[1]![0])).toContain('/api/v1/finance/expenses/expense-2');
    });

    it('keeps the Removido line in its own position: removing the middle item does not move it to the top', async () => {
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);

      await pressRemoveAt(root, 1);
      expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-2');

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
      expect(String(deletes()[0]![0])).toContain('/api/v1/finance/expenses/expense-3');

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
      // A reconsulta pos-204 ja voltou sem o item; o espaco inerte continua no lugar original.
      expect(expenseReads().length).toBeGreaterThanOrEqual(2);
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | − R$ 123,45 | Editar | Remover | Onibus ficticio | 23/12/2026 · Transporte | Removido | − R$ 10,00 | Cafe ficticio');

      const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
      await act(async () => {
        refreshControl.props.onRefresh?.();
        await flushMicrotasks();
      });
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio']);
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
      expect(deletes()).toHaveLength(1);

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
      expect(deletes()).toHaveLength(2);
      expect(String(deletes()[1]![0])).toContain('/api/v1/finance/expenses/expense-old');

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
