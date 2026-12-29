import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import FinancesScreen from '@/app/(tabs)/finances';
import { NoticeProvider } from '@/components/DiscreetNotice';
import { SafeAreaProvider } from '@/core/ui/safe-area-test-double';
import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';
import { formatMonth, localMonth, shiftMonth } from '@/core/finance/month';
import type { OfflineItem } from '@/core/offline/types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type OfflineSnapshot = { items: OfflineItem[]; online: boolean; offline?: boolean };

const testState = vi.hoisted(() => ({
  accessToken: 'token' as string | null,
  refresh: vi.fn(),
  alert: vi.fn(),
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
    Alert: { alert: testState.alert },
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

/** Diálogo de aviso do design system aberto (Modal visível com o botão Entendi), ou null. */
function noticeDialog(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true && getTextContent(instance).includes('Entendi'), { includeSelf: true })[0] ?? null;
}

/** Texto do diálogo de aviso aberto (vazio quando não há diálogo). */
function noticeText(root: Root): string {
  const modal = noticeDialog(root);
  return modal ? getTextContent(modal) : '';
}

/** Texto do aviso discreto do rodapé (o do NoticeProvider), ou string vazia quando não há nenhum. */
function discreetNoticeText(root: Root): string {
  const host = root.container.queryAll(instance => instance.props.testID === 'aviso-discreto', { includeSelf: true });
  return host.length ? getTextContent(host[0]!) : '';
}

/** Aviso de remoção que falhou: um único cartão do design system com título + motivo (nomeando o item). */
function expectRemovalNotice(root: Root, expectedMessage: string) {
  expect(testState.alert).not.toHaveBeenCalled();
  // Só UM cartão de aviso visível (o diálogo do design system), nada de pop-up nativo nem dois avisos.
  const visibleModals = root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true });
  expect(visibleModals).toHaveLength(1);
  const card = root.container.queryAll(instance => instance.props.accessibilityRole === 'alert' && instance.props.accessibilityViewIsModal === true && getTextContent(instance).includes('Entendi'), { includeSelf: true });
  expect(card).toHaveLength(1);
  expect(card[0]!.props.accessibilityLiveRegion).toBeUndefined();
  expect(getTextContent(card[0]!)).toBe('!N\u00e3o foi poss\u00edvel remover o lan\u00e7amento' + expectedMessage + 'Entendi');
}

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<SafeAreaProvider><NoticeProvider><FinancesScreen /></NoticeProvider></SafeAreaProvider>);
    await flushMicrotasks();
  });
  roots.push(root);
  // O ExpoRoot monta e o Android faz a passada de layout: cada linha do mês recebe a sua faixa
  // (a protecção antiga, por coordenada, precisava disto; a actual é por identidade).
  layoutRows(root);
  return root;
}

/** Altura de uma linha da lista do mês (dp) e y local da primeira linha dentro do cartão. */
const LIST_TOP = 300;
const ROW_PITCH = 88;
const ROW_HEIGHT = 88;

/**
 * Emula a passada de layout do Android: cada linha visível de "Lançamentos do mês" que tenha
 * onLayout (a protecção antiga, por faixa geométrica) recebe a faixa vertical que ocupa na sua
 * posição actual: a primeira linha em LIST_TOP, as outras empilhadas logo abaixo, cada uma com a
 * sua altura (ROW_HEIGHT por omissão; `heights` permite linhas de alturas diferentes, como no
 * aparelho com descrição de duas linhas ou selo). No ecrã corrigido a protecção é por identidade
 * (a linha que subiu), não precisa de layout e as linhas já não têm onLayout: isto não faz nada.
 */
function layoutRows(root: Root, heights: number[] = []) {
  const rows = root.container.queryAll(instance => typeof instance.props.onLayout === 'function', { includeSelf: true });
  let y = LIST_TOP;
  rows.forEach((row, index) => {
    const height = heights[index] ?? ROW_HEIGHT;
    row.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 360, height } } });
    y += height;
  });
}

/** Toque único num "Remover" pelo índice atual no pixel (o que o dedo entrega: resolve o botão agora). */
async function tapRemoveAt(root: Root, index: number) {
  const button = removeButtons(root)[index]!;
  await act(async () => {
    button.props.onPress?.();
    await flushMicrotasks();
  });
  layoutRows(root);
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
  layoutRows(root);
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

/** Trecho da lista "Lançamentos do mês": do título até à seção seguinte (o cartão de Pendências vem antes). */
function listText(root: Root): string {
  const text = getAllText(root).split('Lançamentos do mês')[1];
  if (text === undefined) return '';
  const cut = text.search(/ \| Orçamento mensal/);
  return cut < 0 ? text : text.slice(0, cut);
}

/** Texto visível da lista de lançamentos (o cartão de Pendências fica fora). */
function textOfListWithout(root: Root): string {
  return listText(root);
}

/** Ícone discreto de Pendências no cabeçalho (ausente quando não há pendência visível). */
function pendenciasIcon(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.props.testID === 'pendencias-icone', { includeSelf: true })[0] ?? null;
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
/** Fecha a lista pelo botão visível «Fechar pendências». */
async function closePendencias(root: Root) {
  await press(root, 'Fechar pendências');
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

describe('discreet removal: immediate exit, invisible per-item protection, failure brings the item back', () => {
  // A fila de verdade (core/offline/controller) é testada em controller.test.ts e offline-context.test.tsx.
  // Aqui a tela fala com a fila pelo contexto; este mock faz o papel da fila no nível da tela:
  // chama o "servidor", tira o lançamento da lista do servidor quando confirma e deixa o item como
  // "não sincronizou" na fila quando o servidor recusa. A saída e o retorno da lista são da tela.
  const failureReason = 'O servidor recusou a remoção. O lançamento continua na sua lista; toque em Tentar de novo ou Descartar.';
  /** O aviso único nomeia o lançamento e repete o texto em português da fila. */
  const failureMessage = `Mercado ficticio: ${failureReason}`;
  let deleteDeferred: ReturnType<typeof createDeferred<'done' | 'failed'>> | null = null;
  // Como a fila de verdade: cada remoção entra com o seu id e a fila acumula as que estão em
  // voo ao mesmo tempo (um DELETE por item, todos na mesma rodada).
  const pendingDeletes = new Map<string, OfflineItem>();
  function publishQueue() {
    setOffline({ items: [...pendingDeletes.values()] });
  }

  function installQueue() {
    pendingDeletes.clear();
    testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
      const id = `delete:queue-${serverId}`;
      // Como a fila de verdade: o item entra pendente, vai para envio e só então some ou falha.
      pendingDeletes.set(id, pendingDelete({ id, resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt }));
      publishQueue();
      const gate = deleteDeferred;
      const outcome = gate ? await gate.promise : 'done';
      if (outcome === 'done') {
        server.expenses = server.expenses.filter(item => item.id !== serverId);
        for (const rows of Object.values(server.monthly ?? {})) {
          const at = rows.findIndex(item => item.id === serverId);
          if (at >= 0) rows.splice(at, 1);
        }
        pendingDeletes.delete(id);
        publishQueue();
        return 'done';
      }
      pendingDeletes.set(id, pendingDelete({
        id,
        resource: resource as 'expense',
        serverId,
        summary: summary as never,
        expectedUpdatedAt,
        status: 'failed',
        attempts: 1,
        errorKind: 'terminal',
        error: failureReason,
      }));
      publishQueue();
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
    testState.offline.snapshot = { items: [], online: true, offline: false };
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

  it('takes the tapped row out at the same instant and drops the total, with no badge, no disabled button and no dimming; the queue call is the same as before', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');

    await pressRemoveAt(root, 0);

    // Saída imediata: a linha some e o total cai neste quadro, sem selo nenhum.
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    expect(getAllText(root)).not.toContain('R$ 133,45');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).not.toContain('Removido');
    // Os outros botões não mudam de aparência nem de estado.
    const others = removeButtons(root);
    expect(others).toHaveLength(1);
    expect(others[0]!.props.disabled).toBeUndefined();
    expect(others[0]!.props.accessibilityState).toBeUndefined();
    expect(others[0]!.props.style).toBeUndefined();
    expect(others[0]!.props.hitSlop).toBe(8);
    // O contrato de envio é o de sempre: mesmo removeEntry, mesma assinatura, mesmo updatedAt.
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();
    expect(testState.offline.removeEntry).toHaveBeenCalledWith('expense', 'expense-1', { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24' }, '2026-12-24T10:00:00Z');
    expect(removedIds()).toEqual(['expense-1']);
    expect(testState.alert).not.toHaveBeenCalled();

    // Enquanto está na fila: a linha não volta e o total já está só com o que ficou.
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    // UX-006: envio online a correr bem não mostra o ícone; ele só aparece passado o limite.
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pendenciasIconLabel(root)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
    // O contador do ícone diz 1; a lista só mostra o conteúdo depois do toque.
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(pendenciasSheet(root)).toBeNull();
    expect(getAllText(root)).not.toContain('Remover: Mercado ficticio');
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Remover: Mercado ficticio');
    expect(pendenciasText(root)).toContain('aguardando sincronizar');
    await closePendencias(root);
    // A lista não duplica o item em Pendências: o nome do lançamento aparece na linha das
    // Pendências ("Remover: Mercado ficticio"), não como linha ativa do mês.
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(testState.alert).not.toHaveBeenCalled();

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    // Apareceu só por demora: cumpre a permanência mínima e só depois some de uma vez.
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); await flushMicrotasks(); });
    expect(getAllText(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pendenciasIcon(root)).toBeNull();
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    expect(removeButtons(root)).toHaveLength(1);
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
    expect(removedIds()).toEqual(['expense-1']);
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('restores the item in its original position with the total restored and a single notice when the server refuses the delete', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    const names = ['Mercado ficticio', 'Onibus ficticio'];
    expect(transactionNamesInOrder(root, names)).toEqual(names);

    await pressRemoveAt(root, 0);
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');

    await act(async () => {
      deleteDeferred!.resolve('failed');
      await flushMicrotasks();
    });

    // De volta na posição original, no total, com o selo da fila e as ações nas Pendências.
    expect(transactionNamesInOrder(root, names)).toEqual(names);
    expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | não sincronizou | − R$ 123,45');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 133,45');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).not.toContain('Removido');
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    // A lista está fechada: as ações só existem depois do toque no ícone.
    expect(pendenciasSheet(root)).toBeNull();
    expect(pressables(root, 'Tentar de novo: Remover: Mercado ficticio')).toHaveLength(0);
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Tentar de novo');
    await closePendencias(root);
    // A linha com falha não oferece Editar/Remover na lista: as ações ficam nas Pendências.
    expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
    expect(pressables(root, 'Editar Mercado ficticio')).toHaveLength(0);
    const other = pressables(root, 'Remover Onibus ficticio')[0]!;
    expect(other.props.disabled).toBeUndefined();
    // Um único aviso, em português, com o texto do erro da fila.
    expectRemovalNotice(root, failureMessage);
  });

  it('restores the middle item to its exact original place when the server refuses the delete', async () => {
    const thirdExpense = { id: 'expense-3', description: 'Cafe ficticio', amount: 20, transactionDate: '2026-12-22', category: 'FOOD' };
    server.expenses = [firstExpense, secondExpense, thirdExpense];
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];
    expect(transactionNamesInOrder(root, names)).toEqual(names);

    await pressRemoveAt(root, 1);
    expect(removedIds()).toEqual(['expense-2']);
    expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);
    expect(getAllText(root)).toContain('R$ 143,45');

    await act(async () => {
      deleteDeferred!.resolve('failed');
      await flushMicrotasks();
    });
    expect(transactionNamesInOrder(root, names)).toEqual(names);
    expect(getAllText(root)).toContain('R$ 153,45');
    expect(getAllText(root)).toContain('não sincronizou');
    expectRemovalNotice(root, `Onibus ficticio: ${failureReason}`);
  });

  it('never calls the queue twice when Remover of the SAME item is tapped twice before the screen re-renders, and the neighbor stays intact', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    const first = removeButtons(root)[0]!;

    await act(async () => {
      first.props.onPress?.();
      first.props.onPress?.();
      await flushMicrotasks();
    });
    expect(removedIds()).toEqual(['expense-1']);
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(removedIds()).toEqual(['expense-1']);
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
  });

  it('five quick taps at the same spot with a slow server emit a single request: the same item by its handler, the pixel as the finger delivers it', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    const tapped = removeButtons(root)[0]!;

    // Rajada no MESMO item (handler reaproveitado): um único pedido à fila.
    await act(async () => {
      for (let n = 0; n < 5; n += 1) tapped.props.onPress?.();
      await flushMicrotasks();
    });
    expect(removedIds()).toEqual(['expense-1']);
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');

    // Próximo quadro: o vizinho sobe para o mesmo pixel do dedo, e o botão que está lá agora é o
    // dele. Um toque dentro da janela do toque fantasma (100 ms) é absorvido UMA vez e a tela
    // mostra-o; nenhum segundo pedido à fila.
    layoutRows(root);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    layoutRows(root);
    expect(removedIds()).toEqual(['expense-1']);
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(discreetNoticeText(root)).toContain('Toque em Remover de novo');
    expect(discreetNoticeText(root)).toContain('Onibus ficticio subiu para o lugar do lançamento que saiu');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).toContain('Onibus ficticio');
  });

  it('the ghost-tap window: a touch on the row that rose is absorbed once and shown in a discreet notice, the neighbor is NOT removed and every button looked normal all along', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    expect(removedIds()).toEqual(['expense-1']);
    expect(discreetNoticeText(root)).toBe('');
    // A linha que subiu para o pixel do botão: visual e semanticamente normal.
    const neighborBefore = removeButtons(root)[0]!;
    expect(neighborBefore.props.disabled).toBeUndefined();
    expect(neighborBefore.props.accessibilityState).toBeUndefined();
    expect(neighborBefore.props.accessibilityLabel).toBe('Remover Onibus ficticio');
    expect(neighborBefore.props.hitSlop).toBe(8);

    // 100 ms depois do toque aceite (dentro da janela do toque fantasma de 300 ms), a força no
    // Remover do vizinho que subiu para o mesmo pixel: absorvida UMA vez e mostrada no aviso
    // discreto do rodapé. O vizinho NÃO sai, e nenhum botão mudou de estado nem de aspecto.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    layoutRows(root);
    expect(removedIds()).toEqual(['expense-1']);
    expect(discreetNoticeText(root)).toContain('Toque em Remover de novo');
    expect(discreetNoticeText(root)).toContain('Onibus ficticio subiu para o lugar do lançamento que saiu e não foi removido, para evitar um toque por engano. Toque em Remover de novo para removê-lo.');
    const neighborAfter = removeButtons(root)[0]!;
    expect(neighborAfter.props.disabled).toBeUndefined();
    expect(neighborAfter.props.accessibilityState).toBeUndefined();
    expect(neighborAfter.props.style).toBeUndefined();
    expect(neighborAfter.props.accessibilityLabel).toBe('Remover Onibus ficticio');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(removedIds()).toEqual(['expense-1']);
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('absorption ends on insistence: the touch absorbed once does not rearm the window, and the very next touch on the same row removes it at once', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    // 100 ms depois do toque aceite: o toque na herdeira é absorvido uma vez e anunciado.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    layoutRows(root);
    expect(removedIds()).toEqual(['expense-1']);
    expect(discreetNoticeText(root)).toContain('Toque em Remover de novo');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    // 1 ms depois do toque absorvido (ainda bem dentro dos 300 ms): a janela não rearmou. O
    // utilizador insistiu, e o toque é aceite NA HORA: a herdeira sai.
    deleteDeferred = createDeferred<'done' | 'failed'>();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    layoutRows(root);
    expect(removedIds()).toEqual(['expense-1', 'expense-2']);
    expect(textOfListWithout(root)).not.toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 0,00');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
    expect(removedIds()).toEqual(['expense-1', 'expense-2']);
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('after the ghost-tap window the row that rose is removed by the very first touch, with no notice at all', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    // 300 ms depois do toque aceite a janela do toque fantasma acabou: o toque na herdeira é
    // aceite direto, sem absorção e sem aviso.
    deleteDeferred = createDeferred<'done' | 'failed'>();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      removeButtons(root)[0]!.props.onPress?.();
      await flushMicrotasks();
    });
    layoutRows(root);
    expect(removedIds()).toEqual(['expense-1', 'expense-2']);
    expect(discreetNoticeText(root)).toBe('');
    expect(textOfListWithout(root)).not.toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 0,00');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
    expect(removedIds()).toEqual(['expense-1', 'expense-2']);
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('lets a sequence of different items go one after the other without any wait, each tap removing its own and the total dropping with each', async () => {
    // Três linhas: o item de baixo (que não é herdeiro de nada) é removível na hora; depois o
    // do meio (outra identidade) também. A guarda é só da linha que subiu para o lugar da que
    // saiu, nunca da lista inteira.
    const thirdExpense = { id: 'expense-3', description: 'Cafe ficticio', amount: 20, transactionDate: '2026-12-22', category: 'FOOD' };
    server.expenses = [firstExpense, secondExpense, thirdExpense];
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();
    expect(removeButtons(root)).toHaveLength(3);

    // Topo sai: a herdeira dele (Onibus) fica com a guarda de toque fantasma. A linha de baixo
    // (Cafe, que não subiu para lugar nenhum) sai na hora, mesmo com o envio do topo ainda em
    // voo. Depois do topo sair, os Remover na tela são: índice 0 = Onibus e índice 1 = Cafe.
    await pressRemoveAt(root, 0);
    expect(removedIds()).toEqual(['expense-1']);
    expect(getAllText(root)).toContain('R$ 30,00');
    expect(transactionNamesInOrder(root, ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'])).toEqual(['Onibus ficticio', 'Cafe ficticio']);
    await pressRemoveAt(root, 1);
    expect(removedIds()).toEqual(['expense-1', 'expense-3']);
    expect(getAllText(root)).toContain('R$ 10,00');
    expect(textOfListWithout(root)).not.toContain('Cafe ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(testState.offline.removeEntry).toHaveBeenCalledTimes(2);
    // UX-006: envio online a correr bem, cartão oculto até ao limite declarado.
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pendenciasIconLabel(root)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
    expect(pendenciasIconLabel(root)).toBe('Pendências (2)');

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(getAllText(root)).not.toContain('Removido');
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(testState.alert).not.toHaveBeenCalled();
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
  });

  it('keeps the row hidden and the total coherent when a reload or pull-to-refresh still returns the item during the removal', async () => {
    deleteDeferred = createDeferred<'done' | 'failed'>();
    const root = await renderScreen();

    await pressRemoveAt(root, 0);
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');

    // O servidor ainda devolve o item (a remoção não chegou lá); a cópia local é substituída,
    // mas a linha tocada continua fora da lista e do total.
    const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      refreshControl.props.onRefresh?.();
      await flushMicrotasks();
    });
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    expect(removedIds()).toEqual(['expense-1']);

    await act(async () => {
      deleteDeferred!.resolve('done');
      await flushMicrotasks();
    });
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
  });

  it('brings the item back in place with the total restored and one named notice when the queue call itself rejects before registering anything', async () => {
    let reject!: (error: Error) => void;
    testState.offline.removeEntry.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const root = await renderScreen();
    const names = ['Mercado ficticio', 'Onibus ficticio'];
    expect(transactionNamesInOrder(root, names)).toEqual(names);

    await pressRemoveAt(root, 0);
    // O toque já tira a linha e o valor do total, sem esperar a fila responder.
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(getAllText(root)).toContain('R$ 10,00');
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();

    // A promessa da fila rejeita (nada foi registrado na fila): o item volta na posição original,
    // o total é restaurado e o aviso sai uma única vez, nomeando o lançamento.
    await act(async () => {
      reject(new Error('fila indisponível'));
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(10);
      await flushMicrotasks();
    });
    expect(transactionNamesInOrder(root, names)).toEqual(names);
    expect(getAllText(root)).toContain('Despesas registradas no mês | R$ 133,45');
    expect(getAllText(root)).not.toContain('Despesas registradas no mês | R$ 10,00');
    expectRemovalNotice(root, 'Mercado ficticio: Não foi possível remover agora. O lançamento continua na sua lista; tente de novo.');
    // Sem selo de falha e com o botão normal de volta: a fila não registrou nada, então o item volta limpo.
    expect(textOfListWithout(root)).not.toContain('não sincronizou');
    expect(getAllText(root)).not.toContain('Pendências');
    const back = pressables(root, 'Remover Mercado ficticio')[0]!;
    expect(back.props.disabled).toBeUndefined();
    expect(back.props.accessibilityState).toBeUndefined();
  });

  describe('switching months while a removal is in flight', () => {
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

    it('leaves the new month list clean when the item of the old month is confirmed, and the old month does not overwrite it', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      expect(getAllText(root)).toContain(formatMonth(current));
      expect(getAllText(root)).toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain(olderRow.description);

      await pressRemoveAt(root, 0);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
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
      expect(getAllText(root)).not.toContain('Removendo…');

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
      expect(removeButtons(root).every(button => button.props.disabled === undefined)).toBe(true);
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

      expectRemovalNotice(root, failureMessage);
      expect(getAllText(root)).toContain(formatMonth(previous));
      expect(getAllText(root)).not.toContain(formatMonth(current));
      expect(getAllText(root)).toContain(olderRow.description);
      expect(listText(root)).not.toContain('Mercado ficticio');
      expect(listText(root)).not.toContain('Onibus ficticio');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 42,00');
      expect(readsSince(readsBeforeConfirm).some(url => url.includes(`from=${current}-01`))).toBe(false);

      // Ao voltar para o mês de origem, o lançamento que falhou continua lá, na posição original, com o selo da fila.
      await act(async () => {
        pressedByText(root, '›').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(current));
      expect(listText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | não sincronizou | − R$ 123,45');
      expect(listText(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 133,45');
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(removeButtons(root).every(button => button.props.disabled === undefined)).toBe(true);
    });
  });

  describe('bursts with a fast server (b15 D2 defect): same item blocked, different items each accepted', () => {
    const thirdExpense = { id: 'expense-3', description: 'Cafe ficticio', amount: 20, transactionDate: '2026-12-22', category: 'FOOD' };
    // Total dos três: R$ 153,45. Removido só o primeiro (R$ 123,45), a lista fica com os dois
    // vizinhos e o total em R$ 30,00. No defeito do b15, os toques seguintes levavam também os
    // vizinhos e o total caía para R$ 20,00 ou menos.
    beforeEach(() => {
      server.expenses = [firstExpense, secondExpense, thirdExpense];
      deleteDeferred = null;
    });

    it('taps 0.5 s apart at the same pixel, with the server answering in ~100 ms, remove one line per touch in order and never more than one per touch', async () => {
      const root = await renderScreen();
      expect(getAllText(root)).toContain('R$ 153,45');
      expect(removeButtons(root)).toHaveLength(3);

      // O servidor confirma em ms (gate nulo). O MESMO PIXEL da tela é batido 5 vezes a cada
      // 0,5 s: em cada toque o botão que está lá AGORA (como o dedo entrega) é o do vizinho que
      // subiu. 0,5 s está fora da janela do toque fantasma (300 ms), portanto cada toque remove
      // exactamente a sua linha; depois da terceira não há mais linha para remover.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        removeButtons(root)[0]?.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1']);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      expect(textOfListWithout(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');
      expect(removeButtons(root)).toHaveLength(2);
      expect(discreetNoticeText(root)).toBe('');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        removeButtons(root)[0]?.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1', 'expense-2']);
      expect(textOfListWithout(root)).not.toContain('Onibus ficticio');
      expect(textOfListWithout(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 20,00');
      expect(removeButtons(root)).toHaveLength(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        removeButtons(root)[0]?.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1', 'expense-2', 'expense-3']);
      expect(getAllText(root)).toContain('R$ 0,00');
      expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
      expect(removeButtons(root)).toHaveLength(0);
      // Toques 4 e 5 no mesmo pixel: não há botão nenhum; nada a remover, nada duplicado.
      for (let n = 4; n <= 5; n += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
          removeButtons(root)[0]?.props.onPress?.();
          await flushMicrotasks();
        });
        layoutRows(root);
        expect(removedIds()).toEqual(['expense-1', 'expense-2', 'expense-3']);
        expect(getAllText(root)).toContain('R$ 0,00');
      }
      expect(getAllText(root)).not.toContain('Removido');
      expect(testState.alert).not.toHaveBeenCalled();
      // Nenhum selo e nenhum botão travado em nenhum momento da rajada.
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(removedIds()).toHaveLength(3);
      expect(server.expenses).toEqual([]);
    });

    it('hits on the SAME item handler (duplo disparo do mesmo botão) remove exactly one: 1 DELETE and the neighbors stay', async () => {
      const root = await renderScreen();
      const tapped = removeButtons(root)[0]!;
      await act(async () => {
        for (let n = 0; n < 5; n += 1) tapped.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1']);
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      expect(textOfListWithout(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-2', 'expense-3']);
    });

    it('a rapid sequence on DIFFERENT items in different bands removes each one it touches, immediately, even with the previous send still in flight', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      expect(removeButtons(root)).toHaveLength(3);

      // De baixo para cima: a última linha sai (não tem herdeira); o topo (de outra identidade,
      // não é herdeiro de nada) sai na hora, sem esperar o servidor e com o primeiro envio em voo.
      await pressRemoveAt(root, 2);
      expect(removedIds()).toEqual(['expense-3']);
      expect(getAllText(root)).toContain('R$ 133,45');
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-3', 'expense-1']);
      expect(getAllText(root)).toContain('R$ 10,00');
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
      expect(textOfListWithout(root)).not.toContain('Cafe ficticio');
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      // Cada item tem o seu pedido e as pendências mostram os dois (passado o limite do envio, UX-006).
      expect(testState.offline.removeEntry).toHaveBeenCalledTimes(2);
      expect(getAllText(root)).not.toContain('Pendências');
      expect(pendenciasIconLabel(root)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
      expect(pendenciasIconLabel(root)).toBe('Pendências (2)');

      await act(async () => {
        deleteDeferred!.resolve('done');
        await flushMicrotasks();
      });
      expect(server.expenses.map(item => item.id)).toEqual(['expense-2']);
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(testState.alert).not.toHaveBeenCalled();
    });

    it('a touch on another row right after the first one is accepted at once; only the row that rose gets the single absorbed ghost tap', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1']);
      expect(getAllText(root)).not.toContain('Removido');
      // Linhas agora: Onibus (a que subiu, com a guarda de toque fantasma) e Cafe (outra linha).
      // O toque na herdeira, 100 ms depois, é absorvido UMA vez e anunciado (não sai).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
        removeButtons(root)[0]?.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1']);
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      expect(discreetNoticeText(root)).toContain('Onibus ficticio subiu para o lugar do lançamento que saiu');
      // O toque na outra linha (Cafe) é aceito na hora, mesmo com o envio do topo em voo e com a
      // guarda da herdeira ainda viva: a guarda é da identidade que subiu, não da coordenada.
      await tapRemoveAt(root, 1);
      expect(removedIds()).toEqual(['expense-1', 'expense-3']);
      expect(textOfListWithout(root)).not.toContain('Cafe ficticio');
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 10,00');
      // A guarda da herdeira já caiu no toque absorvido (não rearma): o toque seguinte em Onibus
      // é aceito na hora, dentro ou fora da janela.
      deleteDeferred = createDeferred<'done' | 'failed'>();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1', 'expense-3', 'expense-2']);
      expect(getAllText(root)).toContain('R$ 0,00');
      await act(async () => {
        deleteDeferred!.resolve('done');
        await flushMicrotasks();
      });
      expect(server.expenses).toEqual([]);
      expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
    });

    it('keeps the total coherent with what is visible during and after the removal', async () => {
      const root = await renderScreen();
      expect(getAllText(root)).toContain('R$ 153,45');

      await pressRemoveAt(root, 0);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      expect(textOfListWithout(root)).toContain('Cafe ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');
      expect(getAllText(root)).not.toContain('R$ 153,45');

      await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flushMicrotasks(); });
      expect(getAllText(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 30,00');
    });

    it('restores the item to its original position with a single notice when the server refuses the delete during a burst', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];

      await pressRemoveAt(root, 0);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).toContain('R$ 30,00');

      // 100 ms depois do toque aceite, o pixel batido de novo (o botão que está lá agora, o
      // vizinho que subiu): toque fantasma dentro da janela de 300 ms, absorvido UMA vez e
      // anunciado no aviso discreto. O vizinho não sai.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
        removeButtons(root)[0]?.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1']);
      expect(discreetNoticeText(root)).toContain('Onibus ficticio subiu para o lugar do lançamento que saiu');

      await act(async () => {
        deleteDeferred!.resolve('failed');
        await flushMicrotasks();
      });
      layoutRows(root);
      // De volta na posição original, no total, com o selo e um único aviso.
      expect(transactionNamesInOrder(root, names)).toEqual(names);
      expect(getAllText(root)).toContain('Mercado ficticio | 24/12/2026 · Alimentação | não sincronizou | − R$ 123,45');
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(getAllText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 153,45');
      expectRemovalNotice(root, failureMessage);
      // A linha que falhou não oferece Editar/Remover na lista: as ações ficam nas Pendências.
      expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
      expect(removeButtons(root)).toHaveLength(2);
      expect(removeButtons(root).every(button => button.props.disabled === undefined)).toBe(true);

      // A remoção falhou e a linha voltou para o lugar: a guarda que ela tinha armado para a
      // herdeira caiu. O item seguinte já pode ser removido normalmente, sem espera.
      deleteDeferred = createDeferred<'done' | 'failed'>();
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1', 'expense-2']);
    });

    it('when a removal fails and the item comes back, the row that had risen is released at once: no ghost-tap absorption is left behind', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];

      // Toque aceite às 0 ms: Onibus (herdeira) fica com a guarda até 300 ms.
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1']);
      // O servidor recusa aos 50 ms: Mercado volta com o selo, no lugar original.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
        deleteDeferred!.resolve('failed');
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(transactionNamesInOrder(root, names)).toEqual(names);
      expect(removedIds()).toEqual(['expense-1']);
      // 60 ms: ainda bem dentro dos 300 ms, mas a guarda caiu com a falha. O toque em Onibus
      // (index 0 dos Remover: Mercado, com selo, não oferece Remover) é aceite direto.
      deleteDeferred = createDeferred<'done' | 'failed'>();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1', 'expense-2']);
      expect(textOfListWithout(root)).not.toContain('Onibus ficticio');
      expect(discreetNoticeText(root)).not.toContain('Onibus ficticio subiu');
      await act(async () => {
        deleteDeferred!.resolve('done');
        await flushMicrotasks();
      });
      expect(server.expenses.map(item => item.id)).toEqual(['expense-1', 'expense-3']);
    });

    it('names the failed entry in the notice and returns only that item when another removal is confirmed', async () => {
      // Duas remoções em voo: expense-1 (topo) confirma; expense-3 (última) é recusada.
      const pending = new Map<string, OfflineItem>();
      const publish = () => setOffline({ items: [...pending.values()] });
      const finishFirst = createDeferred<void>();
      const refuseSecond = createDeferred<void>();
      testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
        const id = `delete:queue-${serverId}`;
        const base = pendingDelete({ id, resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt });
        pending.set(id, base);
        publish();
        if (serverId === 'expense-1') {
          await finishFirst.promise;
          pending.delete(id);
          server.expenses = server.expenses.filter(item => item.id !== serverId);
          publish();
          return 'done';
        }
        await refuseSecond.promise;
        pending.set(id, { ...base, status: 'failed', attempts: 1, errorKind: 'terminal', error: failureReason });
        publish();
        return 'failed';
      });
      const root = await renderScreen();
      // Topo e, logo depois, a última linha (que não é herdeira de nada): as duas aceitas na hora.
      await pressRemoveAt(root, 0);
      await pressRemoveAt(root, 1);
      expect(removedIds()).toEqual(['expense-1', 'expense-3']);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
      expect(textOfListWithout(root)).not.toContain('Cafe ficticio');
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      expect(getAllText(root)).toContain('R$ 10,00');
      expect(removeButtons(root)).toHaveLength(1);

      await act(async () => {
        finishFirst.resolve();
        await flushMicrotasks();
      });
      // A confirmada não volta: só a linha da recusada aparece, com o aviso nomeando ela.
      await act(async () => {
        refuseSecond.resolve();
        await flushMicrotasks();
      });
      layoutRows(root);
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];
      expect(transactionNamesInOrder(root, names)).toEqual(['Onibus ficticio', 'Cafe ficticio']);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
      expect(textOfListWithout(root)).toContain('Cafe ficticio | 22/12/2026 · Alimentação | não sincronizou');
      expect(getAllText(root)).toContain('R$ 30,00');
      expectRemovalNotice(root, `Cafe ficticio: ${failureReason}`);
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(getAllText(root)).not.toContain('Removido');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-2', 'expense-3']);
    });

    it('removing the middle item takes only it out, keeps the order of the others and the total without it', async () => {
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];
      expect(transactionNamesInOrder(root, names)).toEqual(names);

      await pressRemoveAt(root, 1);
      expect(removedIds()).toEqual(['expense-2']);

      // Saída imediata: Novo | Velho. Sem linha esmaecida, sem selo, sem espaço reservado.
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).not.toContain('Removido');
      expect(transactionListText(root)).not.toContain('Removendo…');
      expect(removeButtons(root)).toHaveLength(2);
      expect(removeButtons(root).every(button => button.props.disabled === undefined)).toBe(true);
      expect(getAllText(root)).toContain('R$ 143,45');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-1', 'expense-3']);

      await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flushMicrotasks(); });
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);
      expect(transactionListText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 143,45');
    });

    it('removing the last item takes only it out and keeps the newest two in place', async () => {
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];

      await pressRemoveAt(root, 2);
      expect(removedIds()).toEqual(['expense-3']);

      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio']);
      expect(transactionListText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 133,45');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-1', 'expense-2']);

      await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flushMicrotasks(); });
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Onibus ficticio']);
      expect(transactionListText(root)).not.toContain('Removido');
      expect(getAllText(root)).toContain('R$ 133,45');
    });

    it('does not resurrect the removed row when a pull-to-refresh comes back before or after the server confirms', async () => {
      const root = await renderScreen();
      const names = ['Mercado ficticio', 'Onibus ficticio', 'Cafe ficticio'];

      await pressRemoveAt(root, 1);
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);

      // O servidor ainda devolve o item: a linha tocada continua fora da lista e do total.
      const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
      await act(async () => {
        refreshControl.props.onRefresh?.();
        await flushMicrotasks();
      });
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);
      expect(getAllText(root)).toContain('R$ 143,45');

      // O servidor confirma e some com o item; nova reconsulta não traz nada de volta.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        refreshControl.props.onRefresh?.();
        await flushMicrotasks();
      });
      expect(transactionNamesInOrder(root, names)).toEqual(['Mercado ficticio', 'Cafe ficticio']);
      expect(getAllText(root)).toContain('R$ 143,45');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-1', 'expense-3']);
    });

    it('does not leave a stuck badge or a missing row when the screen is left and mounted again', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');

      await act(async () => {
        root.unmount();
      });
      roots.splice(roots.indexOf(root), 1);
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
      expect(removeButtons(again).every(button => button.props.disabled === undefined)).toBe(true);
      expect(testState.alert).not.toHaveBeenCalled();
    });
  });

  describe('changing months right after a removal', () => {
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

    it('shows nothing from the old month in the new month and lets the new month item be removed normally', async () => {
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
      expect(getAllText(root)).toContain('R$ 10,00');
      expect(getAllText(root)).not.toContain('Removido');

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
      expect(olderButtons[0]!.props.disabled).toBeUndefined();

      // Sem espera nenhuma, o item do outro mês é removível normalmente (a proteção é por item,
      // e o item protegido era de outro mês).
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1', 'expense-old']);
      expect(textOfListWithout(root)).not.toContain(olderRow.description);
      expect(getAllText(root)).toContain('R$ 0,00');
      expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
      expect(getAllText(root)).not.toContain('Removido');
    });
  });

    it('keeps the month list exactly where it was: Pendências is a discreet icon in the header row (no big card pushing the list) and the tap opens the list with all info and actions', async () => {
      // Pedido do Matheus (b27): o cartão grande de Pendências saiu do fluxo. O que existe é um ícone
      // discreto no canto superior direito, na MESMA linha do Brand (que já existia), com contador.
      // Com pendências, o empilhamento do ecrã (filhos diretos de Screen, fora a camada sobreposta
      // da lista aberta) tem os mesmos blocos, nos mesmos lugares; as linhas do mês são idênticas
      // às de zero pendências; o texto do ecrã só ganha o número do contador dentro do cabeçalho.
      // A lista abre por cima, ao toque, com tudo o que o cartão antigo mostrava. O y do primeiro
      // lançamento (0 px entre sem e com pendência) é medido no M30 pelo QA Executor.
      const kids = (root: Root): TestInstance[] => root.container
        .queryAll(instance => instance.type === 'Screen', { includeSelf: true })[0]!
        .children.filter((child): child is TestInstance => typeof child !== 'string' && child != null && child.type !== 'RefreshControl' && child.props.testID !== 'pendencias-lista' && child.props.pointerEvents !== 'box-none');
      const plain = (node: TestInstance): string => getTextContent(node).replace(/\u00a0/g, ' ');
      /** Texto do ecrã em ordem, do topo até à lista do mês (inclusive), sem o número do contador que vive no ícone do cabeçalho. */
      const textsWithoutCounter = (root: Root): string[] => {
        const parts = getAllText(root).split(' | ');
        const cut = parts.findIndex(part => part.includes('Orçamento mensal'));
        const visible = cut < 0 ? parts : parts.slice(0, cut);
        return visible.filter((part, index) => !(index > 0 && visible[index - 1] === 'Control' && /^\d+$/.test(part)));
      };
      /** Posição no empilhamento do cabeçalho, do hero e do cartão da lista (pelos filhos diretos de Screen). */
      const stack = (root: Root) => {
        const list = kids(root);
        const title = list.findIndex(node => plain(node) === 'Lançamentos do mês');
        return {
          size: list.length,
          header: plain(list[0]!),
          hero: list.findIndex(node => node.type === 'View' && plain(node).includes('Despesas registradas no mês')),
          // O cartão da lista é o irmão logo depois do título "Lançamentos do mês".
          list: title + 1,
          // Nenhum bloco de cartão de Pendências no fluxo: o antigo testID não existe em lugar nenhum.
          pending: list.findIndex(node => node.props.testID === 'pendencias' || plain(node).startsWith('Pendências (')),
          // Tipos e textos dos blocos até o título da lista (topo, hero, Importar PDF, título).
          before: list.slice(0, title + 1).map(node => String(node.type) + '|' + plain(node)),
        };
      };
      /** Filhos diretos do cartão da lista (as linhas do mês, ou a mensagem de lista vazia). */
      const listCard = (root: Root): TestInstance => kids(root)[stack(root).list]!;
      const monthRows = (root: Root): string[] => listCard(root).children
        .filter((child): child is TestInstance => typeof child !== 'string' && child != null)
        .map(child => plain(child));

      const root = await renderScreen();
      const without = stack(root);
      expect(without.header).toBe('FinanceControl');
      expect(without.hero).toBeGreaterThanOrEqual(0);
      expect(without.list).toBeGreaterThan(without.hero);
      expect(without.pending).toBe(-1);
      // 0 pendências: nenhum ícone, nenhum contador, nenhum texto de Pendências no ecrã.
      expect(pendenciasIcon(root)).toBeNull();
      expect(getAllText(root)).not.toContain('Pendências');
      // 0 pendências: topo + hero + Importar PDF + título + as duas linhas do mês, nesta ordem.
      expect(textsWithoutCounter(root)).toEqual([
        'Finance', 'Control', 'Finanças', 'Lançamentos, orçamento, metas e projeções.',
        'Despesas registradas no mês', 'R$ 133,45', '‹', formatMonth(localMonth()), '›', 'Importar PDF',
        'Lançamentos do mês',
        'Mercado ficticio', '24/12/2026 · Alimentação', '− R$ 123,45', 'Editar', 'Remover',
        'Onibus ficticio', '23/12/2026 · Transporte', '− R$ 10,00', 'Editar', 'Remover',
      ]);
      const baseline = textsWithoutCounter(root);
      const rowsWithout = monthRows(root);
      expect(rowsWithout).toEqual([
        'Mercado ficticio24/12/2026 · Alimentação− R$ 123,45EditarRemover',
        'Onibus ficticio23/12/2026 · Transporte− R$ 10,00EditarRemover',
      ]);

      // 1 pendência que não altera o mês (criação local de outro mês).
      const nextMonthCreate = localCreate({
        id: 'local:2',
        payload: { description: 'Viagem ficticia', amount: 300, transactionDate: `${shiftMonth(localMonth(), 1)}-10`, category: 'LEISURE' },
      });
      await act(async () => {
        setOffline({ items: [nextMonthCreate] });
        await flushMicrotasks();
      });
      // UX-006: envio online a correr bem, ícone oculto até ao limite declarado.
      expect(getAllText(root)).not.toContain('Pendências');
      expect(pendenciasIconLabel(root)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
      const one = stack(root);
      // Nenhum bloco novo no empilhamento: o hero, a lista e o resto ficam nos mesmos índices.
      expect(one.size).toBe(without.size);
      expect(one.hero).toBe(without.hero);
      expect(one.list).toBe(without.list);
      expect(one.pending).toBe(-1);
      // Os blocos até ao título são os mesmos, exceto o primeiro (o cabeçalho ganha o ícone com o contador).
      expect(one.before.slice(1)).toEqual(without.before.slice(1));
      expect(without.before[0]).toBe('View|FinanceControl');
      expect(one.before[0]).toBe('View|FinanceControl1');
      // O contador diz 1 e o ícone está DENTRO da linha do cabeçalho que já existia.
      expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
      expect(pendenciasIcon(root)!.parent).toBe(kids(root)[0]);
      // Fora o número do contador, o texto do ecrã é exatamente o mesmo de 0 pendências.
      expect(textsWithoutCounter(root)).toEqual(baseline);
      // As linhas do mês são renderizadas exatamente iguais às de 0 pendências: elas não se movem.
      expect(monthRows(root)).toEqual(rowsWithout);
      // A lista está fechada: nada do conteúdo dela está no ecrã antes do toque.
      expect(pendenciasSheet(root)).toBeNull();
      expect(getAllText(root)).not.toContain('Viagem ficticia');
      // O toque no ícone abre a lista com o item e o seu estado.
      await openPendencias(root);
      let pend = pendenciasText(root);
      expect(pend).toContain('Pendências (1)');
      expect(pend).toContain('Viagem ficticia');
      expect(pend).toContain('Despesa · R$ 300,00 · ');
      expect(pend).toContain('aguardando sincronizar');
      // Abrir a lista não muda o empilhamento nem as linhas por baixo.
      expect(monthRows(root)).toEqual(rowsWithout);
      expect(stack(root).hero).toBe(without.hero);
      await closePendencias(root);
      expect(pendenciasSheet(root)).toBeNull();

      // N pendências (3): uma criação de outro mês, uma remoção que falhou e uma em conflito.
      // Nenhuma tira linha do mês nem muda o empilhamento. Os três estados (aguardando, não
      // sincronizou, conflito) e as três ações (Tentar de novo, Descartar, Resolver conflito)
      // continuam na lista que o ícone abre.
      const remoteFailed = pendingDelete({
        id: 'delete:2', serverId: 'expense-remoto', summary: { description: 'Remoto ficticio', amount: 55, transactionDate: '2026-11-20' },
        status: 'failed', attempts: 4, error: 'O servidor recusou a remoção.', errorKind: 'terminal',
      });
      const remoteConflict = pendingDelete({
        id: 'delete:3', serverId: 'expense-conflito', summary: { description: 'Conflito ficticio', amount: 70, transactionDate: '2026-11-19' },
        status: 'failed', attempts: 1, errorKind: 'conflict', error: 'Este lançamento mudou em outro aparelho.',
        conflict: { itemId: 'delete:3', local: { description: 'Conflito ficticio', amount: 70, transactionDate: '2026-11-19' }, server: { description: 'Conflito do servidor', amount: 80, transactionDate: '2026-11-18', category: 'OTHER' }, serverUpdatedAt: '2026-12-24T13:00:00Z' },
      });
      await act(async () => {
        setOffline({ items: [nextMonthCreate, remoteFailed, remoteConflict], online: false, offline: true });
        await flushMicrotasks();
      });
      const many = stack(root);
      expect(many.header).toBe('FinanceControl3');
      expect(many.hero).toBe(without.hero);
      expect(many.list).toBe(without.list);
      expect(many.pending).toBe(-1);
      expect(many.before.slice(1)).toEqual(without.before.slice(1));
      // N pendências continuam sendo UM ícone na linha do cabeçalho, sem bloco novo. Os outros filhos
      // a mais ficam todos no fim da tela, depois do orçamento: o diálogo de conflito (abre sozinho
      // quando a remoção em conflito chega) e o aviso único do design system para a remoção que
      // falhou (nomeia o lançamento). Nenhum deles entra na lista nem acima dela.
      expect(many.size).toBe(without.size + 2);
      const tail = kids(root).slice(-2);
      expect(tail.map(node => String(node.type))).toEqual(['Modal', 'Modal']);
      expect(getTextContent(tail[0]!)).toContain('Remoção em conflito');
      expect(getTextContent(tail[1]!)).toContain('Não foi possível remover o lançamento');
      expect(getTextContent(tail[1]!)).toContain('Remoto ficticio: O servidor recusou a remoção.');
      expect(testState.alert).not.toHaveBeenCalled();
      // Fora o contador, o texto do ecrã (com a lista fechada) é o mesmo de 0 pendências.
      expect(textsWithoutCounter(root)).toEqual(baseline);
      expect(monthRows(root)).toEqual(rowsWithout);
      expect(getAllText(root)).toContain('R$ 133,45');
      expect(pendenciasIconLabel(root)).toBe('Pendências (3)');
      // A lista abre com o toque no ícone e traz os três itens, os estados e as ações.
      await openPendencias(root);
      pend = pendenciasText(root);
      expect(pend).toContain('Pendências (3)');
      expect(pend).toContain('Viagem ficticia');
      expect(pend).toContain('aguardando sincronizar');
      expect(pend).toContain('Remover: Remoto ficticio');
      expect(pend).toContain('Remover: Conflito ficticio');
      expect(pend).toContain('não sincronizou');
      expect(pend).toContain('conflito');
      expect(pend).toContain('O servidor recusou a remoção.');
      expect(pressables(root, 'Tentar de novo: Remover: Remoto ficticio')).toHaveLength(1);
      expect(pressables(root, 'Descartar: Remover: Remoto ficticio')).toHaveLength(1);
      expect(pressables(root, 'Resolver conflito: Remover: Conflito ficticio')).toHaveLength(1);
      await closePendencias(root);
      // De volta a 0 pendências, a tela é exatamente a de antes, e o ícone some sozinho.
      await act(async () => {
        setOffline({ items: [], online: true });
        await flushMicrotasks();
      });
      const cleared = stack(root);
      expect(cleared.header).toBe('FinanceControl');
      expect(cleared.hero).toBe(without.hero);
      expect(cleared.list).toBe(without.list);
      expect(cleared.before).toEqual(without.before);
      expect(cleared.pending).toBe(-1);
      expect(pendenciasIcon(root)).toBeNull();
      expect(textsWithoutCounter(root)).toEqual(baseline);
      expect(monthRows(root)).toEqual(rowsWithout);
    });

    it('keeps the month arrows, Editar and Importar PDF working while a removal is in flight: switching months clears the heir guard so the other month list is free at once', async () => {
      server.monthly = { [localMonth()]: [firstExpense, secondExpense], [shiftMonth(localMonth(), -1)]: [] };
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1']);
      expect(textOfListWithout(root)).toContain('Onibus ficticio');

      // Trocar o mês continua funcionando normalmente durante o envio.
      await act(async () => {
        pressedByText(root, '‹').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(shiftMonth(localMonth(), -1)));
      await act(async () => {
        pressedByText(root, '›').props.onPress?.();
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain(formatMonth(localMonth()));
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      // O toque fora da lista (seta de mês) é deliberado e o mês novo é outra lista: a guarda
      // da herdeira do mês anterior não vale aqui, então o vizinho sai na hora.
      await act(async () => {
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1', 'expense-2']);
      expect(textOfListWithout(root)).toContain('Nenhum lançamento neste mês.');
      // Importar PDF e Editar nunca são engolidos por remoção nenhuma (Editar já não existe com a
      // lista vazia; o mês trocado volta a oferecer linhas).
      await tap(root, 'Importar PDF');
      expect(testState.push).toHaveBeenCalledWith('/import-pdf');
      await act(async () => {
        pressedByText(root, '‹').props.onPress?.();
        await flushMicrotasks();
        pressedByText(root, '›').props.onPress?.();
        await flushMicrotasks();
      });
      await tap(root, 'Importar PDF');
      expect(testState.push).toHaveBeenCalledTimes(2);
    });

    it('keeps the sequence going on the device clock while a slow server has not answered: a ghost tap is absorbed once, the next touch removes even with the first DELETE still in flight', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(removedIds()).toEqual(['expense-1']);
      // Servidor lento, que ainda não respondeu. 100 ms depois do toque aceite, o toque no pixel
      // da linha que subiu é absorvido uma vez (toque fantasma) e anunciado.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1']);
      expect(discreetNoticeText(root)).toContain('Onibus ficticio subiu para o lugar do lançamento que saiu');
      // 1 ms depois do toque absorvido (bem dentro da janela de 300 ms): a janela não rearmou.
      // O utilizador insistiu: o vizinho sai na hora, sem esperar o primeiro DELETE responder.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root);
      expect(removedIds()).toEqual(['expense-1', 'expense-2']);
      expect(textOfListWithout(root)).toContain('Nenhum lançamento neste mês.');
      // Os dois seguem na fila; quando o servidor responde, os dois saem das Pendências.
      await act(async () => {
        deleteDeferred!.resolve('done');
        await flushMicrotasks();
      });
      expect(getAllText(root)).toContain('R$ 0,00');
      expect(testState.alert).not.toHaveBeenCalled();
    });

    it('the sequence of five distinct rows at a deliberate pace (0.45 s apart) removes five different lines in a row, with no absorption, and the sixth line still offers Remover', async () => {
      const six = Array.from({ length: 6 }, (_, n) => ({
        id: `expense-seq-${n + 1}`,
        description: `Linha ficticia ${n + 1}`,
        amount: n + 1,
        transactionDate: `2026-12-${String(24 - n).padStart(2, '0')}`,
        category: 'OTHER',
      }));
      server.expenses = six;
      deleteDeferred = null;
      const root = await renderScreen();
      expect(removeButtons(root)).toHaveLength(6);
      expect(getAllText(root)).toContain('R$ 21,00');

      // O dedo continua no mesmo pixel (o Remover do topo); a lista fecha e a linha seguinte sobe
      // para lá. 450 ms entre toques: fora da janela do toque fantasma (300 ms) e dentro do que
      // o Matheus faz — cada toque é deliberado e remove a sua linha, sem absorção nenhuma.
      for (let n = 1; n <= 5; n += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(450);
          removeButtons(root)[0]!.props.onPress?.();
          await flushMicrotasks();
        });
        layoutRows(root);
        expect(removedIds()).toEqual(six.slice(0, n).map(item => item.id));
        expect(textOfListWithout(root)).not.toContain(`Linha ficticia ${n} |`);
        expect(getAllText(root)).toContain(`R$ ${21 - (n * (n + 1)) / 2},00`);
        expect(discreetNoticeText(root)).toBe('');
      }
      // A sexta linha continua lá, íntegra, e removível (o Remover dela está normal).
      expect(transactionNamesInOrder(root, six.map(item => item.description))).toEqual(['Linha ficticia 6']);
      expect(removeButtons(root)).toHaveLength(1);
      expect(removeButtons(root)[0]!.props.accessibilityLabel).toBe('Remover Linha ficticia 6');
      expect(removeButtons(root)[0]!.props.disabled).toBeUndefined();
      expect(removeButtons(root)[0]!.props.accessibilityState).toBeUndefined();
      // O servidor concorda: cinco DELETE, um por linha, sem duplicados nem fantasmas.
      expect(removedIds()).toEqual(six.slice(0, 5).map(item => item.id));
      expect(new Set(removedIds()).size).toBe(5);
      expect(server.expenses.map(item => item.id)).toEqual(['expense-seq-6']);
      expect(getAllText(root)).toContain('R$ 6,00');
    });

    it('a quick touch rhythm (0.2 s apart, inside the ghost window) never stalls: at most every other touch is absorbed, each one is announced, and every absorbed touch is followed by a removal', async () => {
      const six = Array.from({ length: 6 }, (_, n) => ({
        id: `expense-fast-${n + 1}`,
        description: `Rapida ficticia ${n + 1}`,
        amount: 5,
        transactionDate: `2026-12-${String(24 - n).padStart(2, '0')}`,
        category: 'OTHER',
      }));
      server.expenses = six;
      deleteDeferred = null;
      const root = await renderScreen();
      expect(removeButtons(root)).toHaveLength(6);

      // 12 toques no mesmo pixel, 200 ms entre eles (mais rápido do que qualquer dedo humano, e
      // bem dentro da janela do toque fantasma). Regra: um toque absorvido nunca é em silêncio
      // (aviso discreto nomeando a linha que subiu), nunca é absorvido duas vezes seguidas, e a
      // sequência não trava: cada toque absorvido é seguido de uma remoção.
      const accepted: string[] = [];
      let absorbed = 0;
      for (let k = 0; k < 12; k += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(200);
          removeButtons(root)[0]?.props.onPress?.();
          await flushMicrotasks();
        });
        layoutRows(root);
        const after = removedIds();
        if (after.length > accepted.length) {
          accepted.push(after[after.length - 1]!);
          expect(after.length).toBe(accepted.length);
        } else if (after.length < 6) {
          absorbed += 1;
          expect(discreetNoticeText(root)).toContain('subiu para o lugar do lançamento que saiu');
          expect(discreetNoticeText(root)).toContain('Toque em Remover de novo');
        }
      }
      // 12 toques: o primeiro aceito, depois alternam absorvido/aceito. Seis linhas removidas, em
      // ordem, até não haver mais linha; os toques restantes não têm o que remover. Cinco toques
      // absorvidos, todos anunciados — nunca dois seguidos, nunca em silêncio.
      expect(absorbed).toBe(5);
      expect(accepted).toEqual(six.map(item => item.id));
      expect(removedIds()).toEqual(six.map(item => item.id));
      expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
      expect(getAllText(root)).toContain('R$ 0,00');
      expect(server.expenses).toEqual([]);
      expect(testState.alert).not.toHaveBeenCalled();
    });

    it('when one removal in the sequence is refused by the server, the others still go at once and the failed one comes back with its badge and no Remover', async () => {
      const five = Array.from({ length: 5 }, (_, n) => ({
        id: `expense-fail-${n + 1}`,
        description: `Sequencia ficticia ${n + 1}`,
        amount: 10,
        transactionDate: `2026-12-${String(24 - n).padStart(2, '0')}`,
        category: 'OTHER',
      }));
      server.expenses = five;
      // O servidor recusa a remoção da terceira linha; as outras confirmam na hora.
      const pending = new Map<string, OfflineItem>();
      const publish = () => setOffline({ items: [...pending.values()] });
      testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
        const id = `delete:queue-${serverId}`;
        const base = pendingDelete({ id, resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt });
        if (serverId === 'expense-fail-3') {
          pending.set(id, { ...base, status: 'failed', attempts: 1, errorKind: 'terminal', error: failureReason });
          publish();
          return 'failed';
        }
        server.expenses = server.expenses.filter(item => item.id !== serverId);
        return 'done';
      });
      const root = await renderScreen();
      expect(removeButtons(root)).toHaveLength(5);
      // Ritmo deliberado de 0,45 s: cinco toques no mesmo pixel, cinco linhas distintas.
      for (let n = 0; n < 5; n += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(450);
          removeButtons(root)[0]?.props.onPress?.();
          await flushMicrotasks();
        });
        layoutRows(root);
      }
      // A recusada voltou para o lugar, com selo e sem Remover; as outras quatro seguiram na
      // sequência e não voltaram. Nada foi duplicado.
      expect(removedIds()).toEqual(five.map(item => item.id));
      expect(new Set(removedIds()).size).toBe(5);
      expect(transactionNamesInOrder(root, five.map(item => item.description))).toEqual(['Sequencia ficticia 3']);
      expect(textOfListWithout(root)).toContain('Sequencia ficticia 3 | 22/12/2026 · Outros | não sincronizou | − R$ 10,00');
      expect(pressables(root, 'Remover Sequencia ficticia 3')).toHaveLength(0);
      expect(removeButtons(root)).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(6000); await flushMicrotasks(); });
      expect(getAllText(root)).toContain('não sincronizou');
      expect(getAllText(root)).toContain('R$ 10,00');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-fail-3']);
    });

    it('a removal whose queue call never settles does not hold the neighbours: five touches in a row still remove five lines while the first send is in flight', async () => {
      const seven = Array.from({ length: 7 }, (_, n) => ({
        id: `expense-wait-${n + 1}`,
        description: `Espera ficticia ${n + 1}`,
        amount: 3,
        transactionDate: `2026-12-${String(24 - n).padStart(2, '0')}`,
        category: 'OTHER',
      }));
      server.expenses = seven;
      // Cada remoção fica pendente na fila até o gate abrir: nenhum DELETE responde enquanto a
      // sequência acontece (fila real: publica o item como pendente e só depois resolve).
      const pending = new Map<string, OfflineItem>();
      const publish = () => setOffline({ items: [...pending.values()] });
      const gate = createDeferred<'done' | 'failed'>();
      testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
        const id = `delete:queue-${serverId}`;
        pending.set(id, pendingDelete({ id, resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt }));
        publish();
        await gate.promise;
        server.expenses = server.expenses.filter(item => item.id !== serverId);
        pending.delete(id);
        publish();
        return 'done';
      });
      const root = await renderScreen();
      // Cinco toques no mesmo pixel a 0,45 s: as cinco primeiras linhas saem do ecrã ANTES de o
      // primeiro DELETE responder (o gate continua fechado). A sexta e a sétima ficam.
      for (let n = 1; n <= 5; n += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(450);
          removeButtons(root)[0]!.props.onPress?.();
          await flushMicrotasks();
        });
        layoutRows(root);
        expect(removedIds()).toEqual(seven.slice(0, n).map(item => item.id));
        expect(textOfListWithout(root)).not.toContain(`Espera ficticia ${n} |`);
      }
      expect(transactionNamesInOrder(root, seven.map(item => item.description))).toEqual(['Espera ficticia 6', 'Espera ficticia 7']);
      expect(removeButtons(root)).toHaveLength(2);
      expect(getAllText(root)).toContain('R$ 6,00');
      expect(discreetNoticeText(root)).toBe('');
      // Agora o servidor responde a todos: a fila drena, os cinco saem das Pendências e o
      // servidor concorda com o ecrã (sem fantasmas nem zombies).
      expect(pending.size).toBe(5);
      await act(async () => {
        gate.resolve('done');
        await flushMicrotasks();
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flushMicrotasks(); });
      expect(getAllText(root)).not.toContain('Pendências');
      expect(server.expenses.map(item => item.id)).toEqual(['expense-wait-6', 'expense-wait-7']);
    });

    it('rows of different heights: after a tall row leaves, the other row that merely sits under the freed pixel is removed at once; only the row that rose gets the single absorbed ghost tap', async () => {
      // Alturas reais do aparelho: a linha do topo tem descrição longa (dois parágrafos de texto,
      // 140 dp); a que sobe tem uma linha (88 dp); a seguinte, 88 dp. Removida a do topo, a que
      // sobe ocupa 0..88 e a seguinte 88..176. A faixa que a removida deixou (0..140) cobre parte
      // da terceira linha: na protecção antiga por coordenada, tocar na terceira (que não subiu)
      // era absorvido à toa. Aqui a protecção é a identidade da que subiu.
      const tall = { id: 'expense-tall', description: 'Compra ficticia com descricao longa que ocupa duas linhas no aparelho', amount: 40, transactionDate: '2026-12-24', category: 'OTHER' };
      const riser = { id: 'expense-riser', description: 'Onibus ficticio', amount: 10, transactionDate: '2026-12-23', category: 'TRANSPORT' };
      const other = { id: 'expense-other', description: 'Cafe ficticio', amount: 20, transactionDate: '2026-12-22', category: 'FOOD' };
      server.expenses = [tall, riser, other];
      deleteDeferred = null;
      const root = await renderScreen();
      layoutRows(root, [140, 88, 88]);
      expect(removeButtons(root)).toHaveLength(3);

      // Toque 1: sai a linha alta. A que subiu (riser) fica com a guarda de toque fantasma; a
      // outra (other) não é herdeira nenhuma.
      await pressRemoveAt(root, 0);
      layoutRows(root, [88, 88]);
      expect(removedIds()).toEqual(['expense-tall']);
      // Toque 2, 100 ms depois, em `other` (índice 1: 88..176): aceite NA HORA, apesar de a faixa
      // deixada pela linha alta (0..140) se sobrepor à dele.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
        removeButtons(root)[1]!.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root, [88]);
      expect(removedIds()).toEqual(['expense-tall', 'expense-other']);
      expect(textOfListWithout(root)).not.toContain('Cafe ficticio');
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      expect(discreetNoticeText(root)).toBe('');
      // Toque 3, 1 ms depois, na que subiu (agora índice 0): o único absorvido, uma vez, com
      // aviso nomeando-a.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      expect(removedIds()).toEqual(['expense-tall', 'expense-other']);
      expect(discreetNoticeText(root)).toContain('Onibus ficticio subiu para o lugar do lançamento que saiu');
      // Toque 4: insistiu, sai. Servidor com as três remoções, uma cada.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      expect(removedIds()).toEqual(['expense-tall', 'expense-other', 'expense-riser']);
      expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
      expect(server.expenses).toEqual([]);
    });

    it('rows of different heights: the row that rose is still protected in the ghost window even when a taller line sits above it', async () => {
      // Linha do topo normal (88 dp), a seguir uma linha com selo (mais alta, 120 dp) e outra
      // normal. Removida a do topo, quem sobe é a do selo. O toque fantasma nela é absorvido uma
      // vez; a linha de baixo, que também encostou na faixa liberada, não.
      const top = { id: 'expense-top', description: 'Mercado ficticio', amount: 30, transactionDate: '2026-12-24', category: 'FOOD' };
      const badged = { id: 'expense-badged', description: 'Onibus ficticio', amount: 10, transactionDate: '2026-12-23', category: 'TRANSPORT', updatedAt: '2026-12-23T09:00:00Z' };
      const bottom = { id: 'expense-bottom', description: 'Cafe ficticio', amount: 20, transactionDate: '2026-12-22', category: 'FOOD' };
      server.expenses = [top, badged, bottom];
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      layoutRows(root, [88, 120, 88]);
      await pressRemoveAt(root, 0);
      layoutRows(root, [120, 88]);
      expect(removedIds()).toEqual(['expense-top']);

      // Bottom (índice 1) às 50 ms: aceite (não é a que subiu), mesmo com a guarda viva.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
        removeButtons(root)[1]!.props.onPress?.();
        await flushMicrotasks();
      });
      layoutRows(root, [120]);
      expect(removedIds()).toEqual(['expense-top', 'expense-bottom']);
      expect(discreetNoticeText(root)).toBe('');
      // A que subiu (agora só uma linha) às 100 ms: absorvida uma vez, com aviso. A 101 ms: sai.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      expect(removedIds()).toEqual(['expense-top', 'expense-bottom']);
      expect(discreetNoticeText(root)).toContain('Onibus ficticio subiu para o lugar do lançamento que saiu');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        removeButtons(root)[0]!.props.onPress?.();
        await flushMicrotasks();
      });
      expect(removedIds()).toEqual(['expense-top', 'expense-bottom', 'expense-badged']);
      await act(async () => {
        deleteDeferred!.resolve('done');
        await flushMicrotasks();
      });
      expect(server.expenses).toEqual([]);
      expect(getAllText(root)).toContain('Nenhum lançamento neste mês.');
    });

    it('puts the item back and names it in a single notice when the queue call itself throws before registering anything', async () => {
      testState.offline.removeEntry.mockRejectedValueOnce(new Error('fila indisponível'));
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      expect(textOfListWithout(root)).toContain('Onibus ficticio');
      await act(async () => { await vi.advanceTimersByTimeAsync(50); await flushMicrotasks(); });
      // O item volta, o total é restaurado e sai UM aviso em português nomeando o lançamento.
      expect(transactionNamesInOrder(root, ['Mercado ficticio', 'Onibus ficticio'])).toEqual(['Mercado ficticio', 'Onibus ficticio']);
      expect(getAllText(root)).toContain('R$ 133,45');
      expectRemovalNotice(root, 'Mercado ficticio: Não foi possível remover agora. O lançamento continua na sua lista; tente de novo.');
      // Nada de selo nem botão travado depois do retorno.
      expect(getAllText(root)).not.toContain('Removendo…');
      expect(getAllText(root)).not.toContain('Removido');
      expect(pressables(root, 'Remover Mercado ficticio')[0]!.props.disabled).toBeUndefined();
    });

    it('shows a failed optimistic removal with one notice even when the queue returns failed and the state arrives before the promise resolves', async () => {
      deleteDeferred = createDeferred<'done' | 'failed'>();
      const root = await renderScreen();
      await pressRemoveAt(root, 0);
      await act(async () => {
        deleteDeferred!.resolve('failed');
        await flushMicrotasks();
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(15000); await flushMicrotasks(); });
      expectRemovalNotice(root, failureMessage);
      expect(transactionNamesInOrder(root, ['Mercado ficticio', 'Onibus ficticio'])).toEqual(['Mercado ficticio', 'Onibus ficticio']);
      expect(getAllText(root)).toContain('R$ 133,45');
    });

});

describe('finances list with the offline queue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    testState.accessToken = 'token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    testState.push.mockReset();
    testState.offline.snapshot = { items: [], online: true, offline: false };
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

  it('takes the row out at the tap with the known updatedAt, shows the removal only in Pendencias below the list, and keeps the neighbors normal', async () => {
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
    // Saída imediata da lista e do total; o item vive só nas Pendências, atrás do ícone do topo.
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | − R$ 10,00');
    // UX-006: envio online a correr bem não mostra o ícone; passado o limite declarado, mostra.
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pendenciasIconLabel(root)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
    let text = getAllText(root);
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    // O ícone é discreto: o contador é o número no ícone, não texto solto no corpo da tela.
    expect(text).not.toContain('Pendências');
    expect(text).toContain(money(10));
    expect(text).not.toContain(money(133.45));
    expect(text).not.toContain('Removido');
    expect(text).not.toContain('Removendo…');
    // O ícone fica no cabeçalho, acima do hero e da lista: não há cartão entre o Importar PDF e a lista.
    await openPendencias(root);
    let pend = pendenciasText(root);
    expect(pend).toContain('Remover: Mercado ficticio');
    expect(pend).toContain('aguardando sincronizar');
    await closePendencias(root);
    expect(text.indexOf('Importar PDF')).toBeLessThan(text.indexOf('Lançamentos do mês'));
    expect(text.indexOf('Importar PDF')).toBeLessThan(text.indexOf('Orçamento mensal'));
    // Nenhum botão travado: o vizinho continua visual e semanticamente normal e é removível.
    const neighbor = pressables(root, 'Remover Onibus ficticio')[0]!;
    expect(neighbor.props.disabled).toBeUndefined();
    expect(neighbor.props.accessibilityState).toBeUndefined();
    expect(neighbor.props.hitSlop).toBe(8);
    expect(testState.alert).not.toHaveBeenCalled();

    // Recarregar do servidor (que ainda devolve o item enquanto a fila reenvia) não ressuscita nem duplica.
    const refreshControl = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => {
      refreshControl.props.onRefresh?.();
      await flushMicrotasks();
    });
    text = getAllText(root);
    expect(text).toContain(money(10));
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio | 23/12/2026 · Transporte | − R$ 10,00');
    await openPendencias(root);
    pend = pendenciasText(root);
    expect(pend.split('Remover: Mercado ficticio').length - 1).toBe(1);
    await closePendencias(root);

    // O servidor confirma e a remoção some da fila: o ícone some e nada volta para a lista.
    await act(async () => {
      setOffline({ items: [] });
      await flushMicrotasks();
    });
    // Apareceu só por demora: cumpre a permanência mínima antes de sumir (o relógio continua).
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); await flushMicrotasks(); });
    text = getAllText(root);
    expect(text).not.toContain('Pendências');
    expect(pendenciasIcon(root)).toBeNull();
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(text).toContain(money(10));
    expect(text).not.toContain(money(133.45));

    // Sem espera nenhuma, o vizinho remove normalmente.
    await tap(root, 'Remover Onibus ficticio');
    await act(async () => { await flushMicrotasks(); });
    expect(testState.offline.removeEntry).toHaveBeenLastCalledWith('expense', 'expense-2', { description: 'Onibus ficticio', amount: 10, transactionDate: '2026-12-23' }, '2026-12-23T09:00:00Z');
  });

  it('shows a removal in flight only in Pendencias (enviando) and never as an active row of the list or of the total', async () => {
    setOffline({ items: [pendingDelete({ status: 'sending' })] });
    const root = await renderScreen();
    // UX-006: online e a correr bem, o ícone fica oculto até ao limite declarado.
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pendenciasIconLabel(root)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
    const text = getAllText(root);
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(text).not.toContain('Pendências');
    await openPendencias(root);
    const pend = pendenciasText(root);
    expect(pend).toContain('Remover: Mercado ficticio');
    expect(pend).toContain('enviando');
    expect(pend).not.toContain('Tentar de novo');
    expect(pend).not.toContain('Descartar');
    await closePendencias(root);
    expect(text).not.toContain('enviando');
    expect(textOfListWithout(root)).toContain('Onibus ficticio');
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(text).toContain(money(10));
    expect(text).not.toContain(money(133.45));
    expect(pressables(root, 'Remover Onibus ficticio')[0]!.props.disabled).toBeUndefined();
  });

  it('calls the queue only once when Remover is tapped twice quickly, and the row is already out of the list and of the total', async () => {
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
    // Durante o envio: a linha já saiu, o total caiu e nada de selo.
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).toContain(money(10));
    expect(getAllText(root)).not.toContain('Removendo…');
    expect(getAllText(root)).not.toContain('Removido');

    await act(async () => {
      release();
      await flushMicrotasks();
    });
    expect(testState.offline.removeEntry).toHaveBeenCalledOnce();
    // UX-006: o item entrou na fila agora e está a correr bem; o ícone só aparece passado o limite.
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pendenciasIconLabel(root)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
    const text = getAllText(root);
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(text).not.toContain('Pendências');
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(text).toContain(money(10));
    expect(text).not.toContain(money(133.45));
  });

  it('brings the entry back with a failed badge, alerts once and offers Tentar de novo and Descartar', async () => {
    testState.offline.removeEntry.mockImplementation(async (resource: string, serverId: string, summary: unknown, expectedUpdatedAt?: string) => {
      setOffline({ items: [pendingDelete({ id: 'delete:9', resource: resource as 'expense', serverId, summary: summary as never, expectedUpdatedAt })] });
      return 'queued';
    });
    const root = await renderScreen();
    await tap(root, 'Remover Mercado ficticio');
    await act(async () => { await flushMicrotasks(); });
    // Ainda na fila: a linha já saiu da lista e do total. UX-006: com o envio a correr bem o cartão
    // fica oculto até ao limite; a falha que chega a seguir mostra-o na hora (abaixo).
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(getAllText(root)).not.toContain('Pendências');
    expect(getAllText(root)).toContain(money(10));
    expect(getAllText(root)).not.toContain(money(133.45));

    await act(async () => {
      setOffline({ items: [pendingDelete({ id: 'delete:9', status: 'failed', attempts: 4, error: 'Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.' })] });
      await flushMicrotasks();
    });

    let text = getAllText(root);
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(text).toContain('Mercado ficticio');
    expect(text).toContain('não sincronizou');
    // O motivo e as ações ficam na lista de Pendências, que só aparece ao tocar no ícone (aqui só o aviso está aberto).
    expect(pendenciasSheet(root)).toBeNull();
    expect(text).toContain(money(133.45));
    expect(text).not.toContain('Removido');
    expectRemovalNotice(root, 'Mercado ficticio: Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.');
    // Na lista do mês, a linha com falha não oferece Editar nem Remover de novo; as ações ficam nas Pendências.
    expect(pressables(root, 'Editar Mercado ficticio')).toHaveLength(0);
    expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
    expect(pressables(root, 'Editar Onibus ficticio')).toHaveLength(1);

    // Fechado o aviso, re-renderizar com a mesma falha não abre outro aviso.
    await press(root, 'Entendi');
    expect(noticeDialog(root)).toBeNull();
    await act(async () => {
      setOffline({ online: false });
      await flushMicrotasks();
    });
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeDialog(root)).toBeNull();

    // O toque no ícone abre a lista: lá estão o motivo e as duas ações.
    await openPendencias(root);
    const pend = pendenciasText(root);
    expect(pend).toContain('Pendências (1)');
    expect(pend).toContain('Remover: Mercado ficticio');
    expect(pend).toContain('não sincronizou');
    expect(pend).toContain('Este lançamento mudou em outro aparelho e não foi removido. Confira a lista e tente de novo.');
    expect(pressables(root, 'Tentar de novo: Remover: Mercado ficticio')).toHaveLength(1);
    expect(pressables(root, 'Descartar: Remover: Mercado ficticio')).toHaveLength(1);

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
    expect(pendenciasIcon(root)).toBeNull();
    expect(pendenciasSheet(root)).toBeNull();
    expect(text).not.toContain('Descartar remoção?');
    expect(testState.offline.discard).toHaveBeenCalledOnce();
    expect(text).toContain('Mercado ficticio | 24/12/2026 · Alimentação | − R$ 123,45');
    expect(text).not.toContain('Removido');
    expect(text).not.toContain('não sincronizou');
    expect(text).toContain(money(133.45));
    const back = pressables(root, 'Remover Mercado ficticio')[0]!;
    expect(back.props.disabled).toBeUndefined();
    expect(back.props.accessibilityState).toBeUndefined();
  });

  it('does not alert again for a failure that was already in the queue when the screen opened', async () => {
    setOffline({ items: [pendingDelete({ status: 'failed', attempts: 4, error: 'O servidor recusou a remoção.' })] });
    const root = await renderScreen();
    await act(async () => { await flushMicrotasks(); });

    const text = getAllText(root);
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(text).toContain('não sincronizou');
    expect(text).not.toContain('Tentar de novo');
    expect(text).not.toContain('Descartar');
    // O toque no ícone abre a lista com as duas ações.
    await openPendencias(root);
    const pend = pendenciasText(root);
    expect(pend).toContain('Remover: Mercado ficticio');
    expect(pend).toContain('não sincronizou');
    expect(pend).toContain('Tentar de novo');
    expect(pend).toContain('Descartar');
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('keeps every Remover looking normal while a removal waits in the queue, and the queued delete lives only in Pendencias', async () => {
    setOffline({ items: [pendingDelete({ status: 'pending' }), localCreate()], online: false, offline: true });
    const root = await renderScreen();
    const buttons = [...pressables(root, 'Remover Onibus ficticio'), ...pressables(root, 'Remover Padaria ficticia')];
    expect(buttons).toHaveLength(2);
    expect(buttons.every(button => button.props.disabled === undefined && button.props.accessibilityState === undefined)).toBe(true);
    // A linha que já está sendo removida não aparece na lista (vive só em Pendências).
    expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
    expect(textOfListWithout(root)).not.toContain('Mercado ficticio');
    expect(pendenciasIconLabel(root)).toBe('Pendências (2)');
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Remover: Mercado ficticio');
    await closePendencias(root);
    // O total já não conta a remoção pendente, mas conta a criação local ainda pendente.
    expect(getAllText(root)).toContain(money(35));
  });

  it('shows a pending local create in the list, with its badge, included in the month total', async () => {
    setOffline({ items: [localCreate()] });
    const root = await renderScreen();
    // UX-006: online e a correr bem, o ícone só aparece passado o limite declarado.
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pendenciasIconLabel(root)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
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
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    // A lista de Pendências (atrás do ícone) mostra o subtítulo com a data como a lista do mês.
    await openPendencias(root);
    const [year, month] = localMonth().split('-');
    expect(pendenciasText(root)).toContain(`Despesa · R$ 25,00 · 24/${month}/${year}`);
    await closePendencias(root);
  });

  it('removing a local create takes it out at the tap, cancels it through the queue without any server call and drops the total', async () => {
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
    // Cancelada na fila: some da lista e do total no mesmo quadro, sem selo nem linha fantasma.
    expect(textOfListWithout(root)).not.toContain('Padaria ficticia');
    expect(textOfListWithout(root)).not.toContain('Removido');
    expect(textOfListWithout(root)).not.toContain('Removendo…');
    expect(getAllText(root)).toContain(money(133.45));
    expect(getAllText(root)).not.toContain(money(158.45));
    expect(pressables(root, 'Remover Padaria ficticia')).toHaveLength(0);
    expect(getAllText(root)).not.toContain('Pendências');
    expect(pressables(root, 'Remover Mercado ficticio')[0]!.props.disabled).toBeUndefined();
    const deletes = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE');
    expect(deletes).toHaveLength(0);

    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(getAllText(root)).toContain(money(133.45));
    expect(getAllText(root)).not.toContain('Pendências');
    expect(textOfListWithout(root)).not.toContain('Padaria ficticia');
  });

  it('shows a local create of another month only in Pendencias, not in the current list or total', async () => {
    setOffline({
      items: [localCreate({ id: 'local:2', payload: { description: 'Viagem ficticia', amount: 300, transactionDate: `${shiftMonth(localMonth(), 1)}-10`, category: 'LEISURE' } })],
      online: false,
      offline: true,
    });
    const root = await renderScreen();
    const text = getAllText(root);

    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    expect(text).not.toContain('Viagem ficticia');
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('Viagem ficticia');
    await closePendencias(root);
    expect(text).toContain(money(133.45));
    expect(text).not.toContain(money(433.45));
    const listSection = listText(root);
    expect(listSection).not.toContain('Viagem ficticia');
    expect(listSection).not.toContain('Padaria ficticia');
  });

  it('shows a failed local create with its error and without Editar or Remover on the row', async () => {
    setOffline({ items: [localCreate({ status: 'failed', attempts: 4, error: 'O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.', errorKind: 'retryable' })] });
    const root = await renderScreen();
    const text = getAllText(root);

    expect(text).toContain('não sincronizou');
    expect(text).not.toContain('O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.');
    expect(pressables(root, 'Editar Padaria ficticia')).toHaveLength(0);
    expect(pressables(root, 'Remover Padaria ficticia')).toHaveLength(0);
    await openPendencias(root);
    expect(pendenciasText(root)).toContain('O servidor recusou este lançamento. Toque em Tentar de novo ou Descartar.');
    expect(pressables(root, 'Tentar de novo: Padaria ficticia')).toHaveLength(1);
    expect(pressables(root, 'Descartar: Padaria ficticia')).toHaveLength(1);
    await closePendencias(root);
    // A criação que falhou continua visível e contada no total até ser descartada ou enviada.
    expect(text).toContain(money(158.45));
    // Nenhum aviso de remoção para falha de criação.
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('does not alert about loading entries when the device is offline, and says the load failed instead of showing a false empty month', async () => {
    testState.offline.snapshot = { items: [], online: false, offline: true };
    fetchMock.mockImplementation(async () => { throw new TypeError('Network request failed'); });
    const root = await renderScreen();
    await act(async () => { await flushMicrotasks(); });

    expect(testState.alert).not.toHaveBeenCalled();
    // UX-002: a primeira leitura falhou, então a tela ainda não sabe o que há no mês. Diz que não
    // conseguiu carregar (com tentar de novo) em vez de "Nenhum lançamento" e R$ 0,00 mentirosos.
    expect(getAllText(root)).not.toContain('Nenhum lançamento neste mês.');
    expect(getAllText(root)).toContain('Não foi possível carregar os lançamentos');
    expect(getAllText(root)).toContain('Despesas registradas no mês | —');
    expect(listText(root)).not.toContain('Nenhum lançamento neste mês.');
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
    const root = await renderScreen();
    await act(async () => { await flushMicrotasks(); });
    // O erro de carga vira cartão do design system (o aviso inline do mês continua na lista), sem pop-up nativo.
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeDialog(root)).not.toBeNull();
    expect(noticeText(root)).toContain('Não foi possível carregar os lançamentos');
    expect(noticeText(root)).toContain('Tente novamente em instantes.');
    await press(root, 'Entendi');
    expect(noticeDialog(root)).toBeNull();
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
      const listSection = listText(root);

      expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
      // O conflito aparece no selo da linha do mês; o título e a ação ficam na lista, atrás do ícone.
      expect(text).not.toContain('Alteração: Mercado editado no celular');
      expect(text).not.toContain('Resolver conflito');
      expect(listSection).toContain('conflito');
      expect(listSection).toContain('Mercado ficticio');
      expect(listSection).not.toContain('Mercado editado no celular');
      expect(text).toContain(money(133.45));
      expect(pressables(root, 'Editar Mercado ficticio')).toHaveLength(0);
      expect(pressables(root, 'Remover Mercado ficticio')).toHaveLength(0);
      await openPendencias(root);
      const pend = pendenciasText(root);
      expect(pend).toContain('Alteração: Mercado editado no celular');
      expect(pend).toContain('conflito');
      expect(pressables(root, 'Resolver conflito: Alteração: Mercado editado no celular')).toHaveLength(1);
      expect(pressables(root, 'Tentar de novo: Alteração: Mercado editado no celular')).toHaveLength(0);
      await closePendencias(root);
      // Conflito já existente ao abrir não dispara aviso nem diálogo por cima da lista.
      expect(testState.alert).not.toHaveBeenCalled();
      expect(text).not.toContain('Alteração em conflito');
    });

    it('opens the side-by-side comparison from Pendencias and resolves with the phone version', async () => {
      testState.offline.resolveConflict.mockResolvedValue('sent');
      setOffline({ items: [conflictedEdit] });
      const root = await renderScreen();

      await openPendencias(root);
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

      await openPendencias(root);
      await press(root, 'Resolver conflito: Alteração: Mercado editado no celular');
      await press(root, 'Ficar com o do servidor');
      expect(testState.offline.resolveConflict).toHaveBeenLastCalledWith('update:1', { type: 'use-server' });

      await openPendencias(root);
      await press(root, 'Resolver conflito: Alteração: Mercado editado no celular');
      await press(root, 'Manter os dois');
      expect(testState.offline.resolveConflict).toHaveBeenLastCalledWith('update:1', { type: 'keep-both' });
    });

    it('keeps the comparison open with the error when the choice cannot be applied now', async () => {
      testState.offline.resolveConflict.mockRejectedValue(new Error('Não foi possível salvar agora. Tente novamente.'));
      setOffline({ items: [conflictedEdit] });
      const root = await renderScreen();

      await openPendencias(root);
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
      // Conflito não vira aviso: abre a comparação.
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

      expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
      const text = getAllText(root);
      expect(text).toContain('conflito');
      expect(text).not.toContain('Resolver conflito');
      await openPendencias(root);
      const pend = pendenciasText(root);
      expect(pend).toContain('Remover: Mercado ficticio');
      expect(pend).toContain('conflito');
      expect(pend).not.toContain('Tentar de novo');
      expect(pend).not.toContain('Descartar');
      expect(pressables(root, 'Tentar de novo: Remover: Mercado ficticio')).toHaveLength(0);
      expect(pressables(root, 'Descartar: Remover: Mercado ficticio')).toHaveLength(0);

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
      // UX-006: online e a correr bem, o ícone só aparece passado o limite declarado.
      expect(getAllText(root)).not.toContain('Pendências');
      expect(pendenciasIconLabel(root)).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); await flushMicrotasks(); });
      const text = getAllText(root);
      const listSection = listText(root);

      expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
      expect(text).not.toContain('Alteração: Mercado corrigido');
      await openPendencias(root);
      expect(pendenciasText(root)).toContain('Alteração: Mercado corrigido');
      expect(pendenciasText(root)).toContain('aguardando sincronizar');
      await closePendencias(root);
      expect(listSection).toContain('aguardando sincronizar');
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

      expect(pressables(root, 'Tentar de novo: Alteração: Mercado recusado')).toHaveLength(0);
      await openPendencias(root);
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
    testState.offline.snapshot = { items: [], online: true, offline: false };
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
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeDialog(root)).not.toBeNull();
    expect(noticeText(root)).toContain('Não foi possível carregar os lançamentos');
    expect(noticeText(root)).toContain('Tente novamente em instantes.');
    await press(root, 'Entendi');
    expect(noticeDialog(root)).toBeNull();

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
    // Um único aviso, no design system: cartão com o título e o motivo nomeando o lançamento, sem pop-up nativo.
    const dialog = noticeDialog(root);
    expect(testState.alert).not.toHaveBeenCalled();
    expect(dialog).not.toBeNull();
    const dialogText = noticeText(root);
    expect(dialogText).toContain('Não foi possível remover o lançamento');
    expect(dialogText).toContain('QA B16 Um: Não foi possível confirmar se o lançamento foi removido. Verifique a sua conexão: assim que o servidor responder, a lista é atualizada sozinha.');
    expect(dialogText).not.toContain('continua na sua lista');
    // Só um cartão de aviso visível: nada de dois avisos para a mesma falha.
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(1);
    expect(getTextContent(dialog!)).toContain('Entendi');
    // Selo e Pendências usam o mesmo texto honesto (a lista, fora do cartão de aviso).
    expect(listText(root)).toContain('não sincronizou');
    expect(listText(root)).toContain('QA B16 Um');
    expect(text).toContain('Não foi possível confirmar se o lançamento foi removido.');
    expect(text).not.toContain('O lançamento continua na sua lista');
    // A pessoa fecha o aviso no botão do design system; a tela segue com o selo honesto nas Pendências.
    await press(root, 'Entendi');
    expect(noticeDialog(root)).toBeNull();
    expect(testState.alert).not.toHaveBeenCalled();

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
    // Pendências (atrás do ícone) com Tentar de novo / Descartar.
    expect(pendenciasIconLabel(root)).toBe('Pendências (1)');
    await openPendencias(root);
    expect(pressables(root, 'Tentar de novo: Remover: QA B16 Um')).toHaveLength(1);
    expect(pressables(root, 'Descartar: Remover: QA B16 Um')).toHaveLength(1);
    await closePendencias(root);
    expect(pressables(root, 'Tentar de novo: Remover: QA B16 Um')).toHaveLength(0);
    // Reconsulta que acha o item (a fila segue com ele): a lista continua coerente com o servidor.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); await flushMicrotasks(); });
    expect(listText(root)).toContain('QA B16 Um | 23/12/2026 · Transporte | não sincronizou | − R$ 10,00');
    expect(headerOf(root)).toContain(money(133.45));
    // Descartar uma remoção sem confirmação não afirma que o lançamento continua na lista.
    await openPendencias(root);
    await press(root, 'Descartar: Remover: QA B16 Um');
    expect(getAllText(root)).toContain('A remoção deixa de ser tentada. Se o lançamento ainda existir no servidor, ele continua na sua lista.');
    expect(getAllText(root)).not.toContain('O lançamento continua na sua lista e não será removido.');
  });
});
