import { act, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  online: true,
  listeners: new Set<() => void>(),
  refreshOnline: vi.fn(async () => true),
  alert: vi.fn(),
  push: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  routeId: 'divida-1' as string,
}));

function setOnline(online: boolean) {
  testState.online = online;
  for (const listener of [...testState.listeners]) listener();
}

const authorizedRequest = async <T,>(operation: (token: string) => Promise<T>): Promise<T> => operation('token');

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Modal: host('Modal'),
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
  Redirect: () => null,
  router: { push: testState.push, back: testState.back, replace: testState.replace },
  useLocalSearchParams: () => ({ id: testState.routeId }),
}));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: 'token',
    isRestoring: false,
    user: { id: 'user-a', displayName: 'Pessoa Ficticia', email: 'pessoa@example.invalid' },
    authorizedRequest,
  }),
}));
vi.mock('@/core/refresh/refresh-context', async () => {
  const React = await import('react');
  return {
    useScreenRefresh: (load: () => void | Promise<void>) => {
      const loadRef = React.useRef(load);
      loadRef.current = load;
      React.useEffect(() => {
        void loadRef.current();
      }, [load]);
    },
  };
});
vi.mock('@/core/offline/context', async () => {
  const React = await import('react');
  return {
    useOffline: () => {
      const online = React.useSyncExternalStore(
        (listener: () => void) => {
          testState.listeners.add(listener);
          return () => { testState.listeners.delete(listener); };
        },
        () => testState.online,
      );
      return React.useMemo(() => ({
        items: [], online, offline: !online, hasPending: false,
        refreshOnline: (...args: unknown[]) => (testState.refreshOnline as (...a: unknown[]) => Promise<boolean>)(...args),
        submitCreate: async () => 'sent', submitUpdate: async () => ({ status: 'sent' }), resolveConflict: async () => 'sent',
        removeEntry: async () => 'done', retry: async () => undefined, discard: async () => undefined, syncNow: async () => undefined,
      }), [online]);
    },
  };
});

import Debts from '@/app/(tabs)/debts';
import Friends from '@/app/(tabs)/friends';
import DebtCreate from '@/app/debt-create';
import DebtDetail from '@/app/debt/[id]';
import GroupDetail from '@/app/group/[id]';
import SettlementScreen from '@/app/settlement';
import { IntelligentAnalysis } from '@/components/IntelligentAnalysis';

const roots: Root[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

async function flush(ticks = 14) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}

function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ').replace(/\u00a0/g, ' ');
}

function pressables(root: Root, text: string): TestInstance[] {
  return root.container.queryAll(
    instance => instance.type === 'Pressable' && (getTextContent(instance) === text || instance.props.accessibilityLabel === text),
    { includeSelf: true },
  );
}

async function press(root: Root, text: string, index = 0) {
  const target = pressables(root, text)[index];
  if (!target) throw new Error('Expected pressable ' + text);
  await act(async () => {
    target.props.onPress?.();
    await flush();
  });
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

async function renderScreen(element: ReactElement) {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(element);
    await flush();
  });
  roots.push(root);
  return root;
}

const offlineHeading = 'Sem conexão com o servidor';

const debt = {
  id: 'divida-1', description: 'Jantar ficticio', totalAmount: 100, paidBy: { id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true },
  groupId: null, category: 'FOOD', status: 'OPEN', dueDate: null, createdByCurrentUser: true,
  shares: [{ id: 's1', person: { id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true }, amount: 100, paidAmount: 0, remainingAmount: 100, isPayer: true }],
};
const group = {
  id: 'grupo-1', name: 'Viagem ficticia', description: null, createdByUserId: 'user-a',
  members: [{ userId: 'user-a', displayName: 'Pessoa Ficticia', email: 'pessoa@example.invalid', role: 'OWNER' }],
};

function serverRoutes() {
  fetchMock.mockImplementation(async (url: string) => {
    const target = String(url);
    if (target.includes('/debts/summary')) return json({ totalOwed: 100, totalToReceive: 0, openDebtsCount: 1 });
    if (target.includes('/debts/payments/pending-confirmation')) return json([]);
    if (target.includes('/debts/settlements/simplified')) return json({ totalOpenAmount: 100, originalTransferCount: 1, simplifiedTransferCount: 1, transfers: [] });
    if (target.includes('/debts/divida-1/payments')) return json([]);
    if (target.includes('/debts/divida-1')) return json(debt);
    if (target.includes('/debts')) return json([debt]);
    if (target.includes('/friends')) return json([{ friendshipId: 'f1', userId: 'u2', displayName: 'Amiga Ficticia', email: 'amiga@example.invalid', friendsSince: '2026-12-01' }]);
    if (target.includes('/groups/grupo-1')) return json(group);
    if (target.includes('/groups')) return json([group]);
    if (target.includes('/people')) return json([{ id: 'p1', name: 'Pessoa Ficticia', isCurrentUser: true, email: null }]);
    throw new Error('Unexpected request: ' + target);
  });
}

describe('debts and friends screens without connection', () => {
  beforeEach(() => {
    testState.online = true;
    testState.listeners.clear();
    testState.alert.mockReset();
    testState.push.mockReset();
    testState.back.mockReset();
    testState.replace.mockReset();
    testState.routeId = 'divida-1';
    testState.refreshOnline.mockReset();
    testState.refreshOnline.mockImplementation(async () => testState.online);
    fetchMock = vi.fn();
    serverRoutes();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.unstubAllGlobals();
  });

  it('Debts: offline shows a clear notice, makes no requests and disables Nova dívida', async () => {
    testState.online = false;
    const root = await renderScreen(<Debts />);
    const text = getAllText(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text).toContain(offlineHeading);
    expect(text).toContain('Ver e atualizar suas dívidas precisa de internet. Conecte-se e tente novamente.');
    expect(pressables(root, 'Nova dívida')[0]!.props.disabled).toBe(true);
    expect(pressables(root, 'Nova dívida')[0]!.props.accessibilityState?.disabled).toBe(true);
    expect(testState.alert).not.toHaveBeenCalled();

    // Toque forçado não navega para o formulário.
    await press(root, 'Nova dívida');
    expect(testState.push).not.toHaveBeenCalled();
  });

  it('Debts: online works as before and shows the debt list', async () => {
    const root = await renderScreen(<Debts />);
    const text = getAllText(root);
    expect(fetchMock).toHaveBeenCalled();
    expect(text).not.toContain(offlineHeading);
    expect(text).toContain('Jantar ficticio');
    expect(pressables(root, 'Nova dívida')[0]!.props.disabled).toBe(false);
    await press(root, 'Nova dívida');
    expect(testState.push).toHaveBeenCalledWith('/debt-create');
  });

  it('Debts: "Verificar conexão" rechecks and reloads the list when the server answers again', async () => {
    testState.online = false;
    const root = await renderScreen(<Debts />);
    expect(fetchMock).not.toHaveBeenCalled();

    testState.refreshOnline.mockImplementation(async () => {
      setOnline(true);
      return true;
    });
    await press(root, 'Verificar conexão');
    await act(async () => { await flush(); });

    expect(testState.refreshOnline).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalled();
    const text = getAllText(root);
    expect(text).not.toContain(offlineHeading);
    expect(text).toContain('Jantar ficticio');
  });

  it('Friends: offline shows the notice, disables invites and group creation and calls no API', async () => {
    testState.online = false;
    const root = await renderScreen(<Friends />);
    const text = getAllText(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text).toContain(offlineHeading);
    expect(text).toContain('Ver amigos, convidar pessoas e criar grupos precisa de internet. Conecte-se e tente novamente.');
    expect(pressables(root, 'Enviar convite')[0]!.props.disabled).toBe(true);
    expect(pressables(root, 'Criar com amigos')[0]!.props.disabled).toBe(true);
    const inputs = root.container.queryAll(instance => instance.type === 'TextInput');
    expect(inputs).toHaveLength(2);
    expect(inputs.every(node => node.props.editable === false)).toBe(true);
    await press(root, 'Enviar convite');
    await press(root, 'Criar com amigos');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('Friends: a forced invite tap while offline explains the action inside the existing OfflineNotice, with no Modal or native dialog', async () => {
    testState.online = false;
    const root = await renderScreen(<Friends />);
    expect(getAllText(root)).toContain('Ver amigos, convidar pessoas e criar grupos precisa de internet. Conecte-se e tente novamente.');

    // A pessoa digitou e-mail e nome do grupo, e o toque chega aos botões desligados (estado de corrida).
    const [emailInput, groupInput] = root.container.queryAll(instance => instance.type === 'TextInput');
    await act(async () => { emailInput!.props.onChangeText?.('amiga@example.invalid'); groupInput!.props.onChangeText?.('Viagem ficticia'); await flush(); });
    await press(root, 'Enviar convite');
    await press(root, 'Criar com amigos');

    // O mesmo cartão OfflineNotice do design system passa a explicar a ação pedida; nada de pop-up, Modal ou fetch.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(testState.alert).not.toHaveBeenCalled();
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(0);
    const cards = root.container.queryAll(instance => instance.props.accessibilityRole === 'alert', { includeSelf: true });
    expect(cards).toHaveLength(1);
    const cardText = getTextContent(cards[0]!);
    expect(cardText).toContain('Sem conexão com o servidor');
    expect(cardText).toContain('Criar um grupo precisa de internet. Conecte-se e tente novamente.');
    expect(cardText).toContain('Verificar conexão');
    // A tela continua utilizável: Voltar/seções seguem na árvore, o cartão ficou no lugar do aviso offline.
    expect(getAllText(root)).toContain('Amigos e grupos');
    expect(getAllText(root)).not.toContain('Ver amigos, convidar pessoas e criar grupos precisa de internet');
  });

  it('Friends: the offline explanation goes back to the default once the connection returns', async () => {
    testState.online = false;
    const root = await renderScreen(<Friends />);
    const [emailInput] = root.container.queryAll(instance => instance.type === 'TextInput');
    await act(async () => { emailInput!.props.onChangeText?.('amiga@example.invalid'); await flush(); });
    await press(root, 'Enviar convite');
    expect(getAllText(root)).toContain('Enviar um convite de amizade precisa de internet. Conecte-se e tente novamente.');

    // Rede voltou (o OfflineNotice continua com "Verificar conexão"): o cartão some e o aviso volta ao padrão.
    await act(async () => { setOnline(true); await flush(); });
    expect(getAllText(root)).not.toContain('Sem conexão com o servidor');
    expect(getAllText(root)).not.toContain('Enviar um convite de amizade precisa de internet');
    expect(getAllText(root)).not.toContain('Ver amigos, convidar pessoas e criar grupos precisa de internet');
  });

  it('Friends: online keeps inviting and creating groups', async () => {
    const root = await renderScreen(<Friends />);
    expect(getAllText(root)).toContain('Amiga Ficticia');
    expect(pressables(root, 'Enviar convite')[0]!.props.disabled).toBe(false);
  });

  it('Settlement: offline does not calculate and explains the need for internet', async () => {
    testState.online = false;
    const root = await renderScreen(<SettlementScreen />);
    const text = getAllText(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text).toContain(offlineHeading);
    expect(text).toContain('Calcular a liquidação e registrar transferências precisa de internet. Conecte-se e tente novamente.');
  });

  it('Debt detail: offline replaces the content with the notice and does not open the debt', async () => {
    testState.online = false;
    const root = await renderScreen(<DebtDetail />);
    const text = getAllText(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text).toContain(offlineHeading);
    expect(text).toContain('Abrir dívidas e registrar pagamentos precisa de internet. Conecte-se e tente novamente.');
    expect(text).not.toContain('Jantar ficticio');
    // Voltar continua funcionando.
    await press(root, '‹ Voltar');
    expect(testState.back).toHaveBeenCalledOnce();
  });

  it('Debt detail: online shows the debt and its pay action', async () => {
    const root = await renderScreen(<DebtDetail />);
    const text = getAllText(root);
    expect(text).toContain('Jantar ficticio');
    expect(pressables(root, 'Registrar pagamento de Pessoa Ficticia')).toHaveLength(1);
  });

  it('Debt create: offline hides the form and does not load participants', async () => {
    testState.online = false;
    const root = await renderScreen(<DebtCreate />);
    const text = getAllText(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text).toContain(offlineHeading);
    expect(text).toContain('Criar uma dívida precisa de internet. Conecte-se e tente novamente.');
    expect(text).not.toContain('Criar dívida');
    expect(root.container.queryAll(instance => instance.type === 'TextInput')).toHaveLength(0);
  });

  it('Debt create: online loads participants and shows the form as before', async () => {
    const root = await renderScreen(<DebtCreate />);
    const text = getAllText(root);
    expect(text).toContain('Criar dívida');
    expect(text).toContain('Pessoa Ficticia (você)');
  });

  it('Group detail: offline shows the notice instead of member controls and calls no API', async () => {
    testState.routeId = 'grupo-1';
    testState.online = false;
    const root = await renderScreen(<GroupDetail />);
    const text = getAllText(root);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text).toContain(offlineHeading);
    expect(text).toContain('Ver o grupo e alterar os membros precisa de internet. Conecte-se e tente novamente.');
    expect(text).not.toContain('Viagem ficticia');
  });

  it('Group detail: online shows the group and members', async () => {
    testState.routeId = 'grupo-1';
    const root = await renderScreen(<GroupDetail />);
    const text = getAllText(root);
    expect(text).toContain('Viagem ficticia');
    expect(text).toContain('Membros (1)');
  });
});

describe('Intelligent Analysis without connection', () => {
  beforeEach(() => {
    testState.online = true;
    testState.listeners.clear();
    fetchMock = vi.fn(async () => json({
      provider: 'mock', referenceMonth: '2026-12', overview: 'Resumo ficticio',
      financeInsights: [], debtInsights: [], recommendations: [],
    }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.unstubAllGlobals();
  });

  it('turns off generating the analysis and asking questions, with a clear explanation and no request', async () => {
    testState.online = false;
    const root = await renderScreen(<IntelligentAnalysis />);
    const text = getAllText(root);
    expect(text).toContain('A Análise Inteligente precisa de internet. Conecte-se para gerar a análise e fazer perguntas.');
    expect(pressables(root, 'Gerar análise')[0]!.props.disabled).toBe(true);
    expect(pressables(root, 'Perguntar')[0]!.props.disabled).toBe(true);
    expect(root.container.queryAll(instance => instance.type === 'TextInput')[0]!.props.editable).toBe(false);

    // Toque forçado não chama a IA e explica o motivo.
    await press(root, 'Gerar análise');
    await press(root, 'Perguntar');
    await press(root, 'Quem ainda me deve dinheiro?');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getAllText(root)).toContain('Para gerar a análise, conecte-se à internet e tente novamente.');
    expect(getAllText(root)).toContain('Para perguntar aos seus dados, conecte-se à internet e tente novamente.');

    // Rede voltou: a análise é liberada e funciona como antes.
    await act(async () => { setOnline(true); await flush(); });
    expect(pressables(root, 'Gerar análise')[0]!.props.disabled).toBe(false);
    await press(root, 'Gerar análise');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/ai\/analyze$/);
    expect(getAllText(root)).toContain('Resumo ficticio');
  });
});
