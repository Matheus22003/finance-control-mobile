import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import Home from '@/app/(tabs)/index';
import type { OfflineItem } from '@/core/offline/types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(globalThis, { __DEV__: false });

const testState = vi.hoisted(() => ({
  signOut: vi.fn(),
  items: [] as OfflineItem[],
  getDashboard: vi.fn(),
}));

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

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    router: { push: vi.fn() },
    useFocusEffect: (effect: () => void | (() => void)) => {
      React.useEffect(() => effect(), [effect]);
    },
  };
});
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/IntelligentAnalysis', () => ({ IntelligentAnalysis: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children, refreshControl }: { children?: ReactNode; refreshControl?: ReactNode }) =>
      React.createElement('Screen', null, refreshControl, children),
  };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/api/finance-api', () => ({ getDashboard: testState.getDashboard }));
vi.mock('@/core/api/mobile-device-api', () => ({ sendMobilePushTest: vi.fn() }));
vi.mock('@/core/notifications/push-test-availability', () => ({ isPushTestEnabled: () => false }));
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
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: 'token',
    isRestoring: false,
    user: { id: 'u1', displayName: 'Pessoa Ficticia', email: 'ficticia@example.invalid' },
    signOut: testState.signOut,
    authorizedRequest: async <T,>(operation: (token: string) => Promise<T>) => operation('token'),
  }),
}));
vi.mock('@/core/offline/context', async () => {
  const React = await import('react');
  return {
    OfflineSubmitError: class OfflineSubmitError extends Error {},
    useOffline: () => React.useMemo(() => ({
      items: testState.items,
      online: true,
      hasPending: testState.items.some(item => item.status !== 'failed'),
      submitCreate: async () => 'sent',
      removeEntry: async () => 'done',
      retry: async () => undefined,
      discard: async () => undefined,
      syncNow: async () => undefined,
    }), []),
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
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ');
}

function pressable(root: Root, label: string): TestInstance {
  const match = root.container.queryAll(instance => instance.type === 'Pressable' && instance.props.accessibilityLabel === label, { includeSelf: true })[0];
  if (!match) throw new Error('Expected pressable ' + label);
  return match;
}

async function press(root: Root, label: string) {
  await act(async () => {
    pressable(root, label).props.onPress?.();
    await flushMicrotasks();
  });
}

async function renderHome() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<Home />);
    await flushMicrotasks();
  });
  roots.push(root);
  return root;
}

const pendingItem: OfflineItem = {
  op: 'create', id: 'local:1', resource: 'expense',
  payload: { description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-24', category: 'FOOD' },
  idempotencyKey: 'chave-1', status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z',
};

describe('sign out with offline pending items', () => {
  beforeEach(() => {
    testState.signOut.mockReset();
    testState.items = [];
    testState.getDashboard.mockReset();
    testState.getDashboard.mockResolvedValue({ balance: 0, totalIncome: 0, totalExpenses: 0 });
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => { root.unmount(); });
    }
  });

  it('signs out directly when there is nothing pending', async () => {
    const root = await renderHome();
    await press(root, 'Sair');
    expect(testState.signOut).toHaveBeenCalledOnce();
    expect(getAllText(root)).not.toContain('Sair com pendências?');
  });

  it('asks for confirmation before signing out with pending items and keeps the session if the person stays', async () => {
    testState.items = [pendingItem];
    const root = await renderHome();

    await press(root, 'Sair');
    expect(testState.signOut).not.toHaveBeenCalled();
    const text = getAllText(root);
    expect(text).toContain('Sair com pendências?');
    expect(text).toContain('Há 1 lançamento aguardando sincronizar nesta conta. Ele continua guardado neste aparelho e será enviado quando você entrar de novo nesta conta com internet.');
    expect(text).toContain('Sair mesmo assim');
    expect(text).toContain('Continuar aqui');

    await press(root, 'Continuar aqui');
    expect(testState.signOut).not.toHaveBeenCalled();
    expect(getAllText(root)).not.toContain('Sair com pendências?');
  });

  it('signs out anyway when the person confirms, keeping the pending queue untouched on the device', async () => {
    testState.items = [pendingItem, { ...pendingItem, id: 'local:2' } as OfflineItem];
    const root = await renderHome();

    await press(root, 'Sair');
    const text = getAllText(root);
    expect(text).toContain('Há 2 lançamentos aguardando sincronizar nesta conta. Eles continuam guardados neste aparelho e serão enviados quando você entrar de novo nesta conta com internet.');

    await press(root, 'Sair mesmo assim');
    expect(testState.signOut).toHaveBeenCalledOnce();
    expect(testState.items).toHaveLength(2);
  });
});

// UX-008: o saldo negativo do Início saía «-R$ 45,67» (hífen do Intl) e a lista do mês
// «− R$ 45,67» (menos tipográfico com espaço). O Início passa a usar a mesma grafia.
describe('UX-008: negative amounts use the same spelling as the month list', () => {
  beforeEach(() => {
    testState.items = [];
    testState.getDashboard.mockReset();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => { root.unmount(); });
    }
  });

  it('writes a negative balance with the typographic minus and a space', async () => {
    testState.getDashboard.mockResolvedValue({ balance: -45.67, totalIncome: 0, totalExpenses: 45.67 });
    const root = await renderHome();
    const text = getAllText(root).replace(/\u00a0/g, ' ');
    expect(text).toContain('Saldo disponível | − R$ 45,67');
    expect(text).not.toContain('-R$');
  });

  it('keeps a positive balance and zero as before', async () => {
    testState.getDashboard.mockResolvedValue({ balance: 45.67, totalIncome: 45.67, totalExpenses: 0 });
    const root = await renderHome();
    expect(getAllText(root).replace(/\u00a0/g, ' ')).toContain('Saldo disponível | R$ 45,67');
  });
});
