import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import FinancesScreen from '@/app/(tabs)/finances';
import { NoticeProvider } from '@/components/DiscreetNotice';
import { SafeAreaProvider } from '@/core/ui/safe-area-test-double';
import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';
import { localMonth } from '@/core/finance/month';
import type { OfflineItem } from '@/core/offline/types';
import { PENDING_CARD_DELAY_MS, PENDING_CARD_MIN_VISIBLE_MS } from '@/core/offline/pendencias';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/**
 * Rodada P2 de estilo/animação, itens de tela (UX-002 e UX-006).
 *
 * UX-002 — depois de Salvar e durante a drenagem da fila a lista e o total não podem desaparecer
 * nem piscar: enquanto a resposta não chega fica a versão anterior (indicador de carga, total "—",
 * nunca R$ 0,00 nem "Nenhum lançamento"); a linha confirmada pela fila fica na lista, sem selo,
 * até a releitura do mês trazer a versão do servidor, contada uma única vez.
 *
 * UX-006 — o cartão de Pendências não aparece num envio online que está a correr bem; aparece na
 * hora quando falha e passado o limite declarado (`PENDING_CARD_DELAY_MS`) quando demora. O caso
 * de 1,6 s (aparece e confirma) cumpre a permanência mínima e some sem deixar resto. Offline é
 * como sempre foi.
 */

type OfflineSnapshot = { items: OfflineItem[]; online: boolean; offline?: boolean };

const testState = vi.hoisted(() => ({
  accessToken: 'token' as string | null,
  refresh: vi.fn(),
  push: vi.fn(),
  offline: {
    snapshot: { items: [], online: true, offline: false } as OfflineSnapshot,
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
    Alert: { alert: vi.fn() },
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
        // Como o contexto real: `offline` só é verdadeiro depois de uma verificação falhada.
        offline: snapshot.offline === true,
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
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}

function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true })
    .map(getTextContent)
    .join(' | ')
    .replace(/\u00a0/g, ' ');
}

/** Texto do cartão da lista de lançamentos (do título até à seção seguinte; Pendências vem antes). */
function listText(root: Root): string {
  const text = getAllText(root).split('Lançamentos do mês')[1];
  if (text === undefined) return '';
  const cut = text.search(/ \| Orçamento mensal/);
  return cut < 0 ? text : text.slice(0, cut);
}

function pendenciasText(root: Root): string {
  const text = getAllText(root);
  const start = text.indexOf('Pendências (');
  if (start < 0) return '';
  const end = text.indexOf(' | Lançamentos do mês', start);
  return text.slice(start, end < 0 ? undefined : end);
}

/** Diálogo de aviso do design system aberto (Modal visível com o botão Entendi), ou null. */
function noticeModal(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true && getTextContent(instance).includes('Entendi'), { includeSelf: true })[0] ?? null;
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const money = (value: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value).replace(/\u00a0/g, ' ');

const firstExpense = { id: 'expense-1', description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24', category: 'FOOD', updatedAt: '2026-12-24T10:00:00Z' };
const budget = { referenceMonth: '2026-12', totalPlanned: 500, totalSpent: 123.45, totalRemaining: 376.55, categories: [] };
const projection = {
  referenceDate: '2026-12-23', months: 6, currentRecordedBalance: 0, totalProjectedIncome: 0,
  totalProjectedExpenses: 0, projectedCumulativeBalance: 0, items: [],
};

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

/** GETs de lançamentos com portão: cada chamada espera na fila para o teste escolher quando responde. */
type Gate = { promise: Promise<{ rows: unknown[] } | { fail: true }> };
const fetchState = vi.hoisted(() => ({
  gates: [] as Gate[],
  /** Linhas que o GET de despesas devolve agora (o "servidor" do teste). */
  expenses: [] as Array<Record<string, unknown>>,
}));

/** Portão de leitura: o teste decide quando (e com que resposta) o GET de lançamentos termina. */
function gate() {
  const deferred = createDeferred<{ rows: unknown[] } | { fail: true }>();
  return { deferred, gate: { promise: deferred.promise } };
}

function installServer() {
  fetchState.gates = [];
  fetchState.expenses = [firstExpense];
  const fetchMock = vi.fn(async (url: string) => {
    const target = String(url);
    if (target.includes('/finance/expenses')) {
      const pending = fetchState.gates.shift() ?? null;
      if (!pending) return json(fetchState.expenses);
      const outcome = await pending.promise;
      if ('fail' in outcome) throw new TypeError('Network request failed');
      return json(outcome.rows);
    }
    if (target.includes('/finance/incomes')) return json([]);
    if (target.includes('/finance/budgets')) return json(budget);
    if (target.includes('/finance/goals')) return json([]);
    if (target.includes('/finance/recurring-transactions')) return json([]);
    if (target.includes('/finance/projections/cash-flow')) return json(projection);
    throw new Error('Unexpected request: ' + target);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<SafeAreaProvider><NoticeProvider><FinancesScreen /></NoticeProvider></SafeAreaProvider>);
    await flushMicrotasks();
  });
  roots.push(root);
  return root;
}

async function pullToRefresh(root: Root) {
  const control = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
  await act(async () => {
    control.props.onRefresh?.();
    await flushMicrotasks();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  testState.accessToken = 'token';
  testState.push.mockReset();
  testState.offline.snapshot = { items: [], online: true, offline: false };
  testState.offline.listeners.clear();
  testState.offline.removeEntry.mockReset();
  testState.offline.retry.mockReset();
  testState.offline.discard.mockReset();
  installServer();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount(); });
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('UX-002: a lista e o total não piscam enquanto a resposta não chega', () => {
  it('on the first load of the month it shows the loading state and "—", never R$ 0,00 or a false empty month', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    const root = await renderScreen();

    // A leitura ainda está em voo: o mês não está pronto. Nada de R$ 0,00, "Nenhum lançamento"
    // nem "Nenhum orçamento definido" — a tela diz que está a carregar.
    let text = getAllText(root);
    expect(text).toContain('Despesas registradas no mês | —');
    expect(text).not.toContain('Despesas registradas no mês | R$ 0,00');
    expect(text).not.toContain('Nenhum lançamento neste mês.');
    expect(text).not.toContain('Nenhum orçamento definido');
    expect(text).toContain('Carregando orçamento do mês…');
    expect(root.container.queryAll(instance => instance.type === 'ActivityIndicator', { includeSelf: true }).length).toBeGreaterThan(0);
    expect(listText(root)).not.toContain('Mercado ficticio');

    // A resposta chega: lista, total e cartão do orçamento do mês, na mesma tela, sem passar por zero.
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    text = getAllText(root);
    expect(text).toContain('Despesas registradas no mês | R$ 123,45');
    expect(listText(root)).toContain('Mercado ficticio');
    expect(text).toContain('R$ 123,45 gastos de R$ 500,00');
  });

  it('keeps the confirmed local create in the list, without a badge and counted once, until the month reread brings the server version', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();

    // A leitura ainda não chegou: mesmo com a fila a ter itens, a lista não inventa o mês.
    expect(getAllText(root)).toContain('Despesas registradas no mês | —');
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });

    // As duas linhas na lista, a local com o selo da fila, total com as duas.
    let text = getAllText(root);
    expect(listText(root)).toContain('Padaria ficticia');
    expect(listText(root)).toContain('aguardando sincronizar');
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');

    // A fila confirma (o item sai da fila) antes de a releitura do mês chegar: a linha continua na
    // lista, sem selo, e o total não muda. Nada de sumir, nada de R$ 0,00, nada de contar duas vezes.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    text = getAllText(root);
    expect(listText(root)).toContain('Padaria ficticia');
    expect(listText(root)).not.toContain('aguardando sincronizar');
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
    expect(text.split('Padaria ficticia').length - 1).toBe(1);
    expect(text).toContain('R$ 123,45 gastos de R$ 500,00');

    // A releitura do mês, começada depois da confirmação, traz a versão do servidor: a linha em
    // espera sai junto com a troca da lista e a do servidor assume, uma vez só.
    const reread = gate();
    fetchState.gates.push(reread.gate);
    const control = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      control.props.onRefresh?.();
      await flushMicrotasks();
    });
    expect(listText(root)).toContain('Padaria ficticia');
    await act(async () => {
      reread.deferred.resolve({ rows: [firstExpense, { id: 'expense-9', description: 'Padaria ficticia', amount: 25, transactionDate: `${localMonth()}-24`, category: 'FOOD', updatedAt: `${localMonth()}-24T10:00:05Z` }] });
      await flushMicrotasks();
    });
    text = getAllText(root);
    expect(text.split('Padaria ficticia').length - 1).toBe(1);
    expect(listText(root)).not.toContain('aguardando sincronizar');
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
  });

  it('does not let a reread that was already in flight before the confirmation erase the waiting row', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    expect(listText(root)).toContain('Padaria ficticia');

    // Releitura pedida agora (resposta velha, sem o lançamento novo) e a confirmação chega antes
    // de ela responder: a resposta não pode apagar a linha em espera nem contar dois instantes.
    const reread = gate();
    fetchState.gates.push(reread.gate);
    const control = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      control.props.onRefresh?.();
      await flushMicrotasks();
    });
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    await act(async () => {
      reread.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    const text = getAllText(root);
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
    expect(text.split('Padaria ficticia').length - 1).toBe(1);
    expect(listText(root)).not.toContain('aguardando sincronizar');
  });

  it('does not double the row when the in-flight reread already brings the created entry (POST reached the server before the GET)', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    expect(listText(root)).toContain('Padaria ficticia');

    // Leitura pedida (a tela pode estar a ir para /create) e a fila confirma antes de ela responder.
    const reread = gate();
    fetchState.gates.push(reread.gate);
    const control = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      control.props.onRefresh?.();
      await flushMicrotasks();
    });
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    // A resposta já traz o lançamento criado (o POST chegou ao servidor antes do GET): a linha em
    // espera sai no mesmo quadro, senão apareceriam duas linhas e o total somaria duas vezes.
    await act(async () => {
      reread.deferred.resolve({ rows: [firstExpense, { id: 'expense-9', description: 'Padaria ficticia', amount: 25, transactionDate: `${localMonth()}-24`, category: 'FOOD', updatedAt: `${localMonth()}-24T10:00:05Z` }] });
      await flushMicrotasks();
    });
    const text = getAllText(root);
    expect(text.split('Padaria ficticia').length - 1).toBe(1);
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
    expect(listText(root)).not.toContain('aguardando sincronizar');
  });

  it('a cancelled local create (removed on purpose) leaves no ghost row behind', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    setOffline({ items: [localCreate()] });
    testState.offline.removeEntry.mockImplementation(async () => {
      setOffline({ items: [] });
      return 'cancelled';
    });
    const root = await renderScreen();
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    expect(listText(root)).toContain('Padaria ficticia');

    const removeButton = root.container.queryAll(
      instance => instance.type === 'Pressable' && instance.props.accessibilityLabel === 'Remover Padaria ficticia',
      { includeSelf: true },
    )[0]!;
    await act(async () => {
      removeButton.props.onPress?.();
      await flushMicrotasks();
    });
    const text = getAllText(root);
    // Não foi confirmada, foi cancelada: some da lista e do total na hora e não volta.
    expect(text).not.toContain('Padaria ficticia');
    expect(text).toContain('Despesas registradas no mês | R$ 123,45');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); await flushMicrotasks(); });
    expect(getAllText(root)).not.toContain('Padaria ficticia');
  });
});

describe('U6-3 (ii): o tamanho da lista do mês não empurra o cartão de Pendências', () => {
  it('keeps the card and its actions above the month list, so a long month does not push them off screen', async () => {
    // Defeito medido no M30 (ORDEM 45): com 3 linhas no mês o cabeçalho do cartão caía a y=1843,
    // abaixo do fundo do ecrã, e «Tentar de novo»/«Descartar» a y=1339 só apareciam a rolar. O
    // cartão tem de estar ANTES do cartão da lista: assim nenhuma linha o empurra.
    fetchState.expenses = [
      firstExpense,
      { ...firstExpense, id: 'expense-2', description: 'Onibus ficticio', amount: 10, transactionDate: `${localMonth()}-23`, category: 'TRANSPORT' },
      { ...firstExpense, id: 'expense-3', description: 'Padaria ficticia', amount: 7.5, transactionDate: `${localMonth()}-22`, category: 'FOOD' },
    ];
    const root = await renderScreen();
    const failing = {
      op: 'create' as const,
      id: 'local:1',
      resource: 'expense' as const,
      payload: { description: 'Cinema ficticio', amount: 40, transactionDate: `${localMonth()}-24`, category: 'LEISURE' },
      idempotencyKey: 'chave-1',
      createdAt: `${localMonth()}-24T10:00:00Z`,
      status: 'failed' as const,
      attempts: 4,
      error: 'O servidor não respondeu corretamente. Tente de novo mais tarde.',
      errorKind: 'retryable' as const,
    };
    await act(async () => { setOffline({ items: [failing] }); await flushMicrotasks(); });

    const text = getAllText(root);
    expect(text).toContain('Pendências (1)');
    // O cartão inteiro, com as acções, vem antes do título da lista do mês.
    expect(text.indexOf('Pendências (1)')).toBeLessThan(text.indexOf('Lançamentos do mês'));
    expect(text.indexOf('Tentar de novo: Cinema ficticio')).toBeLessThan(text.indexOf('Lançamentos do mês'));
    expect(text.indexOf('Descartar: Cinema ficticio')).toBeLessThan(text.indexOf('Lançamentos do mês'));
    // E antes do que cresce com o mês: as linhas do servidor.
    expect(text.indexOf('Pendências (1)')).toBeLessThan(text.indexOf('Mercado ficticio'));
    // Nada foi perdido: as três linhas do mês continuam lá, com as suas acções.
    expect(text).toContain('Onibus ficticio');
    expect(text).toContain('Padaria ficticia');
    expect(getAllText(root)).toContain('Remover');
  });
});

// UX-003 (evidência M06-offline-criado.png / M06-offline-pendencias-rolado.png): em modo avião,
// no topo via-se o título, a mensagem e um traço, sem o item da fila — o item só aparecia a rolar.
// A causa era o cartão nascer depois da lista do mês; a P2 (U6-3 ii) trouxe-o para cima da lista.
// Este teste guarda o resultado na condição exacta da evidência: offline, com linhas no mês.
describe('UX-003: em modo avião o cartão de Pendências já mostra o item à frente da lista', () => {
  it('offline, heading, message and queued item are all before the month list, so none of them sits below the fold', async () => {
    fetchState.expenses = [
      firstExpense,
      { ...firstExpense, id: 'expense-2', description: 'Onibus ficticio', amount: 10, transactionDate: `${localMonth()}-23`, category: 'TRANSPORT' },
      { ...firstExpense, id: 'expense-3', description: 'Padaria ficticia', amount: 7.5, transactionDate: `${localMonth()}-22`, category: 'FOOD' },
    ];
    setOffline({ items: [localCreate()], online: false, offline: true });
    const root = await renderScreen();
    const text = getAllText(root);
    const [year, month] = localMonth().split('-');
    // O cartão inteiro, do título à data do item, existe antes do título da lista do mês.
    expect(text).toContain('Pendências (1)');
    const card = pendenciasText(root);
    expect(card).toContain('Sem conexão com o servidor. Estes lançamentos estão guardados neste aparelho e serão enviados quando a rede voltar.');
    expect(card).toContain('Padaria ficticia');
    expect(card).toContain('aguardando sincronizar');
    expect(card).toContain(`Despesa · R$ 25,00 · 24/${month}/${year}`);
    const listStart = text.indexOf('Lançamentos do mês');
    expect(text.indexOf('Pendências (1)')).toBeLessThan(listStart);
    expect(text.indexOf('Pendências (1)')).toBeLessThan(text.indexOf('Mercado ficticio'));
  });
});

describe('UX-006: o cartão de Pendências só aparece quando há algo a ver', () => {
  it('a fast healthy online send never shows the card', async () => {
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    expect(getAllText(root)).not.toContain('Pendências');
    // Antes do limite: continua oculto.
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS - 100); await flushMicrotasks(); });
    expect(getAllText(root)).not.toContain('Pendências');
    // A fila confirma sem nunca ter passado o limite: o cartão nunca existiu.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    expect(getAllText(root)).not.toContain('Pendências');
  });

  it('a slow send shows the card only after the declared limit, with the counter matching what is inside', async () => {
    const second = localCreate({ id: 'local:2', payload: { description: 'Feira ficticia', amount: 40, transactionDate: `${localMonth()}-23`, category: 'FOOD' } });
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    expect(getAllText(root)).not.toContain('Pendências');

    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS - 1); await flushMicrotasks(); });
    expect(getAllText(root)).not.toContain('Pendências');

    // No limite: aparece com o contador a bater certo com os itens desenhados.
    await act(async () => { await vi.advanceTimersByTimeAsync(1); await flushMicrotasks(); });
    let text = getAllText(root);
    expect(text).toContain('Pendências (1)');
    expect(pendenciasText(root)).toContain('Padaria ficticia');

    // Um item novo entra depois: o contador acompanha.
    await act(async () => {
      setOffline({ items: [localCreate(), second] });
      await flushMicrotasks();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS + PENDING_CARD_MIN_VISIBLE_MS); await flushMicrotasks(); });
    text = getAllText(root);
    expect(text).toContain('Pendências (2)');
    expect(pendenciasText(root)).toContain('Padaria ficticia');
    expect(pendenciasText(root)).toContain('Feira ficticia');
    expect(pendenciasText(root)).toContain('aguardando sincronizar');
  });

  it('the 1.6 s case: the card appears by delay and, when the send confirms, stays for the minimum and disappears without any error trace', async () => {
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); await flushMicrotasks(); });
    expect(getAllText(root)).toContain('Pendências (1)');

    // Confirma 100 ms depois de aparecer: nada de um cartão com 100 ms de vida. Cumpre a
    // permanência mínima contada de quando apareceu e some de uma vez, sem selo nem animação.
    await act(async () => {
      setOffline({ items: [] });
      await vi.advanceTimersByTimeAsync(100);
      await flushMicrotasks();
    });
    expect(getAllText(root)).toContain('Pendências (1)');
    expect(getAllText(root)).not.toContain('não sincronizou');
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_MIN_VISIBLE_MS - 100); await flushMicrotasks(); });
    const text = getAllText(root);
    // O cartão sai de uma vez, sem selo de erro nem resto; a linha confirmada segue na lista
    // (UX-002), uma única vez, com o total inalterado.
    expect(text).not.toContain('Pendências');
    expect(text.split('Padaria ficticia').length - 1).toBe(1);
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
  });

  it('a failing send shows the card immediately and keeps the normal actions', async () => {
    const failed = localCreate({ status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor recusou este lançamento.' });
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    expect(getAllText(root)).not.toContain('Pendências');

    // A falha chega sem a demora ter passado: mostra na hora, com o motivo e as ações de sempre.
    await act(async () => {
      setOffline({ items: [failed] });
      await flushMicrotasks();
    });
    const text = getAllText(root);
    expect(text).toContain('Pendências (1)');
    expect(pendenciasText(root)).toContain('não sincronizou');
    expect(pendenciasText(root)).toContain('Tentar de novo');
    expect(pendenciasText(root)).toContain('Descartar');

    // U6-3t (a): em `failed` o cartão deixa de prometer envio e diz que não foi possível enviar.
    const card = pendenciasText(root);
    expect(card).toContain('Não foi possível enviar 1 lançamento.');
    expect(card).not.toContain('serão enviados');
    expect(card).not.toContain('em instantes');
    // U6-3t (b): o motivo aparece uma única vez no cartão, na linha do item; o subtítulo não o repete.
    expect(card.split('O servidor recusou este lançamento.').length - 1).toBe(1);
    // U6-3t (c): o motivo e os botões já estão no cartão no mesmo render em que o estado passa a
    // `failed` — o aviso (modal) abre por cima, mas o cartão não espera por ele nem pelo Entendi.
    expect(noticeModal(root)).not.toBeNull();
    expect(card.indexOf('O servidor recusou este lançamento.')).toBeGreaterThan(card.indexOf('não sincronizou'));
    expect(card).toContain('O servidor recusou este lançamento. | Tentar de novo | Descartar');
  });

  it('the card only stops promising sending for the items that actually failed', async () => {
    const waiting = localCreate({ attempts: 1, errorKind: 'retryable', error: 'O servidor não respondeu corretamente. Tente novamente.', nextAttemptAt: new Date(Date.now() + 8000).toISOString() });
    const siblingPayload = { description: 'Feira ficticia', amount: 40, transactionDate: `${localMonth()}-23`, category: 'FOOD' as const };
    const sibling = localCreate({ id: 'local:2', payload: siblingPayload });
    setOffline({ items: [waiting, sibling] });
    const root = await renderScreen();
    // Enquanto os itens só esperam a próxima tentativa automática, a fila ainda os vai enviar sozinha.
    expect(pendenciasText(root)).toContain('Estes lançamentos serão enviados ao servidor em instantes.');

    // Um deles esgota as tentativas: o cartão passa a dizer que não foi possível enviar 1 lançamento,
    // sem prometer envio para esse item, e mantém o contador pelos dois que desenha.
    const failed = localCreate({ id: 'local:2', payload: siblingPayload, status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor não respondeu corretamente. Tente novamente.' });
    await act(async () => { setOffline({ items: [waiting, failed] }); await flushMicrotasks(); });
    let card = pendenciasText(root);
    expect(card).toContain('Pendências (2)');
    expect(card).toContain('Não foi possível enviar 1 lançamento.');
    expect(card).not.toContain('serão enviados');
    expect(card).not.toContain('em instantes');
    expect(card.split('O servidor não respondeu corretamente. Tente novamente.').length - 1).toBe(1);

    // Sem rede com um item em falha também não se promete envio.
    await act(async () => { setOffline({ online: false, offline: true }); await flushMicrotasks(); });
    card = pendenciasText(root);
    expect(card).toContain('Não foi possível enviar 1 lançamento.');
    expect(card).not.toContain('serão enviados');
    expect(card).not.toContain('quando a rede voltar');

    // Descartado o que falhou, o que resta volta a ser só o que a fila vai reenviar: a frase honesta
    // do estado volta a ser a de sem conexão (o offline real não mudou).
    await act(async () => { setOffline({ items: [waiting] }); await flushMicrotasks(); });
    card = pendenciasText(root);
    expect(card).toContain('Pendências (1)');
    expect(card).toContain('Sem conexão com o servidor. Estes lançamentos estão guardados neste aparelho e serão enviados quando a rede voltar.');
    expect(card).not.toContain('Não foi possível enviar');
  });

  it('offline behaves as before: the card is there at once, with Tentar de novo, Descartar and Resolver conflito when they apply', async () => {
    setOffline({ items: [localCreate()], online: false, offline: true });
    const root = await renderScreen();
    const text = getAllText(root);
    expect(text).toContain('Pendências (1)');
    expect(text).toContain('Sem conexão com o servidor.');
    expect(pendenciasText(root)).toContain('Padaria ficticia');
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
  });

  it('does not show the card at start-up before the connection check, even with items read from disk', async () => {
    // Arranque real: a fila já tem o item e `online` ainda é falso porque a verificação não correu;
    // `offline` também é falso (só é verdadeiro depois de uma verificação falhada).
    setOffline({ items: [localCreate()], online: false });
    const root = await renderScreen();
    expect(getAllText(root)).not.toContain('Pendências');
    // A verificação responde "tem rede": continua oculto, a contar o limite do envio saudável.
    await act(async () => { setOffline({ online: true }); await flushMicrotasks(); });
    expect(getAllText(root)).not.toContain('Pendências');
    // A verificação falha (sem rede de verdade): aparece na hora, com o texto de sem conexão.
    await act(async () => { setOffline({ online: false, offline: true }); await flushMicrotasks(); });
    expect(getAllText(root)).toContain('Pendências (1)');
    expect(getAllText(root)).toContain('Sem conexão com o servidor.');
  });

  it('does not count the same entry in the card and in the list at the same time', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS); await flushMicrotasks(); });
    // Enquanto está na fila, o cartão mostra-a e a lista também (com selo), mas o total conta uma vez.
    expect(getAllText(root)).toContain('Pendências (1)');
    expect(getAllText(root)).toContain('Despesas registradas no mês | R$ 148,45');

    // Confirmada: sai do cartão (só a espera mínima de quem apareceu por demora a mantém 1 s) e
    // fica na lista, sem selo, uma única vez.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_MIN_VISIBLE_MS); await flushMicrotasks(); });
    const text = getAllText(root);
    expect(text).not.toContain('Pendências');
    expect(text.split('Padaria ficticia').length - 1).toBe(1);
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
  });

  it('a pending deletion in flight keeps its line out of the list and the total does not come back', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    setOffline({ items: [pendingDelete({ status: 'sending' })] });
    const root = await renderScreen();
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    // O cartão fica oculto no envio saudável, mas a linha continua fora da lista e do total.
    expect(getAllText(root)).not.toContain('Pendências');
    expect(listText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Despesas registradas no mês | R$ 0,00');
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS); await flushMicrotasks(); });
    expect(getAllText(root)).toContain('Pendências (1)');
    expect(pendenciasText(root)).toContain('enviando');
  });
});
