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
    ScrollView: host('ScrollView'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('expo-router', () => ({
  router: { push: testState.push },
}));
vi.mock('expo-symbols', async () => {
  const React = await import('react');
  return { SymbolView: (props: { [key: string]: unknown }) => React.createElement('SymbolView', props) };
});
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children, refreshControl, overlay }: { children?: ReactNode; refreshControl?: ReactNode; overlay?: ReactNode }) =>
      React.createElement('Screen', null, refreshControl, children, overlay),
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

/** Texto do cartão da lista de lançamentos (do título até à seção seguinte). */
function listText(root: Root): string {
  const text = getAllText(root).split('Lançamentos do mês')[1];
  if (text === undefined) return '';
  const cut = text.search(/ \| Orçamento mensal/);
  return cut < 0 ? text : text.slice(0, cut);
}

/** Ícone discreto de Pendências no cabeçalho (ausente quando não há pendência visível). */
function pendenciasIcon(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.props.testID === 'pendencias-icone', { includeSelf: true })[0] ?? null;
}

/** Texto do corpo do ecrã (fora da lista de Pendências aberta, quando há uma). */
function bodyText(root: Root): string {
  const sheet = pendenciasSheet(root);
  const inSheet = new Set(sheet ? sheet.queryAll(instance => instance.type === 'Text', { includeSelf: true }) : []);
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true })
    .filter(instance => !inSheet.has(instance))
    .map(getTextContent)
    .join(' | ')
    .replace(/\u00a0/g, ' ');
}

/** Rótulo acessível do ícone («Pendências (n)»): o mesmo número que a lista entrega ao toque. */
function pendenciasIconLabel(root: Root): string | null {
  return pendenciasIcon(root)?.props.accessibilityLabel ?? null;
}

/** Lista de Pendências aberta pelo ícone (camada sobreposta), ou null quando fechada. */
function pendenciasSheet(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.props.testID === 'pendencias-lista', { includeSelf: true })[0] ?? null;
}

/** Texto da lista de Pendências aberta, na ordem em que foi desenhado (vazio quando fechada). */
function pendenciasText(root: Root): string {
  const sheet = pendenciasSheet(root);
  return sheet ? sheet.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ').replace(/\u00a0/g, ' ') : '';
}

/** Toca no ícone do cabeçalho: a lista de Pendências abre (o mesmo gesto que a pessoa faz). */
async function openPendencias(root: Root) {
  const icon = pendenciasIcon(root);
  if (!icon) throw new Error('Expected the Pendências icon in the header');
  await act(async () => {
    icon.props.onPress?.();
    await flushMicrotasks();
  });
}

/** Botões acionáveis (Pressable) pelo texto visível ou pelo rótulo de acessibilidade. */
function pressables(root: Root, text: string): TestInstance[] {
  return root.container.queryAll(
    instance => instance.type === 'Pressable' && (getTextContent(instance) === text || instance.props.accessibilityLabel === text),
    { includeSelf: true },
  );
}

/** Fecha a lista pelo botão visível «Fechar pendências». */
async function closePendencias(root: Root) {
  const target = root.container.queryAll(instance => instance.type === 'Pressable' && instance.props.accessibilityLabel === 'Fechar pendências', { includeSelf: true })[0];
  if (!target) throw new Error('Expected the close button of the Pendências list');
  await act(async () => {
    target.props.onPress?.();
    await flushMicrotasks();
  });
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

describe('ícone de Pendências no cabeçalho (pedido do Matheus): discreto, com contador, lista ao toque — e o layout dos lançamentos não se move', () => {
  /** Filhos diretos do Screen no dublê: refreshControl, depois os filhos, e o overlay (quando há). */
  const screenKids = (root: Root): TestInstance[] => root.container
    .queryAll(instance => instance.type === 'Screen', { includeSelf: true })[0]!
    .children.filter((child): child is TestInstance => typeof child !== 'string' && child != null && child.type !== 'RefreshControl' && child.props.testID !== 'pendencias-lista' && child.props.pointerEvents !== 'box-none');
  const plain = (node: TestInstance): string => getTextContent(node).replace(/\u00a0/g, ' ');
  /** Índice, no empilhamento, do cartão da lista do mês (o irmão logo depois do título). */
  const listIndex = (root: Root): number => {
    const kids = screenKids(root);
    const title = kids.findIndex(node => plain(node) === 'Lançamentos do mês');
    return title < 0 ? -1 : title + 1;
  };
  /** Filhos diretos do cartão da lista: as linhas do mês (ou o aviso de erro / vazio). */
  const monthRows = (root: Root): string[] => {
    const kids = screenKids(root);
    return kids[listIndex(root)]!.children
      .filter((child): child is TestInstance => typeof child !== 'string' && child != null)
      .map(child => plain(child));
  };
  /** O primeiro filho do Screen é a linha do cabeçalho (Brand + ícone). */
  const headerRow = (root: Root): TestInstance => screenKids(root)[0]!;

  it('E1: o ícone vive na mesma linha do cabeçalho que já existe (Brand), não cria bloco novo no empilhamento e não muda nada abaixo', async () => {
    fetchState.expenses = [
      firstExpense,
      { ...firstExpense, id: 'expense-2', description: 'Onibus ficticio', amount: 10, transactionDate: `${localMonth()}-23`, category: 'TRANSPORT' },
      { ...firstExpense, id: 'expense-3', description: 'Padaria ficticia', amount: 7.5, transactionDate: `${localMonth()}-22`, category: 'FOOD' },
    ];
    const root = await renderScreen();
    // Sem pendência: o cabeçalho é só o Brand; nenhum ícone, nenhum contador, nenhum bloco de Pendências.
    const without = screenKids(root).map(node => String(node.type));
    const headerWithout = plain(headerRow(root));
    expect(headerWithout).toBe('FinanceControl');
    expect(pendenciasIcon(root)).toBeNull();
    expect(root.container.queryAll(instance => instance.props.testID === 'pendencias-lista', { includeSelf: true })).toHaveLength(0);
    const rowsWithout = monthRows(root);
    const indexWithout = listIndex(root);
    expect(getAllText(root)).toContain('Lançamentos do mês');
    expect(getAllText(root)).not.toContain('Pendências');
    // As três linhas do mês estão lá, com as suas ações.
    expect(monthRows(root)).toHaveLength(3);
    expect(getAllText(root)).toContain('Remover');

    // Chega uma pendência que falhou: aparece o ícone, com contador, DENTRO da linha do cabeçalho.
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
    // O empilhamento do ecrã é EXATAMENTE o mesmo: nenhum filho novo, nenhum cartão, nenhum lugar reservado.
    expect(screenKids(root).map(node => String(node.type))).toEqual(without);
    expect(listIndex(root)).toBe(indexWithout);
    // O ícone está dentro da linha do cabeçalho, ao lado do Brand, com o contador (o número desenhado).
    const header = headerRow(root);
    const icon = pendenciasIcon(root)!;
    expect(icon).not.toBeNull();
    expect(icon.parent).toBe(header);
    // O cabeçalho ganha só o contador no texto: mesma linha, mesma altura (o botão tem o tamanho do símbolo do Brand).
    expect(plain(header)).toBe('FinanceControl1');
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(icon.props.accessibilityRole).toBe('button');
    const iconStyle = Object.assign({}, ...(Array.isArray(icon.props.style) ? icon.props.style : [icon.props.style])) as Record<string, unknown>;
    expect(iconStyle).toEqual(expect.objectContaining({ height: 36, width: 36 }));
    // Botão discreto: sem cor de alerta nem preenchimento forte; só borda e o contador.
    expect(iconStyle.backgroundColor).toBeUndefined();
    // As linhas do mês que já existiam continuam exatamente iguais, na mesma ordem, com as mesmas ações; a criação local que
    // falhou é a linha nova no topo com o selo dela (sempre foi assim: buildFinanceRows).
    const rowsWithOne = monthRows(root);
    expect(rowsWithOne).toHaveLength(rowsWithout.length + 1);
    expect(rowsWithOne.slice(1)).toEqual(rowsWithout);
    expect(rowsWithOne[0]).toContain('Cinema ficticio');
    expect(rowsWithOne[0]).toContain('não sincronizou');
    // E não há cartão nenhum: nem o antigo testID 'pendencias', nem texto «Pendências (n)» no corpo do ecrã.
    expect(root.container.queryAll(instance => instance.props.testID === 'pendencias', { includeSelf: true })).toHaveLength(0);
    const screenText = getAllText(root);
    expect(screenText).not.toContain('Pendências');
    expect(screenText).not.toContain('Tentar de novo');
    expect(screenText).not.toContain('Descartar');
    // A lista só existe depois do toque.
    expect(pendenciasSheet(root)).toBeNull();

    // Sai a pendência: o ícone some sozinho e o ecrã volta a ser exatamente o de antes.
    await act(async () => { setOffline({ items: [] }); await flushMicrotasks(); });
    expect(pendenciasIcon(root)).toBeNull();
    expect(screenKids(root).map(node => String(node.type))).toEqual(without);
    expect(plain(headerRow(root))).toBe(headerWithout);
    expect(monthRows(root)).toEqual(rowsWithout);
  });

  it('E4/U6-3 (ii): o toque no ícone abre a lista sobreposta com tudo o que o contador conta — título, subtítulo, estado, motivo e ações — para a fila inteira, sem empurrar a lista do mês', async () => {
    fetchState.expenses = [
      firstExpense,
      { ...firstExpense, id: 'expense-2', description: 'Onibus ficticio', amount: 10, transactionDate: `${localMonth()}-23`, category: 'TRANSPORT' },
      { ...firstExpense, id: 'expense-3', description: 'Padaria ficticia', amount: 7.5, transactionDate: `${localMonth()}-22`, category: 'FOOD' },
    ];
    const failing = localCreate({ status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor recusou este lançamento.' });
    const remoteFailed = pendingDelete({
      id: 'delete:2', serverId: 'expense-remoto', summary: { description: 'Remoto ficticio', amount: 55, transactionDate: '2026-11-20' },
      status: 'failed', attempts: 4, error: 'O servidor recusou a remoção.', errorKind: 'terminal',
    });
    const remoteConflict = pendingDelete({
      id: 'delete:3', serverId: 'expense-conflito', summary: { description: 'Conflito ficticio', amount: 70, transactionDate: '2026-11-19' },
      status: 'failed', attempts: 1, errorKind: 'conflict', error: 'Este lançamento mudou em outro aparelho.',
      conflict: { itemId: 'delete:3', local: { description: 'Conflito ficticio', amount: 70, transactionDate: '2026-11-19' }, server: { description: 'Conflito do servidor', amount: 80, transactionDate: '2026-11-18', category: 'OTHER' }, serverUpdatedAt: '2026-12-24T13:00:00Z' },
    });
    const root = await renderScreen();
    const stackWithout = screenKids(root).map(node => String(node.type));
    const indexWithout = listIndex(root);
    await act(async () => { setOffline({ items: [failing, remoteFailed, remoteConflict], online: false, offline: true }); await flushMicrotasks(); });
    // Nenhum bloco novo no empilhamento do ecrã: as pendências entraram só no ícone do cabeçalho.
    const stackWithPendings = screenKids(root).map(node => String(node.type));
    expect(stackWithPendings).toEqual(stackWithout);
    expect(listIndex(root)).toBe(indexWithout);
    // As linhas do mês que já estavam (as três do servidor, por esta ordem, com as suas ações) continuam iguais; a criação
    // local que falhou é acrescentada no topo da lista com o selo dela, como sempre foi (buildFinanceRows).
    const rowsWithPendings = monthRows(root);
    expect(rowsWithPendings.slice(1)).toEqual([
      'Mercado ficticio24/12/2026 · Alimentação− R$ 123,45EditarRemover',
      'Onibus ficticio23/12/2026 · Transporte− R$ 10,00EditarRemover',
      'Padaria ficticia22/12/2026 · Alimentação− R$ 7,50EditarRemover',
    ]);
    // Três pendências: o contador do ícone diz 3.
    expect(pendenciasIconLabel(root)).toBe('Pendências (3)');
    // Ainda fechada: nada do conteúdo da lista está no ecrã.
    let text = getAllText(root);
    expect(text).not.toContain('Remover: Remoto ficticio');
    expect(text).not.toContain('Tentar de novo');
    expect(text).not.toContain('Resolver conflito');

    // Toque no ícone: a lista abre (camada sobreposta, não um Modal) e o empilhamento do ecrã não mudou.
    await openPendencias(root);
    const sheet = pendenciasSheet(root);
    expect(sheet).not.toBeNull();
    expect(screenKids(root).map(node => String(node.type))).toEqual(stackWithout);
    // A camada é `box-none` sobre a tela, não um Modal: o conteúdo por baixo continua alcançável.
    const hostLayer = root.container.queryAll(instance => instance.props.pointerEvents === 'box-none' && instance.type === 'View', { includeSelf: true });
    expect(hostLayer.length).toBeGreaterThanOrEqual(1);
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(0);
    expect(monthRows(root)).toEqual(rowsWithPendings);
    expect(listIndex(root)).toBe(indexWithout);

    const list = pendenciasText(root);
    expect(list).toContain('Pendências (3)');
    // Frase do estado, como no cartão antigo: há falhas, não promete envio.
    expect(list).toContain('Não foi possível enviar 3 lançamentos.');
    // Tudo o que o contador conta, com título, subtítulo, estado e motivo:
    expect(list).toContain('Padaria ficticia');
    expect(list).toContain('Despesa · R$ 25,00 · ');
    expect(list).toContain('não sincronizou');
    expect(list).toContain('O servidor recusou este lançamento.');
    expect(list).toContain('Remover: Remoto ficticio');
    expect(list).toContain('Remoção de despesa · R$ 55,00 · 20/11/2026');
    expect(list).toContain('O servidor recusou a remoção.');
    expect(list).toContain('Remover: Conflito ficticio');
    expect(list).toContain('conflito');
    expect(list).toContain('Este lançamento mudou em outro aparelho.');
    // As mesmas ações: Tentar de novo + Descartar para quem falhou; Resolver conflito para o conflito.
    expect(list).toContain('Tentar de novo');
    expect(list).toContain('Descartar');
    expect(list).toContain('Resolver conflito');
    expect(pressables(root, 'Tentar de novo: Remover: Remoto ficticio')).toHaveLength(1);
    expect(pressables(root, 'Descartar: Remover: Remoto ficticio')).toHaveLength(1);
    expect(pressables(root, 'Resolver conflito: Remover: Conflito ficticio')).toHaveLength(1);
    expect(pressables(root, 'Tentar de novo: Padaria ficticia')).toHaveLength(1);
    // O motivo não se repete: a frase do topo não o copia.
    expect(list.split('O servidor recusou a remoção.').length - 1).toBe(1);
    expect(list.split('O servidor recusou este lançamento.').length - 1).toBe(1);

    // E5: fecha pelo botão visível; o estado do ecrã é o mesmo de antes (mesmo mês, mesmas linhas, mesmo empilhamento).
    await closePendencias(root);
    expect(pendenciasSheet(root)).toBeNull();
    expect(monthRows(root)).toEqual(rowsWithPendings);
    expect(listIndex(root)).toBe(indexWithout);
    // O ícone continua lá com o contador, e o corpo do ecrã não ganhou nada com a lista: o nome só vive no rótulo acessível.
    expect(pendenciasIconLabel(root)).toBe('Pendências (3)');
    expect(getAllText(root)).not.toContain('Tentar de novo');
    expect(getAllText(root)).not.toContain('Pendências');
  });

  it('E7: a drenagem chega ao ícone — o contador desce e, a zero, o ícone some sozinho, sem toque nenhum', async () => {
    const first = localCreate({ id: 'local:1' });
    const second = localCreate({ id: 'local:2', payload: { description: 'Feira ficticia', amount: 40, transactionDate: `${localMonth()}-23`, category: 'FOOD' } });
    setOffline({ items: [first, second], online: false, offline: true });
    const root = await renderScreen();
    expect(pendenciasIconLabel(root)).toBe('Pendências (2)');

    // Com a lista aberta, a drenagem também chega até ela.
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Pendências (2)');

    // A rede volta e a fila começa a drenar: um saiu (confirmado), o outro ainda na fila.
    await act(async () => { setOffline({ items: [second], online: true, offline: false }); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    // O corpo do ecrã não tem texto de Pendências: o nome só vive no rótulo do ícone e na lista aberta.
    expect(bodyText(root)).not.toContain('Pendências');
    // A lista aberta acompanha a fila: mostra só o que ainda falta.
    expect(pendenciasText(root)).toContain('Pendências (1)');
    expect(pendenciasText(root)).toContain('Feira ficticia');
    expect(pendenciasText(root)).not.toContain('Padaria ficticia');

    // O último confirma: a zero, o ícone desaparece sem nenhum toque e sem resto; a lista fecha sozinha.
    await act(async () => { setOffline({ items: [] }); await flushMicrotasks(); });
    expect(pendenciasIcon(root)).toBeNull();
    expect(pendenciasSheet(root)).toBeNull();
    expect(bodyText(root)).not.toContain('Pendências');

    // E a lista que fechou sozinha não reabre sozinha quando outra pendência aparecer depois.
    const later = localCreate({ id: 'local:3', payload: { description: 'Farmacia ficticia', amount: 30, transactionDate: `${localMonth()}-22`, category: 'HEALTH' } });
    await act(async () => { setOffline({ items: [later], online: false, offline: true }); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(pendenciasSheet(root)).toBeNull();
    // A criação local do mês está na lista do mês (como sempre), mas a lista de Pendências segue fechada.
    expect(monthRows(root).join(' | ')).toContain('Farmacia ficticia');
    expect(pendenciasText(root)).toBe('');
    // Um toque no ícone volta a abrir a lista com a pendência nova.
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Farmacia ficticia');
  });

  it('E3: sem pendência não há ícone, não há badge a «0», não há espaço reservado nem anúncio', async () => {
    setOffline({ items: [] });
    const root = await renderScreen();
    expect(pendenciasIcon(root)).toBeNull();
    expect(root.container.queryAll(instance => instance.props.testID === 'pendencias-icone', { includeSelf: true })).toHaveLength(0);
    const text = getAllText(root);
    expect(text).not.toContain('Pendências');
    // Sem ícone, a linha do cabeçalho tem só o Brand.
    expect(plain(headerRow(root))).toBe('FinanceControl');
  });

  it('E5: a lista aberta não é um Modal (o resto da app não fica inerte) e o botão Fechar devolve o ecrã exatamente como estava', async () => {
    setOffline({ items: [localCreate({ status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor recusou este lançamento.' })] });
    const root = await renderScreen();
    const before = getAllText(root);
    const rowsBefore = monthRows(root);
    await openPendencias(root);
    expect(pendenciasSheet(root)).not.toBeNull();
    // Nenhum Modal foi aberto pela lista.
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(0);
    // O botão do mês continua alcançável por baixo: trocar de mês com a lista aberta funciona.
    expect(getAllText(root)).toContain('‹');
    await closePendencias(root);
    expect(pendenciasSheet(root)).toBeNull();
    expect(getAllText(root)).toBe(before);
    expect(monthRows(root)).toEqual(rowsBefore);
  });
});

// UX-003 (evidência M06-offline-criado.png / M06-offline-pendencias-rolado.png): em modo avião,
// no topo via-se o título, a mensagem e um traço, sem o item da fila — o item só aparecia a rolar.
// O cartão nasceu depois da lista; a P2 trouxe-o para cima; agora (pedido do Matheus, b27) o ícone
// fica no cabeçalho e a lista abre por cima, sem empurrar nada. Este teste guarda a condição
// exacta da evidência: offline, com linhas no mês — o contador está no topo e a lista, ao toque,
// mostra o item à frente.
describe('UX-003: em modo avião o contador está no topo e a lista mostra o item da fila ao toque', () => {
  it('offline, the header counter is there at once and the list, opened by the icon, shows the queued item with its state and date', async () => {
    fetchState.expenses = [
      firstExpense,
      { ...firstExpense, id: 'expense-2', description: 'Onibus ficticio', amount: 10, transactionDate: `${localMonth()}-23`, category: 'TRANSPORT' },
      { ...firstExpense, id: 'expense-3', description: 'Padaria ficticia', amount: 7.5, transactionDate: `${localMonth()}-22`, category: 'FOOD' },
    ];
    setOffline({ items: [localCreate()], online: false, offline: true });
    const root = await renderScreen();
    const text = getAllText(root);
    const [year, month] = localMonth().split('-');
    // O contador aparece já, no cabeçalho, e o corpo do ecrã traz o título do mês.
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(text).not.toContain('Pendências (1)');
    expect(text.indexOf('Lançamentos do mês')).toBeGreaterThan(text.indexOf('Importar PDF'));
    // Ao toque, a lista aberta mostra a frase, o item, o estado e a data.
    await openPendencias(root);
    const card = pendenciasText(root);
    expect(card).toContain('Sem conexão com o servidor. Estes lançamentos estão guardados neste aparelho e serão enviados quando a rede voltar.');
    expect(card).toContain('Padaria ficticia');
    expect(card).toContain('aguardando sincronizar');
    expect(card).toContain(`Despesa · R$ 25,00 · 24/${month}/${year}`);
  });
});

describe('UX-006: o contador de Pendências só aparece quando há algo a ver', () => {
  it('a fast healthy online send never shows the icon nor the counter', async () => {
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    expect(pendenciasIcon(root)).toBeNull();
    expect(getAllText(root)).not.toContain('Pendências');
    // Antes do limite: continua oculto.
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS - 100); await flushMicrotasks(); });
    expect(pendenciasIcon(root)).toBeNull();
    expect(getAllText(root)).not.toContain('Pendências');
    // A fila confirma sem nunca ter passado o limite: o ícone nunca existiu.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    expect(pendenciasIcon(root)).toBeNull();
    expect(getAllText(root)).not.toContain('Pendências');
  });

  it('a slow send shows the icon only after the declared limit, with the counter matching what is inside the list', async () => {
    const second = localCreate({ id: 'local:2', payload: { description: 'Feira ficticia', amount: 40, transactionDate: `${localMonth()}-23`, category: 'FOOD' } });
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    expect(pendenciasIcon(root)).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS - 1); await flushMicrotasks(); });
    expect(pendenciasIcon(root)).toBeNull();

    // No limite: o ícone aparece com o contador a bater certo com o que a lista entrega.
    await act(async () => { await vi.advanceTimersByTimeAsync(1); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Pendências (1)');
    expect(pendenciasText(root)).toContain('Padaria ficticia');

    // Um item novo entra depois: o contador acompanha (o ícone é o mesmo, o número sobe).
    await act(async () => {
      setOffline({ items: [localCreate(), second] });
      await flushMicrotasks();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS + PENDING_CARD_MIN_VISIBLE_MS); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (2)');
    const list = pendenciasText(root);
    expect(list).toContain('Pendências (2)');
    expect(list).toContain('Padaria ficticia');
    expect(list).toContain('Feira ficticia');
    expect(list).toContain('aguardando sincronizar');
  });

  it('the 1.6 s case: the icon appears by delay and, when the send confirms, stays for the minimum and disappears without any error trace', async () => {
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');

    // Confirma 100 ms depois de aparecer: nada de um contador com 100 ms de vida. Cumpre a
    // permanência mínima contada de quando apareceu e some de uma vez, sem selo nem animação.
    await act(async () => {
      setOffline({ items: [] });
      await vi.advanceTimersByTimeAsync(100);
      await flushMicrotasks();
    });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(getAllText(root)).not.toContain('não sincronizou');
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_MIN_VISIBLE_MS - 100); await flushMicrotasks(); });
    const text = getAllText(root);
    // O ícone sai de uma vez, sem selo de erro nem resto; a linha confirmada segue na lista
    // (UX-002), uma única vez, com o total inalterado.
    expect(pendenciasIcon(root)).toBeNull();
    expect(text).not.toContain('Pendências');
    expect(text.split('Padaria ficticia').length - 1).toBe(1);
    expect(text).toContain('Despesas registradas no mês | R$ 148,45');
  });

  it('a failing send shows the icon immediately and the list keeps the normal actions', async () => {
    const failed = localCreate({ status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor recusou este lançamento.' });
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    expect(pendenciasIcon(root)).toBeNull();

    // A falha chega sem a demora ter passado: o ícone aparece na hora e a lista, ao toque, tem o motivo e as ações de sempre.
    await act(async () => {
      setOffline({ items: [failed] });
      await flushMicrotasks();
    });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    await openPendencias(root);
    const list = pendenciasText(root);
    expect(list).toContain('não sincronizou');
    expect(list).toContain('Tentar de novo');
    expect(list).toContain('Descartar');

    // U6-3t (a): em `failed` a frase deixa de prometer envio e diz que não foi possível enviar.
    expect(list).toContain('Não foi possível enviar 1 lançamento.');
    expect(list).not.toContain('serão enviados');
    expect(list).not.toContain('em instantes');
    // U6-3t (b): o motivo aparece uma única vez na lista, na linha do item; o subtítulo não o repete.
    expect(list.split('O servidor recusou este lançamento.').length - 1).toBe(1);
    // U6-3t (c): o motivo e os botões já estão na lista no mesmo render em que o estado passa a
    // `failed` — o aviso (modal) abre por cima, mas a lista não espera por ele nem pelo Entendi.
    expect(noticeModal(root)).not.toBeNull();
    expect(list.indexOf('O servidor recusou este lançamento.')).toBeGreaterThan(list.indexOf('não sincronizou'));
    expect(list).toContain('O servidor recusou este lançamento. | Tentar de novo | Descartar');
  });

  it('the list only stops promising sending for the items that actually failed', async () => {
    const waiting = localCreate({ attempts: 1, errorKind: 'retryable', error: 'O servidor não respondeu corretamente. Tente novamente.', nextAttemptAt: new Date(Date.now() + 8000).toISOString() });
    const siblingPayload = { description: 'Feira ficticia', amount: 40, transactionDate: `${localMonth()}-23`, category: 'FOOD' as const };
    const sibling = localCreate({ id: 'local:2', payload: siblingPayload });
    setOffline({ items: [waiting, sibling] });
    const root = await renderScreen();
    // Enquanto os itens só esperam a próxima tentativa automática, a fila ainda os vai enviar sozinha.
    // O que espera a próxima tentativa automática aparece já (não está saudável); o irmão saudável só conta passado o limite.
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Estes lançamentos serão enviados ao servidor em instantes.');

    // Um deles esgota as tentativas: a frase passa a dizer que não foi possível enviar 1 lançamento,
    // sem prometer envio para esse item, e mantém o contador pelos dois que desenha.
    const failed = localCreate({ id: 'local:2', payload: siblingPayload, status: 'failed', attempts: 4, errorKind: 'retryable', error: 'O servidor não respondeu corretamente. Tente novamente.' });
    await act(async () => { setOffline({ items: [waiting, failed] }); await flushMicrotasks(); });
    let list = pendenciasText(root);
    expect(pendenciasIconLabel(root)).toBe('Pendências (2)');
    expect(list).toContain('Pendências (2)');
    expect(list).toContain('Não foi possível enviar 1 lançamento.');
    expect(list).not.toContain('serão enviados');
    expect(list).not.toContain('em instantes');
    expect(list.split('O servidor não respondeu corretamente. Tente novamente.').length - 1).toBe(1);

    // Sem rede com um item em falha também não se promete envio.
    await act(async () => { setOffline({ online: false, offline: true }); await flushMicrotasks(); });
    list = pendenciasText(root);
    expect(list).toContain('Não foi possível enviar 1 lançamento.');
    expect(list).not.toContain('serão enviados');
    expect(list).not.toContain('quando a rede voltar');

    // Descartado o que falhou, o que resta volta a ser só o que a fila vai reenviar: a frase honesta
    // do estado volta a ser a de sem conexão (o offline real não mudou).
    await act(async () => { setOffline({ items: [waiting] }); await flushMicrotasks(); });
    list = pendenciasText(root);
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(list).toContain('Pendências (1)');
    expect(list).toContain('Sem conexão com o servidor. Estes lançamentos estão guardados neste aparelho e serão enviados quando a rede voltar.');
    expect(list).not.toContain('Não foi possível enviar');
  });

  it('offline behaves as before: the counter is there at once and the list, opened, has the sem conexão phrase and the queued item', async () => {
    setOffline({ items: [localCreate()], online: false, offline: true });
    const root = await renderScreen();
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(getAllText(root)).not.toContain('Sem conexão com o servidor.');
    await openPendencias(root);
    const list = pendenciasText(root);
    expect(list).toContain('Sem conexão com o servidor.');
    expect(list).toContain('Padaria ficticia');
    expect(getAllText(root)).toContain('Despesas registradas no mês | R$ 148,45');
  });

  it('does not show the icon at start-up before the connection check, even with items read from disk', async () => {
    // Arranque real: a fila já tem o item e `online` ainda é falso porque a verificação não correu;
    // `offline` também é falso (só é verdadeiro depois de uma verificação falhada).
    setOffline({ items: [localCreate()], online: false });
    const root = await renderScreen();
    expect(pendenciasIcon(root)).toBeNull();
    // A verificação responde "tem rede": continua oculto, a contar o limite do envio saudável.
    await act(async () => { setOffline({ online: true }); await flushMicrotasks(); });
    expect(pendenciasIcon(root)).toBeNull();
    // A verificação falha (sem rede de verdade): aparece na hora; a lista, ao toque, traz a frase de sem conexão.
    await act(async () => { setOffline({ online: false, offline: true }); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Sem conexão com o servidor.');
  });

  it('does not count the same entry in the counter and in the list at the same time', async () => {
    const first = gate();
    fetchState.gates.push(first.gate);
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    await act(async () => {
      first.deferred.resolve({ rows: [firstExpense] });
      await flushMicrotasks();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS); await flushMicrotasks(); });
    // Enquanto está na fila, o ícone conta-a (1) e a linha está na lista com selo, mas o total conta uma vez.
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(getAllText(root)).toContain('Despesas registradas no mês | R$ 148,45');

    // Confirmada: o contador sai (só a espera mínima de quem apareceu por demora o mantém 1 s) e
    // fica na lista, sem selo, uma única vez.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_MIN_VISIBLE_MS); await flushMicrotasks(); });
    const text = getAllText(root);
    expect(pendenciasIcon(root)).toBeNull();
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
    // O ícone fica oculto no envio saudável, mas a linha continua fora da lista e do total.
    expect(pendenciasIcon(root)).toBeNull();
    expect(listText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Despesas registradas no mês | R$ 0,00');
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_CARD_DELAY_MS); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('enviando');
  });
});
