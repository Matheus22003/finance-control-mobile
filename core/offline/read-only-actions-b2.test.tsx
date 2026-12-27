import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

/**
 * Item 14 — B2 (parecer da QA Release): na sessão local (aberta sem internet com os dados
 * guardados) tudo o que fala com o servidor e NÃO entra na fila offline de lançamentos precisa da
 * rede. Em vez de deixar o pedido falhar com uma mensagem que culpa o servidor, a ação fica
 * desligada e o aviso diz a verdade: «Sem internet: … precisa da rede para isto.»
 *
 * Cada teste monta a tela de verdade, com a sessão local publicada pelo `useLocalData` (stale) e
 * `fetch` dublado para contar chamadas. As leituras vêm da cache (aqui, dubladas por respostas da
 * API); nenhuma escrita pode sair para a rede, nem por toque no botão desligado.
 */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __DEV__: true });

const authorizedRequestStub = async <T,>(operation: (token: string) => Promise<T>): Promise<T> => operation('local-session');

const testState = vi.hoisted(() => ({
  localOnly: true,
  online: false,
  offline: false,
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  routeId: 'divida-1',
  routeKind: 'expense' as 'expense' | 'income',
  getDocumentAsync: vi.fn(),
  notifyRefresh: vi.fn(),
  discreetShow: vi.fn(),
  sendPush: vi.fn(async () => ({ configured: true, deviceCount: 1, acceptedCount: 1, rejectedCount: 0 })),
  auth: {
    accessToken: 'local-session' as string | null,
    isRestoring: false,
    isLocalOnly: true,
    user: { id: 'user-a', displayName: 'Pessoa Ficticia', email: 'pessoa@example.invalid' },
    signOut: vi.fn(async () => undefined),
  },
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) => React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: vi.fn() },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
    Keyboard: { addListener: () => ({ remove: () => undefined }), dismiss: () => undefined },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    RefreshControl: host('RefreshControl'),
    Share: { share: vi.fn() },
    StyleSheet: { create: (styles: Record<string, unknown>) => styles, absoluteFill: {} },
    Switch: host('Switch'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});
vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    Redirect: () => null,
    router: { push: testState.push, replace: testState.replace, back: testState.back, canGoBack: () => false },
    useFocusEffect: (effect: () => void | (() => void)) => {
      React.useEffect(() => effect(), [effect]);
    },
    useLocalSearchParams: () => ({ id: testState.routeId, kind: testState.routeKind }),
  };
});
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('expo-file-system', () => ({
  File: class { write() {} },
  Paths: { cache: '/cache', document: '/documentos' },
  Directory: class {},
}));
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn().mockResolvedValue(false), shareAsync: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: testState.getDocumentAsync }));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children, refreshControl, footer }: { children?: ReactNode; refreshControl?: ReactNode; footer?: ReactNode }) =>
      React.createElement('Screen', null, refreshControl, children, footer),
  };
});
vi.mock('@/components/DiscreetNotice', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/DiscreetNotice')>();
  const stable = { show: testState.discreetShow };
  return { ...actual, useDiscreetNotice: () => stable };
});
vi.mock('@/core/auth/auth-context', () => ({ useAuth: () => ({ ...testState.auth, authorizedRequest: authorizedRequestStub }) }));
vi.mock('@/core/offline/local-data-context', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/offline/local-data-context')>();
  return {
    ...actual,
    useLocalData: () => ({ stale: testState.localOnly, lastSyncedAt: testState.localOnly ? '2026-12-27T09:12:00.000Z' : null, retry: async () => false }),
  };
});
vi.mock('@/core/offline/context', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/offline/context')>();
  return {
    ...actual,
    useOffline: () => ({
      items: [], online: testState.online, offline: testState.offline, hasPending: false,
      refreshOnline: async () => testState.online,
      submitCreate: async () => 'sent', submitUpdate: async () => ({ status: 'sent' }), resolveConflict: async () => 'sent',
      removeEntry: async () => 'done', retry: async () => undefined, discard: async () => undefined, syncNow: async () => undefined,
    }),
  };
});
vi.mock('@/core/api/mobile-device-api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/api/mobile-device-api')>();
  return { ...actual, sendMobilePushTest: (...args: unknown[]) => (testState.sendPush as (...a: unknown[]) => Promise<unknown>)(...args) };
});
vi.mock('@/core/notifications/push-test-availability', () => ({ isPushTestEnabled: () => true }));
vi.mock('@/core/offline/report-cache', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/offline/report-cache')>();
  const memory = actual.createMemoryReportCache();
  return { ...actual, createReportCache: () => memory };
});
vi.mock('@/core/refresh/refresh-context', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/refresh/refresh-context')>();
  return { ...actual, useNotifyRefreshHint: () => testState.notifyRefresh };
});

import Finances, { READ_ONLY_BUDGET_TEXT, READ_ONLY_GOALS_TEXT, READ_ONLY_RECURRING_TEXT } from '@/app/(tabs)/finances';
import Debts, { READ_ONLY_DEBTS_ACTIONS_TEXT } from '@/app/(tabs)/debts';
import Friends, { READ_ONLY_FRIENDS_TEXT } from '@/app/(tabs)/friends';
import Reports, { READ_ONLY_REPORTS_TEXT, READ_ONLY_REPORTS_PERIOD_TEXT } from '@/app/(tabs)/reports';
import DebtDetail, { READ_ONLY_DEBT_DETAIL_TEXT } from '@/app/debt/[id]';
import DebtCreate, { READ_ONLY_DEBT_CREATE_TEXT } from '@/app/debt-create';
import GroupDetail, { READ_ONLY_GROUP_TEXT } from '@/app/group/[id]';
import SettlementScreen, { READ_ONLY_SETTLEMENT_TEXT } from '@/app/settlement';
import ImportPdfScreen, { READ_ONLY_IMPORT_PDF_TEXT } from '@/app/import-pdf';
import TransactionEdit, { READ_ONLY_CONVERSION_TEXT } from '@/app/transaction-edit';
import Home from '@/app/(tabs)/index';
import { IntelligentAnalysis } from '@/components/IntelligentAnalysis';
import { needsNetworkNotice } from '@/core/offline/local-data-context';
import { setReadGateway } from '@/core/offline/read-gateway';
import { SafeAreaProvider, TEST_FRAME, ZERO_INSETS } from '@/core/ui/safe-area-test-double';


const roots: Root[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

async function flush(ticks = 16) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}
function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ').replace(/\u00a0/g, ' ');
}
function pressables(root: Root, label: string): TestInstance[] {
  return root.container.queryAll(
    instance => instance.type === 'Pressable' && (getTextContent(instance) === label || instance.props.accessibilityLabel === label),
    { includeSelf: true },
  );
}
/** Toque real num controlo desligado: o RN não chama onPress quando disabled; se chamasse, a guarda interna responderia. */
async function tapDisabled(root: Root, label: string) {
  const target = pressables(root, label)[0];
  if (!target) throw new Error('Expected pressable ' + label);
  expect(target.props.disabled, `${label} tem de estar desligado`).toBe(true);
  expect(target.props.accessibilityState?.disabled, `${label} anuncia-se desligado`).toBe(true);
  // Mesmo forçando o handler (o que o toque não faz num botão desligado), nada sai para a rede.
  await act(async () => {
    target.props.onPress?.();
    await flush();
  });
}
async function press(root: Root, label: string) {
  const target = pressables(root, label)[0];
  if (!target) throw new Error('Expected pressable ' + label + '. Found: ' + pressables(root, label).map(getTextContent).join(', '));
  expect(target.props.disabled, `${label} devia estar ativo neste cenário`).toBeFalsy();
  await act(async () => {
    target.props.onPress?.();
    await flush();
  });
}
function noticeText(root: Root): string {
  const modal = root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true && getTextContent(instance).includes('Entendi'), { includeSelf: true })[0];
  return modal ? getTextContent(modal) : '';
}
function writes(): Array<[string, string]> {
  return fetchMock.mock.calls
    .map(([url, init]) => [String(url), String((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase()] as [string, string])
    .filter(([, method]) => method !== 'GET');
}
async function renderScreen(element: ReactNode): Promise<Root> {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<SafeAreaProvider initialMetrics={{ frame: TEST_FRAME, insets: ZERO_INSETS }}>{element}</SafeAreaProvider>);
    await flush();
  });
  roots.push(root);
  return root;
}
function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

const month = new Date().toISOString().slice(0, 7);
const budget = {
  referenceMonth: month, totalPlanned: 500, totalSpent: 120, totalRemaining: 380,
  categories: [{ category: 'FOOD', name: 'Alimentação', planned: 500, spent: 120, remaining: 380, usagePercentage: 24 }],
};
const goal = {
  id: 'goal-1', name: 'Reserva ficticia', targetAmount: 1000, currentAmount: 100, remainingAmount: 900,
  progressPercentage: 10, targetDate: '2027-12-31', status: 'ACTIVE', requiredMonthlyContribution: 50,
};
const recurring = {
  id: 'rec-1', kind: 'EXPENSE', description: 'Internet ficticia', amount: 99.9, category: 'OTHER',
  frequency: 'MONTHLY', startDate: `${month}-01`, nextOccurrenceDate: `${month}-10`, endDate: null, active: true,
};
const projection = {
  referenceDate: '2026-12-27', months: 3, currentRecordedBalance: 100, totalProjectedIncome: 0, totalProjectedExpenses: 0,
  projectedCumulativeBalance: 100, items: [],
};
const pendingPayment = {
  id: 'pay-1', debtId: 'divida-1', debtShareId: 'share-1',
  fromPerson: { id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true }, toPerson: { id: 'p2', name: 'Outra Pessoa', isCurrentUser: false },
  amount: 50, paymentDate: '2026-12-20', note: null, status: 'PENDING_CONFIRMATION', canConfirm: true, canReject: true,
};
const debt = {
  id: 'divida-1', description: 'Jantar ficticio', totalAmount: 100, paidBy: { id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true },
  groupId: null, category: 'FOOD', status: 'OPEN', dueDate: null, createdByCurrentUser: true,
  shares: [{ id: 'share-1', person: { id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true }, amount: 100, paidAmount: 0, remainingAmount: 100, isPayer: true }],
};
const group = {
  id: 'grupo-1', name: 'Viagem ficticia', description: null, createdByUserId: 'user-a',
  members: [
    { userId: 'user-a', displayName: 'Pessoa Ficticia', email: 'pessoa@example.invalid', role: 'OWNER' },
    { userId: 'user-b', displayName: 'Amiga Ficticia', email: 'amiga@example.invalid', role: 'MEMBER' },
  ],
};
const friend = { friendshipId: 'f1', userId: 'user-c', displayName: 'Amigo Ficticio', email: 'amigo@example.invalid', friendsSince: '2026-12-01' };
const settlement = {
  totalOpenAmount: 100, originalTransferCount: 1, simplifiedTransferCount: 1,
  transfers: [{
    fromIdentityId: 'p1', fromPerson: { id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true },
    toIdentityId: 'p2', toPerson: { id: 'p2', name: 'Outra Pessoa', isCurrentUser: false }, amount: 50,
  }],
};

function installServer() {
  fetchMock = vi.fn(async (url: string) => {
    const target = String(url);
    if (target.endsWith('/health')) return json({ status: 'UP' });
    if (target.endsWith('/api/v1/dashboard')) return json({ balance: 120, totalIncome: 200, totalExpenses: 80 });
    if (target.includes('/finance/incomes')) return json([]);
    if (target.includes('/finance/expenses/expense-1')) return json({ id: 'expense-1', description: 'Mercado ficticio', amount: 30, transactionDate: '2026-12-24', category: 'FOOD', updatedAt: '2026-12-24T10:00:00Z' });
    if (target.includes('/finance/expenses/divida-1')) return json({ id: 'divida-1', description: 'Mercado ficticio', amount: 30, transactionDate: '2026-12-24', category: 'FOOD', updatedAt: '2026-12-24T10:00:00Z' });
    if (target.includes('/finance/expenses')) return json([{ id: 'expense-1', description: 'Mercado ficticio', amount: 30, transactionDate: `${month}-24`, category: 'FOOD', updatedAt: '2026-12-24T10:00:00Z' }]);
    if (target.includes('/finance/budgets')) return json(budget);
    if (target.endsWith('/finance/goals')) return json([goal]);
    if (target.endsWith('/finance/recurring-transactions')) return json([recurring]);
    if (target.includes('/finance/projections/cash-flow')) return json(projection);
    if (target.includes('/reports/overview')) {
      return json({
        fromMonth: '2026-07', toMonth: '2026-12', monthCount: 6, generatedAt: '2026-12-27T09:00:00Z',
        finance: { totalIncome: 200, totalExpenses: 80, balance: 120, savingsRatePercentage: 60, incomeCount: 1, expenseCount: 1, months: [], expenseCategories: [], topExpenses: [] },
        highlights: { averageMonthlyIncome: 33, averageMonthlyExpenses: 13, highestExpenseCategory: 'Alimentação', bestBalanceMonth: '2026-12' },
        debts: { totalVolume: 100, totalOwed: 100, totalToReceive: 0, openDebtsCount: 1, paidDebtsCount: 0, months: [], categories: [], topDebts: [] },
      });
    }
    if (target.endsWith('/debts/summary')) return json({ totalOwed: 100, totalToReceive: 0, openDebtsCount: 1 });
    if (target.endsWith('/debts/payments/pending-confirmation')) return json([pendingPayment]);
    if (target.endsWith('/debts/divida-1/payments')) return json([]);
    if (target.endsWith('/debts/settlements/simplified')) return json(settlement);
    if (target.endsWith('/debts/divida-1')) return json(debt);
    if (target.endsWith('/debts')) return json([debt]);
    if (target.includes('/groups/grupo-1')) return json(group);
    if (target.endsWith('/groups')) return json([group]);
    if (target.endsWith('/friends')) return json([friend]);
    if (target.endsWith('/people')) return json([{ id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true, email: null }, { id: 'p2', name: 'Outra Pessoa', isCurrentUser: false, email: null }]);
    return throwUnexpected(target);
  });
  vi.stubGlobal('fetch', fetchMock);
}
function throwUnexpected(target: string): never {
  throw new Error('Pedido inesperado na sessão local (B2): ' + target);
}

beforeEach(() => {
  testState.localOnly = true;
  testState.online = false;
  testState.offline = true;
  testState.routeId = 'divida-1';
  testState.routeKind = 'expense';
  testState.push.mockReset();
  testState.replace.mockReset();
  testState.back.mockReset();
  testState.getDocumentAsync.mockReset();
  testState.notifyRefresh.mockReset();
  testState.discreetShow.mockReset();
  testState.sendPush.mockReset();
  testState.auth.accessToken = 'local-session';
  installServer();
});

afterEach(async () => {
  setReadGateway(null);
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  vi.unstubAllGlobals();
});

describe('item 14 — B2: Finanças na sessão local (orçamento, metas, recorrências desligados com aviso honesto)', () => {
  it('orçamento: salvar e remover ficam desligados, o texto diz que precisa da rede, e forçar o handler não chama a API', async () => {
    const root = await renderScreen(<Finances />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_BUDGET_TEXT);
    expect(text).toContain('Sem internet: salvar ou remover orçamento precisa da rede para isto.');
    expect(text).toContain('Reserva ficticia');
    expect(text).not.toContain('Não foi possível salvar o orçamento');
    // Digitar também está desligado: o campo de limite não aceita edição.
    const amountInput = root.container.queryAll(instance => instance.type === 'TextInput' && instance.props.placeholder === '0,00', { includeSelf: true })[0]!;
    expect(amountInput.props.editable).toBe(false);

    await tapDisabled(root, 'Salvar orçamento');
    // O aviso honesto aparece se o handler for alcançado (ex.: leitor de tela acionando o botão).
    expect(noticeText(root)).toContain('Sem internet');
    expect(noticeText(root)).toContain(needsNetworkNotice('salvar o orçamento'));
    await tapDisabled(root, 'Remover orçamento de Alimentação');
    expect(noticeText(root)).toContain(needsNetworkNotice('remover o orçamento'));
    expect(writes()).toEqual([]);
  });

  it('metas: criar, aportar e remover ficam desligados com aviso honesto; nada sai para a rede', async () => {
    const root = await renderScreen(<Finances />);
    expect(getAllText(root)).toContain(READ_ONLY_GOALS_TEXT);
    expect(getAllText(root)).toContain(needsNetworkNotice('registrar o aporte na meta'));
    await tapDisabled(root, 'Criar meta');
    expect(noticeText(root)).toContain('Sem internet: criar a meta precisa da rede para isto.');
    await tapDisabled(root, 'Aportar na meta Reserva ficticia');
    await tapDisabled(root, 'Remover a meta Reserva ficticia');
    expect(writes()).toEqual([]);
    expect(noticeText(root)).toContain(needsNetworkNotice('remover a meta'));
  });

  it('recorrências: criar, pausar e remover ficam desligados com aviso honesto; nada sai para a rede', async () => {
    const root = await renderScreen(<Finances />);
    expect(getAllText(root)).toContain(READ_ONLY_RECURRING_TEXT);
    expect(getAllText(root)).toContain(needsNetworkNotice('pausar ou ativar a recorrência'));
    await tapDisabled(root, 'Criar recorrência mensal');
    expect(noticeText(root)).toContain('Sem internet: criar a recorrência precisa da rede para isto.');
    await tapDisabled(root, 'Pausar a recorrência Internet ficticia');
    expect(noticeText(root)).toContain(needsNetworkNotice('pausar ou ativar a recorrência'));
    await tapDisabled(root, 'Remover a recorrência Internet ficticia');
    expect(noticeText(root)).toContain(needsNetworkNotice('remover a recorrência'));
    expect(writes()).toEqual([]);
  });

  it('fora da sessão local (sessão de verdade), o orçamento continua a funcionar como sempre', async () => {
    testState.localOnly = false;
    testState.online = true;
    testState.offline = false;
    testState.auth.accessToken = 'access-real';
    const root = await renderScreen(<Finances />);
    expect(getAllText(root)).not.toContain(READ_ONLY_BUDGET_TEXT);
    expect(getAllText(root)).not.toContain(READ_ONLY_GOALS_TEXT);
    expect(getAllText(root)).not.toContain(READ_ONLY_RECURRING_TEXT);
    await press(root, 'Salvar orçamento');
    // Com valor vazio o próprio ecrã pede o valor; o botão está ativo (não é o bloqueio da sessão local).
    expect(pressables(root, 'Salvar orçamento')[0]!.props.disabled).toBeFalsy();
    expect(pressables(root, 'Criar meta')[0]!.props.disabled).toBeFalsy();
    expect(pressables(root, 'Criar recorrência mensal')[0]!.props.disabled).toBeFalsy();
  });

  it('criar e remover lançamento continuam disponíveis na sessão local (entram na fila offline, não são bloqueados pelo B2)', async () => {
    const root = await renderScreen(<Finances />);
    expect(getAllText(root)).toContain('Mercado ficticio');
    expect(pressables(root, '+ Adicionar lançamento')[0]!.props.disabled).toBeFalsy();
    expect(pressables(root, 'Editar Mercado ficticio')[0]!.props.disabled).toBeFalsy();
    expect(pressables(root, 'Remover Mercado ficticio')[0]!.props.disabled).toBeFalsy();
  });

  it('trocar de mês na sessão local para um mês sem cópia guardada: diz a verdade, sem culpar o servidor nem oferecer «Tentar de novo»', async () => {
    testState.offline = false;
    const root = await renderScreen(<Finances />);
    expect(getAllText(root)).toContain('Mercado ficticio');
    // O botão de mês anterior não é um botão com rótulo acessível: força-se pelo Pressable do texto «‹».
    const previous = root.container.queryAll(instance => instance.type === 'Pressable' && getTextContent(instance) === '‹', { includeSelf: true })[0]!;
    fetchMock.mockImplementation(async (url: string) => {
      const target = String(url);
      if (target.includes('/finance/incomes') || target.includes('/finance/expenses')) return json({ detail: 'sem cópia guardada' }, 404);
      if (target.includes('/finance/budgets')) return json({ detail: 'sem cópia guardada' }, 404);
      if (target.endsWith('/finance/goals')) return json([]);
      if (target.endsWith('/finance/recurring-transactions')) return json([]);
      if (target.includes('/finance/projections/cash-flow')) return json(projection);
      return throwUnexpected(target);
    });
    await act(async () => {
      previous.props.onPress?.();
      await flush();
    });
    const text = getAllText(root);
    expect(text).toContain('Sem internet');
    expect(text).toContain('não estão guardados neste aparelho. Conecte-se para ver outro mês.');
    expect(text).toContain('não está guardado neste aparelho.');
    expect(text).not.toContain('Não foi possível carregar os lançamentos');
    expect(text).not.toContain('Não foi possível atualizar o orçamento');
    expect(pressables(root, 'Tentar carregar os lançamentos de novo')).toHaveLength(0);
  });
});

describe('item 14 — B2: Dívidas, Amigos e Relatórios na sessão local', () => {
  it('dívidas: confirmar e recusar pagamento ficam desligados com aviso honesto; os dados guardados aparecem', async () => {
    const root = await renderScreen(<Debts />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_DEBTS_ACTIONS_TEXT);
    // O aviso honesto está na própria tela, na seção dos pagamentos que ficam desligados.
    expect(text).toContain(needsNetworkNotice('confirmar o pagamento'));
    // Na sessão local, mesmo com o aparelho sem rede, a lista guardada aparece (vem da cache).
    expect(text).toContain('Jantar ficticio');
    expect(text).toContain('Pessoa Ficticia pagou');
    // Nada de cartão «OfflineNotice» a dizer que a tela precisa de internet: os dados estão lá.
    expect(text).not.toContain('Verificar conexão');
    expect(text).not.toContain('Ver e atualizar suas dívidas precisa de internet');
    await tapDisabled(root, 'Confirmar pagamento de Pessoa Ficticia');
    expect(noticeText(root)).toContain('Sem internet: confirmar o pagamento precisa da rede para isto.');
    expect(noticeText(root)).not.toContain('Não foi possível atualizar o pagamento');
    await tapDisabled(root, 'Recusar pagamento de Pessoa Ficticia');
    expect(noticeText(root)).toContain(needsNetworkNotice('recusar o pagamento'));
    await tapDisabled(root, 'Nova dívida');
    expect(writes()).toEqual([]);
    expect(testState.push).not.toHaveBeenCalled();
  });

  it('amigos: enviar convite e criar grupo ficam desligados com aviso honesto; a lista guardada aparece', async () => {
    const root = await renderScreen(<Friends />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_FRIENDS_TEXT);
    expect(text).toContain(needsNetworkNotice('enviar o convite de amizade'));
    expect(text).toContain(needsNetworkNotice('criar o grupo'));
    expect(text).toContain('Amigo Ficticio');
    expect(text).toContain('Viagem ficticia');
    await tapDisabled(root, 'Enviar convite');
    expect(noticeText(root)).toContain('Sem internet: enviar o convite de amizade precisa da rede para isto.');
    await tapDisabled(root, 'Criar com amigos');
    expect(noticeText(root)).toContain('Sem internet: criar o grupo precisa da rede para isto.');
    expect(writes()).toEqual([]);
  });

  it('relatórios: exportar CSV fica desligado com aviso honesto e trocar o período também; o relatório guardado aparece com a hora da sincronização', async () => {
    const root = await renderScreen(<Reports />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_REPORTS_TEXT);
    expect(text).toContain(needsNetworkNotice('exportar o relatório em CSV'));
    expect(text).toContain('R$ 120,00');
    // O relatório guardado aparece marcado como desatualizado, com a hora em que foi sincronizado.
    expect(text).toContain('Desatualizado');
    expect(text).toContain('Este é o último relatório carregado em 27/12/2026');
    await tapDisabled(root, 'Exportar CSV');
    expect(noticeText(root)).toContain('Sem internet: exportar o relatório em CSV precisa da rede para isto.');
    expect(noticeText(root)).not.toContain('Não foi possível exportar');
    expect(pressables(root, 'Período anterior')[0]!.props.disabled).toBe(true);
    expect(pressables(root, 'Próximo período')[0]!.props.disabled).toBe(true);
    expect(writes()).toEqual([]);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('export.csv'))).toBe(false);
  });
});

describe('item 14 — B2: telas de detalhe e ações fora da fila na sessão local', () => {
  it('dívida (detalhe): registrar pagamento fica desligado com aviso honesto e nada sai para a rede', async () => {
    const root = await renderScreen(<DebtDetail />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_DEBT_DETAIL_TEXT);
    expect(text).toContain(needsNetworkNotice('registrar o pagamento'));
    expect(text).toContain('Jantar ficticio');
    await tapDisabled(root, 'Registrar pagamento de Pessoa Ficticia');
    expect(noticeText(root)).toContain('Sem internet: registrar o pagamento precisa da rede para isto.');
    expect(noticeText(root)).not.toContain('Não foi possível registrar');
    expect(writes()).toEqual([]);
  });

  it('nova dívida: o formulário fica desligado com aviso honesto; criar dívida precisa da rede', async () => {
    const root = await renderScreen(<DebtCreate />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_DEBT_CREATE_TEXT);
    expect(text).toContain('Criar dívida precisa da rede');
    // O formulário nem é desenhado: não há botão «Criar dívida» para tocar.
    expect(pressables(root, 'Criar dívida')).toHaveLength(0);
    expect(writes()).toEqual([]);
    // Nenhum pedido de participantes saiu: não há nada para criar na sessão local.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('grupo (detalhe): remover e adicionar membro ficam desligados com aviso honesto; a lista de membros guardada aparece', async () => {
    testState.routeId = 'grupo-1';
    const root = await renderScreen(<GroupDetail />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_GROUP_TEXT);
    expect(text).toContain('Viagem ficticia');
    expect(text).toContain('Amiga Ficticia');
    // O botão «Remover» do membro e «Adicionar» do amigo estão desligados.
    const remove = pressables(root, 'Remover')[0]!;
    expect(remove.props.disabled).toBe(true);
    const add = pressables(root, 'Adicionar')[0]!;
    expect(add.props.disabled).toBe(true);
    await act(async () => {
      remove.props.onPress?.();
      await flush();
    });
    expect(noticeText(root)).toContain('Sem internet: alterar os membros do grupo precisa da rede para isto.');
    expect(writes()).toEqual([]);
  });

  it('liquidação simplificada: registrar transferência fica desligado com aviso honesto; o plano guardado aparece', async () => {
    const root = await renderScreen(<SettlementScreen />);
    const text = getAllText(root);
    expect(text).toContain(READ_ONLY_SETTLEMENT_TEXT);
    expect(text).toContain(needsNetworkNotice('registrar a transferência'));
    expect(text).toContain('Pessoa Ficticia → Outra Pessoa');
    await tapDisabled(root, 'Registrar transferência para Outra Pessoa');
    expect(noticeText(root)).toContain('Sem internet: registrar a transferência precisa da rede para isto.');
    expect(writes()).toEqual([]);
  });

  it('importar PDF: o aviso honesto aparece e «Selecionar PDF» fica desligado; nada é escolhido nem enviado', async () => {
    const root = await renderScreen(<ImportPdfScreen />);
    expect(getAllText(root)).toContain(READ_ONLY_IMPORT_PDF_TEXT);
    await tapDisabled(root, 'Selecionar PDF');
    await act(async () => {
      pressables(root, 'Selecionar PDF')[0]!.props.onPress?.();
      await flush();
    });
    expect(testState.getDocumentAsync).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('editar lançamento: trocar o tipo fica desligado com aviso honesto; salvar o mesmo tipo continua pela fila', async () => {
    const root = await renderScreen(<TransactionEdit />);
    expect(getAllText(root)).toContain(READ_ONLY_CONVERSION_TEXT);
    expect(getAllText(root)).toContain(needsNetworkNotice('trocar o tipo do lançamento'));
    const toIncome = pressables(root, 'Receita')[0]!;
    expect(toIncome.props.disabled).toBe(true);
    // O tipo atual (Despesa) continua selecionado e ativo; o botão de salvar não anuncia «desligado».
    expect(pressables(root, 'Despesa')[0]!.props.disabled).toBeFalsy();
    expect(pressables(root, 'Salvar alterações')[0]!.props.disabled).toBeFalsy();
    expect(writes()).toEqual([]);
    // A pessoa consegue, mesmo assim, forçar a troca do tipo (o ecrã impede; aqui chama-se o handler à força)
    // e depois salvar: o guard do B2 tem de responder com o aviso honesto, sem tocar na rede e sem o cartão do modo offline.
    await act(async () => {
      toIncome.props.onPress?.();
      await flush();
    });
    await press(root, 'Salvar alterações');
    await flush();
    expect(noticeText(root)).toContain('Sem internet: trocar o tipo do lançamento precisa da rede para isto.');
    expect(getAllText(root)).not.toContain('Alterar o tipo do lançamento precisa de internet');
    expect(getAllText(root)).not.toContain('Verificar conexão');
    expect(writes()).toEqual([]);
  });

  it('home: a Análise Inteligente e o push de teste ficam desligados com aviso honesto na sessão local', async () => {
    const root = await renderScreen(<Home />);
    const text = getAllText(root);
    // O resumo guardado aparece na sessão local.
    expect(text).toContain('R$ 120,00');
    expect(text).toContain('Sem internet: a Análise Inteligente precisa da rede para isto.');
    await tapDisabled(root, 'Gerar análise');
    expect(pressables(root, 'Perguntar')[0]!.props.disabled).toBe(true);
    expect(testState.sendPush).not.toHaveBeenCalled();
    await act(async () => {
      pressables(root, 'Enviar notificação de teste')[0]!.props.onPress?.();
      await flush();
    });
    expect(testState.sendPush).not.toHaveBeenCalled();
    expect(noticeText(root)).toContain('Sem internet: enviar a notificação de teste precisa da rede para isto.');
    expect(writes()).toEqual([]);
  });

  it('honestidade do Início (parecer QA, head 0c1c2f9b): na sessão local, sem o resumo guardado, o Início diz «não está guardado neste aparelho» e NÃO culpa o servidor', async () => {
    // Porta da cache de verdade, em sessão local, sem o resumo do Início: o GET do dashboard sai
    // com OfflineReadError, como aconteceria se o retrato guardado não tivesse esta leitura.
    setReadGateway({ localOnly: true, has: () => false, read: () => undefined, record: () => undefined });
    const root = await renderScreen(<Home />);
    const text = getAllText(root);
    expect(text).toContain('Sem internet: o resumo não está guardado neste aparelho. Conecte-se para atualizar.');
    // A mensagem genérica, que culpa o servidor por um erro que o app nunca tentou, não aparece.
    expect(text).not.toContain('Não foi possível carregar o dashboard');
    expect(text).not.toContain('R$ 120,00');
    // Nada foi pedido à rede: o portal recusou a leitura antes de sair qualquer pedido.
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/v1/dashboard'))).toEqual([]);
  });

  it('estado 11/12 no ecrã: retrato só com o resumo do Início → o Início abre com o saldo e Finanças, sem as leituras do mês, diz a verdade sem culpar o servidor', async () => {
    // Retrato real da conta: só o resumo do Início entrou (as outras onze leituras falharam ao ligar).
    // A aceitação exige esta chave (o Início nunca abre vazio); as abas que dependem das leituras em
    // falta dizem «não está guardado neste aparelho» em vez de culpá-lo.
    const onlyDashboard = { localOnly: true, has: (path: string) => path === '/api/v1/dashboard', read: () => ({ balance: 120, totalIncome: 200, totalExpenses: 80 }), record: () => undefined };
    setReadGateway(onlyDashboard);
    const home = await renderScreen(<Home />);
    const homeText = getAllText(home);
    expect(homeText).toContain('R$ 120,00');
    expect(homeText).not.toContain('não está guardado neste aparelho');
    expect(homeText).not.toContain('Não foi possível carregar o dashboard');
    const finances = await renderScreen(<Finances />);
    const financesText = getAllText(finances);
    expect(financesText).toContain('não estão guardados neste aparelho. Conecte-se para ver outro mês.');
    expect(financesText).toContain('não está guardado neste aparelho.');
    expect(financesText).not.toContain('Não foi possível carregar os lançamentos');
    expect(financesText).not.toContain('Não foi possível atualizar o orçamento');
  });

  it('honestidade de Relatórios (parecer QA, head 0c1c2f9b): na sessão local, com o período sem relatório guardado, diz «não está guardado neste aparelho» e NÃO culpa o servidor', async () => {
    // O aparelho acha que tem rede (offline=false), mas a sessão é local e a cache não tem o relatório.
    testState.offline = false;
    testState.online = true;
    setReadGateway({ localOnly: true, has: () => false, read: () => undefined, record: () => undefined });
    const root = await renderScreen(<Reports />);
    const text = getAllText(root);
    expect(text).toContain('Não foi possível carregar o relatório');
    expect(text).toContain('Sem internet: este relatório não está guardado neste aparelho. Conecte-se e tente novamente.');
    // A mensagem genérica (que culpa a conexão por um pedido que o app nunca tentou) não aparece.
    expect(text).not.toContain('Verifique sua conexão e tente novamente.');
    expect(text).toContain(READ_ONLY_REPORTS_PERIOD_TEXT);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/reports/overview'))).toEqual([]);
  });
});
