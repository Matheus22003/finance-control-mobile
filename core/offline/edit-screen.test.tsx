import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import { NoticeProvider } from '@/components/DiscreetNotice';
import { SafeAreaProvider } from '@/core/ui/safe-area-test-double';
import TransactionEdit from '@/app/transaction-edit';
import type { ConflictChoice, OfflineConflict, OfflineItem } from '@/core/offline/types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type OfflineSnapshot = { items: OfflineItem[]; online: boolean };

const testState = vi.hoisted(() => ({
  id: 'expense-1' as string,
  kind: 'expense' as 'expense' | 'income',
  alert: vi.fn(),
  back: vi.fn(),
  offline: {
    snapshot: { items: [], online: true } as OfflineSnapshot,
    listeners: new Set<() => void>(),
    submitUpdate: vi.fn(),
    resolveConflict: vi.fn(),
  },
}));

function setOffline(next: Partial<OfflineSnapshot>) {
  testState.offline.snapshot = { ...testState.offline.snapshot, ...next };
  for (const listener of [...testState.offline.listeners]) listener();
}

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: testState.alert },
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
  useLocalSearchParams: () => ({ id: testState.id, kind: testState.kind }),
}));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
const authorizedRequestStub = async <T,>(operation: (token: string) => Promise<T>): Promise<T> => operation('token');

vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: 'token',
    isRestoring: false,
    authorizedRequest: authorizedRequestStub,
  }),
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
        hasPending: snapshot.items.some(item => item.status === 'pending' || item.status === 'sending'),
        submitCreate: async () => 'sent',
        submitUpdate: (...args: unknown[]) => testState.offline.submitUpdate(...args),
        resolveConflict: (...args: unknown[]) => testState.offline.resolveConflict(...args),
        removeEntry: async () => 'done',
        retry: async () => undefined,
        discard: async () => undefined,
        syncNow: async () => undefined,
      }), [snapshot]);
    },
  };
});

const roots: Root[] = [];

async function flushMicrotasks(ticks = 14) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
}

function getAllText(root: Root): string {
  return root.container.queryAll(instance => instance.type === 'Text', { includeSelf: true }).map(getTextContent).join(' | ').replace(/\u00a0/g, ' ');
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
    await flushMicrotasks();
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

const serverExpense = { id: 'expense-1', description: 'Mercado ficticio', amount: 50, transactionDate: '2026-12-20', category: 'FOOD', updatedAt: '2026-12-20T10:00:00Z' };

function installServer() {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') throw new Error('Unexpected write: ' + method + ' ' + String(url));
    if (String(url).includes('/finance/expenses/')) return json(serverExpense);
    if (String(url).includes('/finance/incomes/')) return json({ ...serverExpense, category: undefined });
    throw new Error('Unexpected request: ' + String(url));
  });
  vi.stubGlobal('fetch', fetchMock);
}

function writes() {
  return fetchMock.mock.calls.filter(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') !== 'GET');
}

const conflict: OfflineConflict = {
  itemId: 'update:1',
  local: { description: 'Cafe do celular', amount: 18, transactionDate: '2026-12-24', category: 'FOOD' },
  server: { description: 'Cafe do servidor', amount: 22, transactionDate: '2026-12-21', category: 'FOOD' },
  serverUpdatedAt: '2026-12-24T12:30:00Z',
};

function conflictItem(overrides: Partial<Extract<OfflineItem, { op: 'update' }>> = {}): OfflineItem {
  return {
    op: 'update', id: 'update:1', resource: 'expense', serverId: 'expense-1', expectedUpdatedAt: '2026-12-20T10:00:00Z',
    payload: { description: 'Cafe do celular', amount: 18, transactionDate: '2026-12-24', category: 'FOOD' },
    status: 'failed', attempts: 1, errorKind: 'conflict', conflict, error: 'Este lançamento mudou em outro aparelho. Escolha qual versão manter.',
    createdAt: '2026-12-24T12:00:00Z', ...overrides,
  };
}

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<SafeAreaProvider><NoticeProvider><TransactionEdit /></NoticeProvider></SafeAreaProvider>);
    await flushMicrotasks();
  });
  roots.push(root);
  return root;
}

/** Diálogo de aviso do design system aberto (Modal visível), ou null. */
function noticeModal(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true && getTextContent(instance).includes('Entendi'), { includeSelf: true })[0] ?? null;
}

/** Texto do diálogo de aviso aberto. */
function noticeText(root: Root): string {
  const modal = noticeModal(root);
  return modal ? getTextContent(modal) : '';
}

/** Aviso discreto não bloqueante (faixa flutuante), ou null. */
function discreetNotice(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.props.testID === 'aviso-discreto', { includeSelf: true })[0] ?? null;
}

describe('editing a transaction with the offline queue', () => {
  beforeEach(() => {
    testState.id = 'expense-1';
    testState.kind = 'expense';
    testState.alert.mockReset();
    testState.back.mockReset();
    testState.offline.snapshot = { items: [], online: true };
    testState.offline.listeners.clear();
    testState.offline.submitUpdate.mockReset();
    testState.offline.resolveConflict.mockReset();
    installServer();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
    vi.unstubAllGlobals();
  });

  it('loads the entry and sends the edit with the updatedAt the phone knew', async () => {
    testState.offline.submitUpdate.mockResolvedValue({ status: 'sent' });
    const root = await renderScreen();
    expect(input(root, 'Descrição').props.value).toBe('Mercado ficticio');
    expect(input(root, 'Valor').props.value).toBe('50');

    await type(root, 'Valor', '55,5');
    await type(root, 'Descrição', 'Mercado editado');
    await press(root, 'Salvar alterações');

    expect(testState.offline.submitUpdate).toHaveBeenCalledWith('expense', 'expense-1', { description: 'Mercado editado', amount: 55.5, transactionDate: '2026-12-20', category: 'FOOD' }, '2026-12-20T10:00:00Z');
    expect(writes()).toHaveLength(0);
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeModal(root)).toBeNull();
    expect(discreetNotice(root)).toBeNull();
    expect(testState.back).toHaveBeenCalledOnce();
  });

  it('keeps the edit on the device and shows the discreet design-system notice (no native dialog, no OK) when there is no connection', async () => {
    testState.offline.snapshot = { items: [], online: false };
    testState.offline.submitUpdate.mockResolvedValue({ status: 'queued' });
    const root = await renderScreen();

    await type(root, 'Descrição', 'Mercado offline');
    await press(root, 'Salvar alterações');

    // Aviso discreto do design system: texto em português, anunciado em voz educada, sem Modal e sem OK.
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeModal(root)).toBeNull();
    const band = discreetNotice(root);
    expect(band).not.toBeNull();
    expect(band!.type).not.toBe('Modal');
    const bandText = getTextContent(band!);
    expect(bandText).toContain('Alteração guardada no aparelho');
    expect(bandText).toContain('Sem conexão com o servidor agora. A mudança já aparece nas suas finanças e será enviada sozinha quando a conexão voltar.');
    const polite = root.container.queryAll(instance => instance.props.accessibilityLiveRegion === 'polite' && getTextContent(instance).includes('Alteração guardada no aparelho'), { includeSelf: true });
    expect(polite.length).toBeGreaterThanOrEqual(1);
    expect(testState.back).toHaveBeenCalledOnce();
    expect(writes()).toHaveLength(0);
  });

  it('opens the conflict comparison when the server refuses the edit and lets the person keep the phone version', async () => {
    testState.offline.submitUpdate.mockResolvedValue({ status: 'conflict', itemId: 'update:1', conflict });
    testState.offline.resolveConflict.mockResolvedValue('sent');
    const root = await renderScreen();

    await type(root, 'Valor', '18');
    await press(root, 'Salvar alterações');

    expect(testState.back).not.toHaveBeenCalled();
    let text = getAllText(root);
    expect(text).toContain('Alteração em conflito');
    expect(text).toContain('Neste celular');
    expect(text).toContain('No servidor');
    expect(text).toContain('Cafe do celular');
    expect(text).toContain('Cafe do servidor');
    expect(text).toContain('R$ 18,00');
    expect(text).toContain('R$ 22,00');
    expect(text).toContain('24/12/2026');
    expect(text).toContain('21/12/2026');
    expect(pressables(root, 'Manter o do celular')).toHaveLength(1);
    expect(pressables(root, 'Manter os dois')).toHaveLength(1);
    expect(pressables(root, 'Ficar com o do servidor')).toHaveLength(1);
    expect(testState.alert).not.toHaveBeenCalled();

    await press(root, 'Manter o do celular');
    expect(testState.offline.resolveConflict).toHaveBeenCalledWith('update:1', { type: 'use-local' });
    expect(testState.back).toHaveBeenCalledOnce();
    expect(getAllText(root)).not.toContain('Alteração em conflito');
  });

  it('offers keeping both and keeping the server version', async () => {
    testState.offline.snapshot = { items: [conflictItem()], online: true };
    testState.offline.resolveConflict.mockResolvedValue('sent');
    const root = await renderScreen();

    // A tela de um item em conflito já abre a comparação com os dados do celular preenchidos.
    expect(getAllText(root)).toContain('Alteração em conflito');
    expect(input(root, 'Descrição').props.value).toBe('Cafe do celular');
    expect(input(root, 'Valor').props.value).toBe('18');

    await press(root, 'Manter os dois');
    expect(testState.offline.resolveConflict).toHaveBeenLastCalledWith('update:1', { type: 'keep-both' });
    expect(testState.back).toHaveBeenCalledOnce();
    void ((undefined as unknown) as ConflictChoice);
  });

  it('keeps the server version and discards the phone edit', async () => {
    testState.offline.snapshot = { items: [conflictItem()], online: true };
    testState.offline.resolveConflict.mockResolvedValue('discarded');
    const root = await renderScreen();

    await press(root, 'Ficar com o do servidor');
    expect(testState.offline.resolveConflict).toHaveBeenCalledWith('update:1', { type: 'use-server' });
    expect(testState.back).toHaveBeenCalledOnce();
  });

  it('lets the person decide later: closes the comparison and keeps the conflicting edit in the queue', async () => {
    testState.offline.snapshot = { items: [conflictItem()], online: true };
    const root = await renderScreen();
    expect(getAllText(root)).toContain('Alteração em conflito');

    await press(root, 'Decidir depois');
    expect(getAllText(root)).not.toContain('Alteração em conflito');
    expect(testState.offline.resolveConflict).not.toHaveBeenCalled();
    expect(testState.back).not.toHaveBeenCalled();
    expect(testState.offline.snapshot.items).toHaveLength(1);
  });

  it('shows the reason and does not close the screen when the resolution fails', async () => {
    testState.offline.snapshot = { items: [conflictItem()], online: true };
    testState.offline.resolveConflict.mockRejectedValue(new Error('O servidor não aceitou a alteração. Confira os dados e toque em Descartar.'));
    const root = await renderScreen();

    await press(root, 'Manter o do celular');
    expect(getAllText(root)).toContain('O servidor não aceitou a alteração. Confira os dados e toque em Descartar.');
    expect(getAllText(root)).toContain('Alteração em conflito');
    expect(testState.back).not.toHaveBeenCalled();
  });

  it('re-opens the comparison with the new server state when the server changed again during resolution', async () => {
    testState.offline.snapshot = { items: [conflictItem()], online: true };
    const newer: OfflineConflict = { ...conflict, server: { description: 'Servidor mudou de novo', amount: 40, transactionDate: '2026-12-22', category: 'OTHER' }, serverUpdatedAt: '2026-12-24T13:00:00Z' };
    testState.offline.resolveConflict.mockImplementation(async () => {
      setOffline({ items: [conflictItem({ conflict: newer, attempts: 2 })] });
      return 'failed';
    });
    const root = await renderScreen();

    await press(root, 'Manter o do celular');
    const text = getAllText(root);
    expect(text).toContain('Alteração em conflito');
    expect(text).toContain('Servidor mudou de novo');
    expect(text).toContain('R$ 40,00');
    expect(testState.back).not.toHaveBeenCalled();
  });

  it('pre-fills a pending offline edit with the new content and resends it using the original expected version', async () => {
    testState.offline.snapshot = {
      online: false,
      items: [{
        op: 'update', id: 'update:7', resource: 'expense', serverId: 'expense-1', expectedUpdatedAt: '2026-12-20T10:00:00Z',
        payload: { description: 'Editado offline', amount: 61, transactionDate: '2026-12-20', category: 'FOOD' },
        status: 'pending', attempts: 0, createdAt: '2026-12-24T12:00:00Z',
      }],
    };
    testState.offline.submitUpdate.mockResolvedValue({ status: 'queued' });
    const root = await renderScreen();

    expect(input(root, 'Descrição').props.value).toBe('Editado offline');
    expect(input(root, 'Valor').props.value).toBe('61');

    await type(root, 'Valor', '62');
    await press(root, 'Salvar alterações');
    expect(testState.offline.submitUpdate).toHaveBeenCalledWith('expense', 'expense-1', { description: 'Editado offline', amount: 62, transactionDate: '2026-12-20', category: 'FOOD' }, '2026-12-20T10:00:00Z');
  });

  it('edits a transaction that only exists on the device without loading it from the server', async () => {
    testState.id = 'local:9';
    testState.offline.snapshot = {
      online: false,
      items: [{
        op: 'create', id: 'local:9', resource: 'income', payload: { description: 'Freela ficticio', amount: 300, transactionDate: '2026-12-24' },
        idempotencyKey: 'chave', status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z',
      }],
    };
    testState.kind = 'income';
    testState.offline.submitUpdate.mockResolvedValue({ status: 'queued' });
    const root = await renderScreen();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(input(root, 'Descrição').props.value).toBe('Freela ficticio');
    await type(root, 'Valor', '350');
    await press(root, 'Salvar alterações');

    expect(testState.offline.submitUpdate).toHaveBeenCalledWith('income', 'local:9', { description: 'Freela ficticio', amount: 350, transactionDate: '2026-12-24' });
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeModal(root)).toBeNull();
    expect(discreetNotice(root)).not.toBeNull();
    expect(getTextContent(discreetNotice(root)!)).toContain('Alteração guardada no aparelho');
    expect(getTextContent(discreetNotice(root)!)).toContain('O lançamento ainda não foi enviado ao servidor. A versão atualizada será enviada sozinha quando a conexão voltar.');
    expect(testState.back).toHaveBeenCalledOnce();
  });

  it('explains that changing the type needs connection and does not call conversion offline', async () => {
    testState.offline.snapshot = { items: [], online: false };
    const root = await renderScreen();

    await press(root, 'Receita');
    await press(root, 'Salvar alterações');

    expect(testState.alert).not.toHaveBeenCalled();
    expect(discreetNotice(root)).toBeNull();
    // O bloqueio usa o padrão offline do design system (OfflineNotice inline na tela), sem pop-up nem Modal.
    expect(noticeModal(root)).toBeNull();
    const offlineCards = root.container.queryAll(instance => instance.props.accessibilityRole === 'alert' && getTextContent(instance).includes('Sem conexão com o servidor'), { includeSelf: true });
    expect(offlineCards).toHaveLength(1);
    const cardText = getTextContent(offlineCards[0]!);
    expect(cardText).toBe('!Sem conexão com o servidorAlterar o tipo do lançamento precisa de internet. Conecte-se e tente novamente.Verificar conexão');
    expect(pressables(root, 'Verificar conexão')).toHaveLength(1);
    // O cartão aparece dentro do formulário, antes do botão de salvar: não cobre nem tranca a tela.
    const all = root.container.queryAll(() => true, { includeSelf: true });
    const cardIndex = all.findIndex(node => node.props.accessibilityRole === 'alert' && getTextContent(node).includes('Sem conexão com o servidor'));
    const saveIndex = all.findIndex(node => node.type === 'Pressable' && getTextContent(node) === 'Salvar alterações');
    expect(cardIndex).toBeGreaterThan(0);
    expect(cardIndex).toBeLessThan(saveIndex);
    expect(testState.offline.submitUpdate).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
    expect(testState.back).not.toHaveBeenCalled();
  });

  it('still converts online through the server as before', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET' && String(url).includes('/finance/expenses/')) return json(serverExpense);
      if (method === 'POST' && String(url).includes('/conversion')) {
        return json({ sourceId: 'expense-1', sourceType: 'EXPENSE', id: 'income-9', type: 'INCOME', description: 'Reembolso', amount: 50, transactionDate: '2026-12-20', category: null });
      }
      throw new Error('Unexpected request: ' + method + ' ' + String(url));
    });
    testState.offline.snapshot = { items: [], online: true };
    const root = await renderScreen();

    await press(root, 'Receita');
    await press(root, 'Salvar alterações');

    expect(testState.offline.submitUpdate).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url, init]) => String(url).includes('/transactions/expense-1/conversion') && (init as RequestInit).method === 'POST')).toBe(true);
    expect(testState.back).toHaveBeenCalledOnce();
  });

  it('shows the error message when the server refuses the edit with a terminal error', async () => {
    // OfflineSubmitError real: o controlador já entrega a mensagem traduzida.
    const { OfflineSubmitError } = await import('@/core/offline/context');
    testState.offline.submitUpdate.mockRejectedValue(new OfflineSubmitError('O servidor não aceitou a alteração. Confira os dados e toque em Descartar.'));
    const root = await renderScreen();

    await type(root, 'Descrição', 'Mercado');
    await press(root, 'Salvar alterações');
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeText(root)).toContain('Não foi possível salvar');
    expect(noticeText(root)).toContain('O servidor não aceitou a alteração. Confira os dados e toque em Descartar.');
    expect(testState.back).not.toHaveBeenCalled();
  });

  it('shows the field validation in the design-system dialog instead of a native pop-up', async () => {
    const root = await renderScreen();
    await type(root, 'Descrição', '');
    await press(root, 'Salvar alterações');
    expect(testState.alert).not.toHaveBeenCalled();
    expect(discreetNotice(root)).toBeNull();
    expect(noticeText(root)).toContain('Revise os dados');
    expect(noticeText(root)).toContain('Informe descrição, valor positivo e uma data válida (dd/mm/aaaa).');
    expect(testState.offline.submitUpdate).not.toHaveBeenCalled();
    expect(testState.back).not.toHaveBeenCalled();
    await press(root, 'Entendi');
    expect(noticeModal(root)).toBeNull();
  });
});
