import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import type { ReportOverview } from '@/core/api/finance-api';
import type { CachedReport, ReportCache } from '@/core/offline/report-cache';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  online: true,
  listeners: new Set<() => void>(),
  cache: null as (ReportCache & { data: Record<string, CachedReport | undefined> }) | null,
  alert: vi.fn(),
  getReportOverview: vi.fn(),
  downloadReportCsv: vi.fn(),
  share: vi.fn(),
}));

function setOnline(online: boolean) {
  testState.online = online;
  for (const listener of [...testState.listeners]) listener();
}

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
    Share: { share: testState.share },
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    View: host('View'),
  };
});
vi.mock('expo-file-system', () => ({
  File: class { write() {} },
  Paths: { cache: '/cache', document: '/documentos' },
  Directory: class {},
}));
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn().mockResolvedValue(false), shareAsync: vi.fn() }));
vi.mock('expo-router', () => ({ useFocusEffect: () => undefined }));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children, refreshControl }: { children?: ReactNode; refreshControl?: ReactNode }) =>
      React.createElement('Screen', null, refreshControl, children),
  };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/api/finance-api', () => ({
  getReportOverview: (...args: unknown[]) => testState.getReportOverview(...args),
  downloadReportCsv: (...args: unknown[]) => testState.downloadReportCsv(...args),
}));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: 'token',
    isRestoring: false,
    user: { id: 'user-a', displayName: 'Pessoa Ficticia', email: 'pessoa@example.invalid' },
    authorizedRequest: async (operation: (token: string) => Promise<unknown>) => operation('token'),
  }),
}));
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
        refreshOnline: async () => testState.online,
        submitCreate: async () => 'sent', submitUpdate: async () => ({ status: 'sent' }), resolveConflict: async () => 'sent',
        removeEntry: async () => 'done', retry: async () => undefined, discard: async () => undefined, syncNow: async () => undefined,
      }), [online]);
    },
  };
});
vi.mock('@/core/offline/report-cache', async importOriginal => {
  const actual = await importOriginal<typeof import('@/core/offline/report-cache')>();
  return { ...actual, createReportCache: () => testState.cache! };
});
vi.mock('@/core/refresh/refresh-context', async () => {
  const React = await import('react');
  return {
    useScreenRefresh: (load: () => void | Promise<void>, key: string) => {
      React.useEffect(() => {
        void load();
      }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
    },
  };
});

import Reports from '@/app/(tabs)/reports';
import { createMemoryReportCache } from '@/core/offline/report-cache';

const roots: Root[] = [];

function report(balance: number, from = '2026-07', to = '2026-12'): ReportOverview {
  return {
    fromMonth: from, toMonth: to, monthCount: 6, generatedAt: `${to}-01T10:00:00Z`,
    finance: {
      totalIncome: balance, totalExpenses: 0, balance, savingsRatePercentage: 100, incomeCount: 1, expenseCount: 0,
      months: [], expenseCategories: [], topExpenses: [],
    },
    highlights: { averageMonthlyIncome: balance / 6, averageMonthlyExpenses: 0, highestExpenseCategory: null, bestBalanceMonth: to },
    debts: { totalVolume: 0, totalOwed: 0, totalToReceive: 0, openDebtsCount: 0, paidDebtsCount: 0, months: [], categories: [], topDebts: [] },
  };
}

async function flush(ticks = 12) {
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

async function press(root: Root, text: string) {
  const target = pressables(root, text)[0];
  if (!target) throw new Error('Expected pressable ' + text);
  await act(async () => {
    target.props.onPress?.();
    await flush();
  });
}

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<Reports />);
    await flush();
  });
  roots.push(root);
  return root;
}

describe('reports without connection', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T14:30:00Z'));
    testState.online = true;
    testState.listeners.clear();
    testState.cache = createMemoryReportCache();
    testState.alert.mockReset();
    testState.getReportOverview.mockReset();
    testState.downloadReportCsv.mockReset();
    testState.share.mockReset();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.useRealTimers();
  });

  it('shows the last loaded report with an outdated badge instead of calling the API when opened offline', async () => {
    const cached: CachedReport = { from: '2026-07', to: '2026-12', savedAt: '2026-12-22T17:05:00Z', report: report(120) };
    await testState.cache!.save('user-a', cached);
    testState.online = false;

    const root = await renderScreen();
    const text = getAllText(root);
    expect(testState.getReportOverview).not.toHaveBeenCalled();
    expect(text).toContain('Desatualizado');
    expect(text).toContain('Sem conexão com o servidor. Este é o último relatório carregado em 22/12/2026');
    expect(text).toContain('R$ 120,00');
    expect(text).not.toContain('Não foi possível carregar o relatório');

    // Exportar e trocar de período dependem do servidor e ficam desligados.
    expect(pressables(root, 'Exportar CSV')[0]!.props.disabled).toBe(true);
    expect(pressables(root, 'Período anterior')[0]!.props.disabled).toBe(true);
    await press(root, 'Exportar CSV');
    expect(testState.downloadReportCsv).not.toHaveBeenCalled();
    expect(testState.alert).not.toHaveBeenCalled();

    // O toque no tab (nova carga) sem conexão continua sem chamar a API e mantém o último estado.
    const refresh = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => { refresh.props.onRefresh?.(); await flush(); });
    expect(testState.getReportOverview).not.toHaveBeenCalled();
    expect(getAllText(root)).toContain('R$ 120,00');
    expect(getAllText(root)).toContain('Desatualizado');
  });

  it('explains that offline reports are unavailable when nothing was loaded yet for this account', async () => {
    // Relatório salvo pertence a outra conta: nunca aparece para esta.
    await testState.cache!.save('user-b', { from: '2026-07', to: '2026-12', savedAt: '2026-12-22T17:05:00Z', report: report(999) });
    testState.online = false;

    const root = await renderScreen();
    const text = getAllText(root);
    expect(text).toContain('Sem conexão com o servidor');
    expect(text).toContain('Carregar relatórios precisa de internet. Conecte-se e tente novamente.');
    expect(text).not.toContain('Desatualizado');
    expect(text).not.toContain('R$ 999,00');
    expect(text).not.toContain('Não foi possível carregar o relatório');
    expect(testState.getReportOverview).not.toHaveBeenCalled();
  });

  it('saves the report that was just loaded online and marks it outdated if a later refresh cannot reach the server', async () => {
    testState.getReportOverview.mockResolvedValueOnce(report(120));
    const root = await renderScreen();
    expect(getAllText(root)).toContain('R$ 120,00');
    expect(getAllText(root)).not.toContain('Desatualizado');
    const memory = testState.cache!;
    const now = new Date().toISOString();
    expect(memory.data['user-a']).toMatchObject({ from: '2026-07', to: '2026-12', savedAt: now });
    expect(memory.data['user-a']!.report.finance.balance).toBe(120);

    // Mesmo período, servidor fora: mantém o relatório visível e passa a avisar que está desatualizado.
    testState.getReportOverview.mockRejectedValueOnce(new TypeError('Network request failed'));
    const refresh = root.container.queryAll(instance => instance.type === 'RefreshControl', { includeSelf: true })[0]!;
    await act(async () => { refresh.props.onRefresh?.(); await flush(); });
    expect(testState.getReportOverview).toHaveBeenCalledTimes(2);
    expect(getAllText(root)).toContain('R$ 120,00');
    expect(getAllText(root)).toContain('Desatualizado');
    expect(getAllText(root)).not.toContain('Não foi possível carregar o relatório');
  });

  it('reloads the current report from the server and removes the badge when the connection returns', async () => {
    await testState.cache!.save('user-a', { from: '2026-07', to: '2026-12', savedAt: '2026-12-22T17:05:00Z', report: report(120) });
    testState.online = false;
    testState.getReportOverview.mockResolvedValue(report(340));
    const root = await renderScreen();
    expect(getAllText(root)).toContain('Desatualizado');
    expect(getAllText(root)).toContain('R$ 120,00');

    await act(async () => { setOnline(true); await flush(); });
    expect(testState.getReportOverview).toHaveBeenCalledOnce();
    const text = getAllText(root);
    expect(text).not.toContain('Desatualizado');
    expect(text).toContain('R$ 340,00');
    expect(pressables(root, 'Exportar CSV')[0]!.props.disabled).toBe(false);
    expect(pressables(root, 'Período anterior')[0]!.props.disabled).toBe(false);
  });

  it('shows the export failure in the design-system notice dialog instead of a native pop-up', async () => {
    testState.getReportOverview.mockResolvedValue(report(120));
    testState.downloadReportCsv.mockRejectedValue(new TypeError('Network request failed'));
    const root = await renderScreen();
    await press(root, 'Exportar CSV');
    expect(testState.alert).not.toHaveBeenCalled();
    const modals = root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true });
    expect(modals).toHaveLength(1);
    const card = root.container.queryAll(instance => instance.props.accessibilityRole === 'alert' && instance.props.accessibilityViewIsModal === true, { includeSelf: true });
    expect(card).toHaveLength(1);
    expect(getTextContent(card[0]!)).toBe('!Não foi possível exportarVerifique sua conexão e tente novamente.Entendi');
    await press(root, 'Entendi');
    expect(root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })).toHaveLength(0);
    // O relatório continua na tela depois de fechar o aviso.
    expect(getAllText(root)).toContain('R$ 120,00');
  });

  it('exports the CSV online as before', async () => {
    testState.getReportOverview.mockResolvedValue(report(120));
    testState.downloadReportCsv.mockResolvedValue('mes,valor\n2026-12,120');
    const root = await renderScreen();
    await press(root, 'Exportar CSV');
    expect(testState.downloadReportCsv).toHaveBeenCalledOnce();
    expect(testState.share).toHaveBeenCalledWith(expect.objectContaining({ message: 'mes,valor\n2026-12,120' }));
  });

  // UX-009: no print do M30 o cartão dizia «julho de 2026 — dezembro de 2026» e, ao lado, «Melhor
  // mês: 2026-07». O destaque tem de usar o mesmo mês por extenso do período.
  it('shows the best month by name, not as a raw YYYY-MM (UX-009)', async () => {
    const data = report(120);
    data.highlights.bestBalanceMonth = '2026-07';
    testState.getReportOverview.mockResolvedValue(data);
    const root = await renderScreen();
    const text = getAllText(root);
    expect(text).toContain('Melhor mês | julho de 2026');
    expect(text).not.toContain('2026-07');
  });

  it('keeps the dash when the server sends no best month', async () => {
    const data = report(120);
    data.highlights.bestBalanceMonth = null;
    testState.getReportOverview.mockResolvedValue(data);
    const root = await renderScreen();
    expect(getAllText(root)).toContain('Melhor mês | —');
  });

  // UX-008: «-R$ 45,67» (Intl, hífen colado) no Início contra «− R$ 45,67» na lista. Uma só grafia.
  it('writes a negative balance with the same minus sign as the month list (UX-008)', async () => {
    testState.getReportOverview.mockResolvedValue(report(-45.67));
    const root = await renderScreen();
    const text = getAllText(root);
    expect(text).toContain('− R$ 45,67');
    expect(text).not.toContain('-R$');
  });
});
