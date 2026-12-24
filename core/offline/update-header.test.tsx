import { act, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

// Ponta a ponta sem dublê de API: TransactionEdit (real) -> OfflineProvider (real, sem apiImpl) ->
// finance-api -> fetch (único dublê). Prova que o updatedAt que veio no GET chega ao cabeçalho
// X-Expected-Updated-At do PUT.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  alert: vi.fn(),
  back: vi.fn(),
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: testState.alert },
    AppState: { addEventListener: () => ({ remove: () => undefined }) },
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('expo-router', () => ({
  Redirect: () => null,
  router: { back: testState.back },
  useLocalSearchParams: () => ({ id: 'expense-1', kind: 'expense' }),
}));

vi.mock('expo-network', () => ({
  addNetworkStateListener: () => ({ remove: () => undefined }),
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
}));

vi.mock('expo-file-system', () => ({
  Directory: class {},
  File: class {},
  Paths: { document: '/documentos' },
}));

vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));

const authorizedRequestStub = async <T,>(operation: (token: string) => Promise<T>): Promise<T> => operation('token');

vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    user: { id: 'user-a', displayName: 'Pessoa Ficticia', email: 'ficticia@example.invalid' },
    accessToken: 'token',
    isRestoring: false,
    authorizedRequest: authorizedRequestStub,
    signOut: vi.fn(),
  }),
}));

vi.mock('@/core/refresh/refresh-context', () => ({
  useNotifyRefreshHint: () => vi.fn(),
}));

import TransactionEdit from '@/app/transaction-edit';
import { createMemoryStorage } from './controller';
import { OfflineProvider } from './offline-context';

const roots: Root[] = [];

async function flush(ticks = 30) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}

function input(root: Root, label: string): TestInstance {
  const match = root.container.queryAll(
    instance => instance.type === 'TextInput' && String(instance.props.accessibilityLabel).startsWith(label),
    { includeSelf: true },
  )[0];
  if (!match) throw new Error('Expected input labelled ' + label);
  return match;
}

async function press(root: Root, text: string) {
  const target = root.container.queryAll(
    instance => instance.type === 'Pressable' && (getTextContent(instance) === text || instance.props.accessibilityLabel === text),
    { includeSelf: true },
  )[0];
  if (!target) throw new Error('Expected pressable ' + text);
  await act(async () => {
    target.props.onPress?.();
    await flush(40);
  });
}

describe('updatedAt from the GET to the X-Expected-Updated-At header (end to end, real provider and real API)', () => {
  afterEach(async () => {
    for (const root of roots.splice(0)) await act(async () => { root.unmount(); await flush(4); });
    vi.unstubAllGlobals();
    testState.alert.mockReset();
    testState.back.mockReset();
  });

  it('loads the expense from the server and sends the edit with the GET updatedAt in the PUT header', async () => {
    const requests: Array<{ method: string; path: string; expected: string | null; key: string | null; body: unknown }> = [];
    const fetchDouble = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = String(url).replace(/^https?:\/\/[^/]+/, '');
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      requests.push({ method, path, expected: headers.get('X-Expected-Updated-At'), key: headers.get('Idempotency-Key'), body });
      if (method === 'GET' && path.includes('/finance/expenses/')) {
        return Response.json({
          id: 'expense-1', description: 'Mercado ficticio', amount: 50, transactionDate: '2026-12-20', category: 'FOOD',
          updatedAt: '2026-12-20T10:00:00Z',
        });
      }
      if (method === 'PUT' && path.includes('/finance/expenses/expense-1')) {
        return Response.json({
          id: 'expense-1', description: 'Mercado editado', amount: 55.5, transactionDate: '2026-12-20', category: 'FOOD',
          updatedAt: '2026-12-24T12:30:00Z',
        });
      }
      throw new Error('Unexpected request: ' + method + ' ' + String(url));
    });
    vi.stubGlobal('fetch', fetchDouble);

    const storage = createMemoryStorage();
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);
    await act(async () => {
      root.render(<OfflineProvider storage={storage} checkOnlineImpl={async () => true}><TransactionEdit /></OfflineProvider>);
      await flush(40);
    });

    // O GET trouxe updatedAt do servidor; a tela preenche os campos com ele.
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'GET', path: '/api/v1/finance/expenses/expense-1' });
    expect(input(root, 'Descrição').props.value).toBe('Mercado ficticio');
    expect(input(root, 'Valor').props.value).toBe('50');

    await act(async () => {
      input(root, 'Descrição').props.onChangeText?.('Mercado editado');
      input(root, 'Valor').props.onChangeText?.('55,5');
      await flush(20);
    });
    await press(root, 'Salvar alterações');
    await act(async () => { await flush(40); });

    // O PUT saiu pela fila real com o cabeçalho igual ao updatedAt que veio do GET.
    const puts = requests.filter(request => request.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      method: 'PUT',
      path: '/api/v1/finance/expenses/expense-1',
      expected: '2026-12-20T10:00:00Z',
    });
    expect(puts[0]!.body).toMatchObject({ description: 'Mercado editado', amount: 55.5, transactionDate: '2026-12-20', category: 'FOOD' });
    // Edição não leva Idempotency-Key (só criação).
    expect(puts[0]!.key).toBeNull();
    expect(storage.data['user-a']!.items).toEqual([]);
    expect(testState.alert).not.toHaveBeenCalled();
    expect(testState.back).toHaveBeenCalledOnce();
  });
});
