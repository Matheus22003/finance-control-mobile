import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import CreateScreen from '@/app/create';
import { createExpense, createIncome } from '@/core/api/finance-api';
import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';
import { OfflineSubmitError } from '@/core/offline/context';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  accessToken: 'token' as string | null,
  refresh: vi.fn(),
  alert: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  submitCreate: vi.fn(),
}));

vi.mock('@/core/offline/context', async () => {
  const actual = await vi.importActual<typeof import('@/core/offline/context')>('@/core/offline/context');
  const React = await import('react');
  return {
    ...actual,
    useOffline: () => React.useMemo(() => ({
      items: [],
      online: true,
      hasPending: false,
      submitCreate: testState.submitCreate,
      removeEntry: async () => 'done',
      retry: async () => undefined,
      discard: async () => undefined,
      syncNow: async () => undefined,
    }), []),
  };
});

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: testState.alert },
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('expo-router', () => ({
  Redirect: () => null,
  router: { back: testState.back, replace: testState.replace },
}));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: testState.accessToken,
    isRestoring: false,
    authorizedRequest: (operation: (token: string) => Promise<unknown>, options?: { replayOnUnauthorized?: boolean }) =>
      withAuthorizedAccessToken(testState.accessToken, testState.refresh, operation, options),
  }),
}));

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
    .join(' | ');
}

function input(root: Root, label: string): TestInstance {
  const match = root.container.queryAll(
    instance => instance.type === 'TextInput' && String(instance.props.accessibilityLabel).startsWith(label),
    { includeSelf: true },
  )[0];
  if (!match) throw new Error('Expected input labelled ' + label);
  return match;
}

async function type(root: Root, label: string, value: string) {
  await act(async () => {
    input(root, label).props.onChangeText?.(value);
    await flushMicrotasks();
  });
}

async function press(root: Root, name: string) {
  const match = root.container.queryAll(
    instance => instance.props.accessibilityRole === 'button' &&
      (instance.props.accessibilityLabel === name || getTextContent(instance) === name),
    { includeSelf: true },
  )[0];
  if (!match) throw new Error('Expected button named ' + name);
  await act(async () => {
    match.props.onPress?.();
    await flushMicrotasks();
  });
}

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<CreateScreen />);
    await flushMicrotasks();
  });
  roots.push(root);
  return root;
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => handler(String(url), init));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const created = { id: 'tx-1', description: 'Mercado', amount: 10, transactionDate: '2026-12-20', category: 'FOOD' };

describe('new transaction screen', () => {
  beforeEach(() => {
    testState.accessToken = 'token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    testState.replace.mockReset();
    testState.submitCreate.mockReset();
    testState.submitCreate.mockResolvedValue('sent');
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.unstubAllGlobals();
  });

  it('shows categories in Portuguese instead of the stored codes', async () => {
    stubFetch(() => json(created));
    const root = await renderScreen();
    const text = getAllText(root);

    expect(text).toContain('Alimentação');
    expect(text).toContain('Transporte');
    expect(text).toContain('Moradia');
    expect(text).not.toContain('FOOD');
    expect(text).not.toContain('TRANSPORT');
  });

  it('starts the date on today in dd/mm/aaaa and lets the person pick another day', async () => {
    testState.submitCreate.mockImplementation(async (resource: 'expense' | 'income', payload: { description: string; amount: number; transactionDate: string; category?: string }) => {
      await withAuthorizedAccessToken(testState.accessToken, testState.refresh, token => createExpense(token, payload as Required<typeof payload>, { idempotencyKey: 'uuid-1' }));
      return 'sent';
    });
    const fetchMock = stubFetch(() => json(created));
    const root = await renderScreen();

    const date = input(root, 'Data');
    expect(date.props.placeholder).toBe('dd/mm/aaaa');
    expect(String(date.props.value)).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(date.props.maxLength).toBe(10);

    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Mercado');
    await type(root, 'Data', '20062026');
    expect(input(root, 'Data').props.value).toBe('20/06/2026');

    await press(root, 'Salvar lançamento');

    const posts = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String((posts[0]![1] as RequestInit).body)).transactionDate).toBe('2026-06-20');
    expect(((posts[0]![1] as RequestInit).headers as Headers).get('Idempotency-Key')).toBe('uuid-1');
    expect(testState.replace).toHaveBeenCalledWith('/finances');
    expect(testState.alert).not.toHaveBeenCalled();
  });

  it('refuses an impossible date without calling the API', async () => {
    const fetchMock = stubFetch(() => json(created));
    const root = await renderScreen();

    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Mercado');
    await type(root, 'Data', '31022026');
    await press(root, 'Salvar lançamento');

    expect(testState.submitCreate).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toHaveLength(0);
    expect(testState.alert).toHaveBeenCalledWith('Revise a data', 'Informe uma data válida no formato dd/mm/aaaa.');
  });

  it('sends the chosen category code even though the chip reads in Portuguese', async () => {
    const fetchMock = stubFetch(() => json(created));
    const root = await renderScreen();

    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Ônibus');
    await press(root, 'Transporte');
    await press(root, 'Salvar lançamento');

    const [resource, payload] = testState.submitCreate.mock.calls[0]! as [string, Record<string, unknown>];
    expect(resource).toBe('expense');
    expect(payload).toMatchObject({ description: 'Ônibus', amount: 10, category: 'TRANSPORT' });
    expect(payload.transactionDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('submits income without a category and tells the person when the entry was saved on the device only', async () => {
    testState.submitCreate.mockResolvedValue('queued');
    const root = await renderScreen();

    await press(root, 'Receita');
    await type(root, 'Valor', '1500,50');
    await type(root, 'Descrição', 'Freela ficticio');
    await press(root, 'Salvar lançamento');

    const [resource, payload] = testState.submitCreate.mock.calls[0]! as [string, Record<string, unknown>];
    expect(resource).toBe('income');
    expect(payload).toEqual({ description: 'Freela ficticio', amount: 1500.5, transactionDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(testState.alert).toHaveBeenCalledWith('Salvo no aparelho', 'Sem conexão com o servidor agora. O lançamento já aparece nas suas finanças e será enviado sozinho quando a conexão voltar.');
    expect(testState.replace).toHaveBeenCalledWith('/finances');
  });

  it('shows the reason and stays on the form when the server refuses the entry', async () => {
    testState.submitCreate.mockRejectedValue(new OfflineSubmitError('O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.'));
    const root = await renderScreen();

    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Mercado');
    await press(root, 'Salvar lançamento');

    expect(testState.alert).toHaveBeenCalledWith('Não foi possível salvar', 'O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.');
    expect(testState.replace).not.toHaveBeenCalled();
  });

  it('shows a generic message for an unexpected failure', async () => {
    testState.submitCreate.mockRejectedValue(new Error('boom'));
    const root = await renderScreen();

    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Mercado');
    await press(root, 'Salvar lançamento');

    expect(testState.alert).toHaveBeenCalledWith('Não foi possível salvar', 'O lançamento não foi criado. Tente novamente.');
  });
});
