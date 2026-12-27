import { act, useCallback, useEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

type AppStateStatus = 'active' | 'background' | 'inactive' | 'extension' | 'unknown';

const testState = vi.hoisted(() => ({
  accessToken: 'token-1' as string | null,
  isRestoring: false,
  user: { id: 'u1', displayName: 'QA2 Teste', email: 'qa2@example.invalid' },
  appState: 'active' as AppStateStatus,
  appStateListeners: new Set<(nextState: AppStateStatus) => void>(),
  focused: true,
  focusListeners: new Set<(focused: boolean) => void>(),
  getDashboard: vi.fn(),
  getReportOverview: vi.fn(),
  routerPush: vi.fn(),
  signOut: vi.fn(),
  isLocalOnly: false,
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: vi.fn() },
    AppState: {
      get currentState() {
        return testState.appState;
      },
      addEventListener: (event: string, listener: (state: AppStateStatus) => void) => {
        if (event === 'change') testState.appStateListeners.add(listener);
        return {
          remove: () => {
            testState.appStateListeners.delete(listener);
          },
        };
      },
    },
    Pressable: host('Pressable'),
    RefreshControl: host('RefreshControl'),
    Share: { share: vi.fn() },
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    router: { push: testState.routerPush },
    useFocusEffect: (effect: () => undefined | void | (() => void)) => {
      const [focused, setFocused] = React.useState(testState.focused);
      React.useEffect(() => {
        const listener = (next: boolean) => setFocused(next);
        testState.focusListeners.add(listener);
        return () => {
          testState.focusListeners.delete(listener);
        };
      }, []);
      React.useEffect(() => {
        if (!focused) return;
        return effect();
      }, [effect, focused]);
    },
  };
});

vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('expo-file-system', () => ({
  File: class {},
  Paths: { cache: '/cache' },
}));
vi.mock('expo-sharing', () => ({
  isAvailableAsync: vi.fn().mockResolvedValue(false),
  shareAsync: vi.fn(),
}));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children, ...props }: { children?: ReactNode }) => React.createElement('Screen', props, children),
  };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/api/mobile-device-api', () => ({ sendMobilePushTest: vi.fn() }));
vi.mock('@/core/notifications/push-test-availability', () => ({ isPushTestEnabled: () => false }));
vi.mock('@/core/api/finance-api', () => ({
  getDashboard: testState.getDashboard,
  getReportOverview: testState.getReportOverview,
  downloadReportCsv: vi.fn(),
}));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: testState.accessToken,
    isRestoring: testState.isRestoring,
    isLocalOnly: testState.isLocalOnly,
    user: testState.user,
    signOut: testState.signOut,
    authorizedRequest: async <T,>(op: (token: string) => Promise<T>) => {
      if (!testState.accessToken) throw new Error('No token');
      return op(testState.accessToken);
    },
  }),
}));

import Home from '@/app/(tabs)/index';
import Reports from '@/app/(tabs)/reports';
import { RefreshProvider, useNotifyRefreshHint, useScreenRefresh } from '@/core/refresh/refresh-context';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(globalThis, { __DEV__: false });

const roots: Root[] = [];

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

function normalizeSpaces(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

async function emitAppState(nextState: AppStateStatus) {
  testState.appState = nextState;
  await act(async () => {
    for (const listener of testState.appStateListeners) {
      listener(nextState);
    }
    await Promise.resolve();
  });
}

async function setFocused(nextFocused: boolean) {
  testState.focused = nextFocused;
  await act(async () => {
    for (const listener of testState.focusListeners) {
      listener(nextFocused);
    }
    await Promise.resolve();
  });
}

describe('screen refresh coordination', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T06:00:00Z'));
    testState.accessToken = 'token-1';
    testState.user = { id: 'u1', displayName: 'QA2 Teste', email: 'qa2@example.invalid' };
    testState.isRestoring = false;
    testState.appState = 'active';
    testState.focused = true;
    testState.appStateListeners.clear();
    testState.focusListeners.clear();
    testState.getDashboard.mockReset();
    testState.getReportOverview.mockReset();
    testState.routerPush.mockReset();
    testState.signOut.mockReset();
    testState.isLocalOnly = false;
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('refetches dashboard on tab focus, foreground resume, and push hints without stale cache', async () => {
    let notifyHint: (() => void) | null = null;
    function HintBridge() {
      notifyHint = useNotifyRefreshHint();
      return null;
    }

    testState.getDashboard
      .mockResolvedValueOnce({ balance: 7.77, totalIncome: 7.77, totalExpenses: 0 })
      .mockResolvedValueOnce({ balance: 0, totalIncome: 0, totalExpenses: 0 })
      .mockResolvedValueOnce({ balance: 15.5, totalIncome: 15.5, totalExpenses: 0 })
      .mockResolvedValueOnce({ balance: 25, totalIncome: 25, totalExpenses: 0 })
      .mockResolvedValueOnce({ balance: 30, totalIncome: 30, totalExpenses: 0 });

    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);

    await act(async () => {
      root.render(
        <RefreshProvider>
          <HintBridge />
          <Home />
        </RefreshProvider>,
      );
      await Promise.resolve();
    });

    expect(testState.getDashboard).toHaveBeenCalledTimes(1);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 7,77');

    // Simulate navigating to Finances, deleting the R$ 7,77 entry, and returning to Home.
    await setFocused(false);
    await setFocused(true);

    expect(testState.getDashboard).toHaveBeenCalledTimes(2);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 0,00');

    // Returning from Android background while Home is focused triggers refetch.
    await emitAppState('background');
    vi.advanceTimersByTime(500);
    await emitAppState('active');

    expect(testState.getDashboard).toHaveBeenCalledTimes(3);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 15,50');

    // Push hint while Home is focused triggers immediate refetch.
    await act(async () => {
      notifyHint?.();
      await Promise.resolve();
    });

    expect(testState.getDashboard).toHaveBeenCalledTimes(4);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 25,00');

    // Background/hint events while unfocused do not refetch until focus returns.
    await setFocused(false);
    await emitAppState('background');
    vi.advanceTimersByTime(500);
    await emitAppState('active');
    await act(async () => {
      notifyHint?.();
      await Promise.resolve();
    });

    expect(testState.getDashboard).toHaveBeenCalledTimes(4);

    await setFocused(true);
    expect(testState.getDashboard).toHaveBeenCalledTimes(5);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 30,00');
  });

  it('keeps visible dashboard data on silent refetch failure and ignores token rotation or logout', async () => {
    testState.getDashboard
      .mockResolvedValueOnce({ balance: 19.87, totalIncome: 19.87, totalExpenses: 0 })
      .mockRejectedValueOnce(new Error('temporary outage'));

    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);

    await act(async () => {
      root.render(
        <RefreshProvider>
          <Home />
        </RefreshProvider>,
      );
      await Promise.resolve();
    });

    expect(testState.getDashboard).toHaveBeenCalledTimes(1);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 19,87');

    // Token rotation does not cause a redundant refetch.
    testState.accessToken = 'token-2';
    await act(async () => {
      root.render(
        <RefreshProvider>
          <Home />
        </RefreshProvider>,
      );
      await Promise.resolve();
    });
    expect(testState.getDashboard).toHaveBeenCalledTimes(1);

    // Silent refetch failure preserves the last rendered balance.
    await emitAppState('background');
    vi.advanceTimersByTime(500);
    await emitAppState('active');

    expect(testState.getDashboard).toHaveBeenCalledTimes(2);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 19,87');

    // Signing out does not trigger unauthenticated requests.
    testState.accessToken = null;
    await act(async () => {
      root.render(
        <RefreshProvider>
          <Home />
        </RefreshProvider>,
      );
      await Promise.resolve();
    });
    expect(testState.getDashboard).toHaveBeenCalledTimes(2);
  });

  it('places the enabled send action alongside the input and handles the first tap', async () => {
    testState.getDashboard.mockResolvedValue({ balance: 0, totalIncome: 0, totalExpenses: 0 });
    const fetch = vi.fn(async () => Response.json({ answer: 'Resposta fictícia', suggestedQuestions: [] }));
    vi.stubGlobal('fetch', fetch);
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);
    await act(async () => { root.render(<RefreshProvider><Home /></RefreshProvider>); });

    const screen = root.container.queryAll(node => node.type === 'Screen')[0];
    expect(screen.props.keyboardShouldPersistTaps).toBe('always');
    const field = root.container.queryAll(node => node.type === 'TextInput')[0];
    await act(async () => { field.props.onChangeText('  Saldo fictício  '); });
    const row = field.parent!;
    expect(row.props.style.flexDirection).toBe('row');
    const button = row.queryAll(node => node.props.accessibilityLabel === 'Perguntar')[0];
    expect(button.props.disabled).toBe(false);
    await act(async () => { button.props.onPress(); });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/ai\/ask$/), expect.objectContaining({
      body: '{"question":"Saldo fictício"}',
    }));
    expect(getAllText(root)).toContain('Resposta fictícia');
  });

  it('removes the old balance before fetching the new account and ignores a late response', async () => {
    let finishA!: (balance: { balance: number; totalIncome: number; totalExpenses: number }) => void;
    let finishB!: typeof finishA;
    testState.getDashboard
      .mockResolvedValueOnce({ balance: 123, totalIncome: 123, totalExpenses: 0 })
      .mockReturnValueOnce(new Promise(resolve => { finishA = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { finishB = resolve; }));

    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);
    const renderHome = async () => {
      await act(async () => { root.render(<RefreshProvider><Home /></RefreshProvider>); });
    };

    await renderHome();
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 123,00');
    await setFocused(false);
    await setFocused(true);
    expect(testState.getDashboard.mock.calls).toEqual([['token-1'], ['token-1']]);

    testState.user = { id: 'u2', displayName: 'Conta B', email: 'b@example.invalid' };
    testState.accessToken = 'token-b';
    await renderHome();
    expect(normalizeSpaces(getAllText(root))).not.toContain('R$ 123,00');
    expect(testState.getDashboard).toHaveBeenNthCalledWith(3, 'token-b');

    await act(async () => { finishB({ balance: 456, totalIncome: 456, totalExpenses: 0 }); });
    await act(async () => { finishA({ balance: 789, totalIncome: 789, totalExpenses: 0 }); });
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 456,00');
    expect(normalizeSpaces(getAllText(root))).not.toContain('R$ 789,00');
  });
  it('clears AI conversation on account switch and discards an outstanding response', async () => {
    testState.getDashboard.mockResolvedValue({ balance: 0, totalIncome: 0, totalExpenses: 0 });
    let finishAnalysis!: (response: Response) => void;
    const pendingAnalysis = new Promise<Response>(resolve => { finishAnalysis = resolve; });
    const fetch = vi.fn(async (url: string, _options: RequestInit) => {
      if (url.endsWith('/ai/ask')) {
        return Response.json({ answer: 'Resposta fictícia da conta A', suggestedQuestions: ['Sugestão da conta A'] });
      }
      if (url.endsWith('/ai/analyze') && fetch.mock.calls.length === 2) {
        return Response.json({
          provider: 'mock', referenceMonth: '2026-11', overview: 'Resumo fictício',
          financeInsights: [{ severity: 'POSITIVE', title: 'Finanças fictícias', description: 'Saldo de exemplo' }],
          debtInsights: [{ severity: 'WARNING', title: 'Dívida fictícia', description: 'Vencimento de exemplo' }],
          recommendations: ['Revisar orçamento'],
        });
      }
      return pendingAnalysis;
    });
    vi.stubGlobal('fetch', fetch);

    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);
    const renderHome = async () => {
      await act(async () => { root.render(<RefreshProvider><Home /></RefreshProvider>); });
    };
    const press = async (label: string) => {
      const button = root.container.queryAll(instance => instance.props.accessibilityLabel === label)[0];
      expect(button).toBeDefined();
      await act(async () => { button.props.onPress(); });
    };

    await renderHome();
    expect(fetch).not.toHaveBeenCalled();
    await press('Quem ainda me deve dinheiro?');
    expect(getAllText(root)).toContain('Resposta fictícia da conta A');
    expect(getAllText(root)).toContain('Sugestão da conta A');
    await press('Mês anterior');
    await press('Gerar análise');
    expect(getAllText(root)).toContain('Resumo fictício');
    expect(getAllText(root)).toContain('Dívida fictícia');
    expect(getAllText(root)).toContain('Revisar orçamento');
    expect(fetch.mock.calls[1][1].body).toBe('{"month":"2026-11"}');

    await press('Atualizar análise');
    testState.user = { id: 'u2', displayName: 'Conta B', email: 'b@example.invalid' };
    testState.accessToken = 'token-account-b';
    await renderHome();
    expect(fetch.mock.calls[2][1].signal?.aborted).toBe(true);
    await act(async () => {
      finishAnalysis(Response.json({
        provider: 'mock', referenceMonth: '2026-11', overview: 'Análise antiga da conta A',
        financeInsights: [], debtInsights: [], recommendations: [],
      }));
    });
    expect(getAllText(root)).not.toContain('conta A');
    expect(getAllText(root)).toContain('Quem ainda me deve dinheiro?');
    expect(getAllText(root)).not.toContain('Resumo fictício');
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('reloads when reloadKey changes while focused and coalesces rapid AppState foreground events', async () => {
    const loads: string[] = [];

    function KeyedProbe({ month }: { month: string }) {
      const load = useCallback(() => {
        loads.push(month);
      }, [month]);
      useScreenRefresh(load, month);
      return null;
    }

    function Harness() {
      const [month, setMonth] = useState('2026-12');
      useEffect(() => {
        const id = setTimeout(() => setMonth('2026-11'), 1000);
        return () => clearTimeout(id);
      }, []);
      return (
        <RefreshProvider>
          <KeyedProbe month={month} />
        </RefreshProvider>
      );
    }

    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);

    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
    });
    expect(loads).toEqual(['2026-12']);

    // Rapid duplicate foreground events within 300 ms are coalesced to one refetch.
    await emitAppState('background');
    vi.advanceTimersByTime(350);
    await emitAppState('active');
    await emitAppState('inactive');
    vi.advanceTimersByTime(50);
    await emitAppState('active');

    expect(loads).toEqual(['2026-12', '2026-12']);

    // Advancing past timer triggers reloadKey change.
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(loads).toEqual(['2026-12', '2026-12', '2026-11']);
  });

  it('preserves rendered report on same-period refetch failure and ignores stale out-of-order responses', async () => {
    const buildReport = (balance: number) => ({
      monthCount: 6,
      finance: {
        totalIncome: balance,
        totalExpenses: 0,
        balance,
        savingsRatePercentage: balance > 0 ? 100 : 0,
        expenseCategories: [],
      },
      highlights: {
        averageMonthlyIncome: balance / 6,
        averageMonthlyExpenses: 0,
        highestExpenseCategory: null,
        bestBalanceMonth: '2026-12',
      },
      debts: {
        totalVolume: 0,
        totalOwed: 0,
        totalToReceive: 0,
        openDebtsCount: 0,
        paidDebtsCount: 0,
      },
    });

    let resolveFirst!: (value: ReturnType<typeof buildReport>) => void;
    let resolveSecond!: (value: ReturnType<typeof buildReport>) => void;
    const firstPromise = new Promise<ReturnType<typeof buildReport>>(resolve => {
      resolveFirst = resolve;
    });
    const secondPromise = new Promise<ReturnType<typeof buildReport>>(resolve => {
      resolveSecond = resolve;
    });

    testState.getReportOverview
      .mockResolvedValueOnce(buildReport(120))
      .mockRejectedValueOnce(new Error('network blip'))
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);

    await act(async () => {
      root.render(
        <RefreshProvider>
          <Reports />
        </RefreshProvider>,
      );
      await Promise.resolve();
    });

    expect(testState.getReportOverview).toHaveBeenCalledTimes(1);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 120,00');

    // Failure for the same period keeps the already loaded report visible without showing an error card.
    await emitAppState('background');
    vi.advanceTimersByTime(500);
    await emitAppState('active');

    expect(testState.getReportOverview).toHaveBeenCalledTimes(2);
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 120,00');
    expect(getAllText(root)).not.toContain('Não foi possível carregar o relatório');

    // Start an older refetch, then supersede it with a newer refetch that resolves first.
    await emitAppState('background');
    vi.advanceTimersByTime(500);
    await emitAppState('active');
    expect(testState.getReportOverview).toHaveBeenCalledTimes(3);

    await emitAppState('background');
    vi.advanceTimersByTime(500);
    await emitAppState('active');
    expect(testState.getReportOverview).toHaveBeenCalledTimes(4);

    await act(async () => {
      resolveSecond(buildReport(300));
      await Promise.resolve();
    });
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 300,00');

    // Stale response resolving later must be discarded by the requestId guard.
    await act(async () => {
      resolveFirst(buildReport(50));
      await Promise.resolve();
    });
    expect(normalizeSpaces(getAllText(root))).toContain('R$ 300,00');
  });

  it('item 14 (C5): quando a sessão local (aberta sem internet) vira sessão de verdade, as telas relêem os dados frescos', async () => {
    const loads: string[] = [];
    function Probe() {
      const load = useCallback(() => {
        loads.push('load');
      }, []);
      useScreenRefresh(load);
      return null;
    }
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);
    const render = async () => {
      await act(async () => {
        root.render(
          <RefreshProvider>
            <Probe />
          </RefreshProvider>,
        );
        await Promise.resolve();
      });
    };

    // Abriu sem rede com os dados locais: a tela leu os dados guardados (tentativa que a sessão local serve da cache).
    testState.isLocalOnly = true;
    await render();
    expect(loads).toHaveLength(1);

    // Continua a ser sessão local: re-render não relê.
    await render();
    expect(loads).toHaveLength(1);

    // A renovação com o servidor deu certo: a sessão deixa de ser local e a tela relê sem tocar em nada.
    testState.isLocalOnly = false;
    await render();
    expect(loads).toHaveLength(2);
  });
});
