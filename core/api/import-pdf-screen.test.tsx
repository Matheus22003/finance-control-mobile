import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';
import ImportPdfScreen from '@/app/import-pdf';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  accessToken: 'expired-token' as string | null,
  refresh: vi.fn(),
  alert: vi.fn(),
  back: vi.fn(),
  chooseDocument: vi.fn(),
  deletedFiles: [] as string[],
  notifyRefresh: vi.fn(),
  online: true,
  offlineListeners: new Set<() => void>(),
  refreshOnline: vi.fn(async () => true),
}));

function setOnline(online: boolean) {
  testState.online = online;
  for (const listener of [...testState.offlineListeners]) listener();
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
}));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: testState.chooseDocument }));
vi.mock('expo-file-system', () => ({
  File: class {
    private readonly uri: string;

    constructor(uri: string) {
      this.uri = uri;
    }

    get size() {
      return 8;
    }

    async bytes() {
      return new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    }

    delete() {
      testState.deletedFiles.push(this.uri);
    }
  },
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return { Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children) };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/refresh/refresh-context', () => ({ useNotifyRefreshHint: () => testState.notifyRefresh }));
vi.mock('@/core/offline/context', async () => {
  const React = await import('react');
  return {
    useOffline: () => {
      const online = React.useSyncExternalStore(
        (listener: () => void) => {
          testState.offlineListeners.add(listener);
          return () => { testState.offlineListeners.delete(listener); };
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
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: testState.accessToken,
    isRestoring: false,
    authorizedRequest: (operation: (token: string) => Promise<unknown>, options?: { replayOnUnauthorized?: boolean }) =>
      withAuthorizedAccessToken(testState.accessToken, testState.refresh, operation, options),
  }),
}));

const draft = {
  id: 'draft-1',
  documentKind: 'STATEMENT',
  status: 'REVIEW',
  expiresAt: '2026-12-23T13:00:00Z',
  unparsedRows: 0,
  items: [{
    id: 'item-1',
    entry: { kind: 'EXPENSE', transactionDate: '2026-12-08', description: 'Cafe Exemplo', amountCents: 1500, category: 'OTHER' },
    reviewToken: 'token-1',
    matchCount: 1,
    matches: [{
      id: 'existing-1',
      source: 'EXISTING',
      entry: { kind: 'EXPENSE', transactionDate: '2026-12-08', description: 'Cafe Exemplo', amountCents: 1500, category: 'OTHER' },
      reason: 'SAME_DATE_AMOUNT_DESCRIPTION',
    }],
  }],
  receipt: null,
};
const receipt = {
  confirmedAt: '2026-12-22T13:10:00Z',
  saved: [{ itemId: 'item-1', transactionId: 'tx-1', kind: 'EXPENSE' }],
  skippedCount: 0,
};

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

function getByRole(root: Root, role: string, name?: string): TestInstance {
  const match = root.container.queryAll(
    instance =>
      instance.props.accessibilityRole === role &&
      (name === undefined || instance.props.accessibilityLabel === name || getTextContent(instance) === name),
    { includeSelf: true },
  )[0];
  if (!match) throw new Error('Expected role ' + role + ' named ' + name);
  return match;
}

function queryByRole(root: Root, role: string, name?: string): TestInstance | undefined {
  return root.container.queryAll(
    instance =>
      instance.props.accessibilityRole === role &&
      (name === undefined || instance.props.accessibilityLabel === name || getTextContent(instance) === name),
    { includeSelf: true },
  )[0];
}

async function press(root: Root, name: string) {
  await act(async () => {
    getByRole(root, 'button', name).props.onPress?.();
    await flushMicrotasks();
  });
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function bearer(url: string, init?: RequestInit) {
  return new Headers(init?.headers).get('Authorization');
}

const routes = {
  confirm: (token: string | null) => (token === 'Bearer expired-token' ? json({ detail: 'expired' }, 401) : json(receipt)),
  edit: (token: string | null) => (token === 'Bearer expired-token' ? json({ detail: 'expired' }, 401) : json(draft)),
  upload: () => json(draft),
  get: () => json(draft),
};

function useRoutes() {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (String(url).includes('/confirm') && method === 'POST') return routes.confirm(bearer(url, init));
    if (method === 'PUT') return routes.edit(bearer(url, init));
    if (method === 'POST') return routes.upload();
    return routes.get();
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: ReturnType<typeof useRoutes>, test: (url: string, init?: RequestInit) => boolean) {
  return fetchMock.mock.calls.filter(([url, init]) => test(String(url), init));
}

async function renderScreen() {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(<ImportPdfScreen />);
    await flushMicrotasks();
  });
  roots.push(root);
  return root;
}

async function openDraft(root: Root, fetchMock: ReturnType<typeof useRoutes>) {
  await press(root, 'Selecionar PDF');
  expect(testState.deletedFiles).toEqual(['cache/pick-1.pdf']);
  expect(callsTo(fetchMock, (url, init) => init?.method === 'POST' && !url.includes('/confirm'))).toHaveLength(1);
  expect(getAllText(root)).toContain('Revisar lançamentos');
  expect(getAllText(root)).toContain('Cafe Exemplo');
  await press(root, 'Importar: Cafe Exemplo');
}

async function acceptConfirmAlert(root: Root) {
  const confirm = getByRole(root, 'button', 'Confirmar');
  await act(async () => {
    confirm.props.onPress?.();
    await flushMicrotasks();
  });
}

describe('PDF import screen session renewal', () => {
  beforeEach(() => {
    testState.accessToken = 'expired-token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    testState.back.mockReset();
    testState.chooseDocument.mockReset();
    testState.deletedFiles.length = 0;
    testState.notifyRefresh.mockReset();
    testState.online = true;
    testState.offlineListeners.clear();
    testState.refreshOnline.mockReset();
    testState.refreshOnline.mockResolvedValue(true);
    routes.confirm = token => (token === 'Bearer expired-token' ? json({ detail: 'expired' }, 401) : json(receipt));
    routes.edit = token => (token === 'Bearer expired-token' ? json({ detail: 'expired' }, 401) : json(draft));
    routes.upload = () => json(draft);
    routes.get = () => json(draft);
    testState.chooseDocument.mockResolvedValue({ canceled: false, assets: [{ uri: 'cache/pick-1.pdf', name: 'ficticio.pdf' }] });
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.unstubAllGlobals();
  });

  it('renews an expired session on confirm without replaying, then confirms only after the user rechecks the draft', async () => {
    const fetchMock = useRoutes();
    testState.refresh.mockImplementation(async () => {
      testState.accessToken = 'rotated-token';
      return 'rotated-token';
    });
    const root = await renderScreen();
    await openDraft(root, fetchMock);
    await press(root, 'Confirmar importação');
    expect(getAllText(root)).toContain('Confirmar importação?');
    expect(getAllText(root)).toContain('1 para importar, 0 para ignorar.');
    expect(callsTo(fetchMock, (url, init) => url.includes('/confirm') && init?.method === 'POST')).toHaveLength(0);
    await acceptConfirmAlert(root);

    const confirms = () => callsTo(fetchMock, (url, init) => url.includes('/confirm') && init?.method === 'POST');
    const gets = () => callsTo(fetchMock, (url, init) => /\/imports\/draft-1$/.test(url) && (init?.method ?? 'GET') === 'GET');
    expect(confirms()).toHaveLength(1);
    expect(bearer(confirms()[0]![0], confirms()[0]![1])).toBe('Bearer expired-token');
    expect(testState.refresh).toHaveBeenCalledOnce();
    expect(getAllText(root)).toContain('Sessão renovada. Toque em Consultar importação e revise antes de continuar.');
    expect(getByRole(root, 'button', 'Consultar importação')).toBeTruthy();
    expect(getByRole(root, 'button', 'Confirmar importação').props.accessibilityState?.disabled).toBe(true);
    expect(getAllText(root)).not.toContain('Importação concluída');
    expect(testState.notifyRefresh).not.toHaveBeenCalled();

    await press(root, 'Consultar importação');
    expect(gets()).toHaveLength(1);
    expect(bearer(gets()[0]![0], gets()[0]![1])).toBe('Bearer rotated-token');
    expect(queryByRole(root, 'button', 'Consultar importação')).toBeUndefined();
    expect(getByRole(root, 'button', 'Confirmar importação').props.accessibilityState?.disabled).toBe(false);

    await press(root, 'Confirmar importação');
    await acceptConfirmAlert(root);
    expect(confirms()).toHaveLength(2);
    expect(bearer(confirms()[1]![0], confirms()[1]![1])).toBe('Bearer rotated-token');
    expect(testState.refresh).toHaveBeenCalledOnce();
    expect(getAllText(root)).toContain('Importação concluída');
    expect(getAllText(root)).toContain('Salvos: 1 · Ignorados: 0');
    expect(testState.notifyRefresh).toHaveBeenCalledOnce();
  });

  it('renews an expired session when recalculating an edit without replaying and asks to recheck the draft', async () => {
    const fetchMock = useRoutes();
    testState.refresh.mockImplementation(async () => {
      testState.accessToken = 'rotated-token';
      return 'rotated-token';
    });
    const root = await renderScreen();
    await openDraft(root, fetchMock);
    await press(root, 'Editar: Cafe Exemplo');
    const amount = root.container.queryAll(
      instance => instance.type === 'TextInput' && instance.props.accessibilityLabel === 'Valor em reais',
      { includeSelf: true },
    )[0]!;
    await act(async () => {
      amount.props.onChangeText?.('14,99');
      await flushMicrotasks();
    });
    await press(root, 'Recalcular conflitos');

    const edits = () => callsTo(fetchMock, (url, init) => url.includes('/items/item-1') && init?.method === 'PUT');
    expect(edits()).toHaveLength(1);
    expect(bearer(edits()[0]![0], edits()[0]![1])).toBe('Bearer expired-token');
    expect(testState.refresh).toHaveBeenCalledOnce();
    expect(getAllText(root)).toContain('Sessão renovada. Toque em Consultar importação e revise antes de continuar.');
    expect(getByRole(root, 'button', 'Consultar importação')).toBeTruthy();
    expect(getByRole(root, 'button', 'Recalcular conflitos').props.accessibilityState?.disabled).toBe(true);
    expect(edits()).toHaveLength(1);

    expect(getByRole(root, 'button', 'Recalcular conflitos').props.disabled).toBe(true);
    await press(root, 'Consultar importação');
    expect(getAllText(root)).toContain('Revisar lançamentos');
    expect(getAllText(root)).not.toContain('Editar lançamento');
    expect(edits()).toHaveLength(1);
    expect(testState.refresh).toHaveBeenCalledOnce();
  });

  it('keeps the expired-session message without asking to recheck when the renewal fails', async () => {
    const fetchMock = useRoutes();
    testState.refresh.mockResolvedValue(null);
    const root = await renderScreen();
    await openDraft(root, fetchMock);
    await press(root, 'Confirmar importação');
    await acceptConfirmAlert(root);

    const confirms = callsTo(fetchMock, (url, init) => url.includes('/confirm') && init?.method === 'POST');
    expect(confirms).toHaveLength(1);
    expect(getAllText(root)).toContain('Sua sessão expirou. Entre novamente.');
    expect(queryByRole(root, 'button', 'Consultar importação')).toBeUndefined();
  });

  it('shows dates as dd/mm/aaaa and sends the API shape when editing', async () => {
    const fetchMock = useRoutes();
    const root = await renderScreen();
    await openDraft(root, fetchMock);
    expect(getAllText(root)).toContain('08/12/2026');
    expect(getAllText(root)).not.toContain('2026-12-08');

    await press(root, 'Editar: Cafe Exemplo');
    const dateInput = () => root.container.queryAll(
      instance => instance.type === 'TextInput' && String(instance.props.accessibilityLabel).startsWith('Data'),
      { includeSelf: true },
    )[0]!;
    expect(dateInput().props.value).toBe('08/12/2026');
    expect(dateInput().props.placeholder).toBe('dd/mm/aaaa');

    await act(async () => {
      dateInput().props.onChangeText?.('09/12/2026');
      await flushMicrotasks();
    });
    expect(dateInput().props.value).toBe('09/12/2026');

    await press(root, 'Recalcular conflitos');
    const edits = callsTo(fetchMock, (url, init) => url.includes('/items/item-1') && init?.method === 'PUT');
    expect(edits).toHaveLength(1);
    expect(JSON.parse(String(edits[0]![1]?.body)).entry.transactionDate).toBe('2026-12-09');
  });

  it('refuses an impossible date typed in the mask and keeps the draft untouched', async () => {
    const fetchMock = useRoutes();
    const root = await renderScreen();
    await openDraft(root, fetchMock);
    await press(root, 'Editar: Cafe Exemplo');
    const dateInput = () => root.container.queryAll(
      instance => instance.type === 'TextInput' && String(instance.props.accessibilityLabel).startsWith('Data'),
      { includeSelf: true },
    )[0]!;
    await act(async () => {
      dateInput().props.onChangeText?.('31/02/2026');
      await flushMicrotasks();
    });
    await press(root, 'Recalcular conflitos');
    expect(callsTo(fetchMock, (url, init) => url.includes('/items/item-1') && init?.method === 'PUT')).toHaveLength(0);
    expect(getAllText(root)).toContain('Informe descrição, data válida (dd/mm/aaaa)');
  });

  it('explains a PDF that needs a password instead of a generic failure', async () => {
    const fetchMock = useRoutes();
    routes.upload = () => json({ detail: 'PDF relies on encryption.', code: 'PDF_PASSWORD_REQUIRED' }, 422);
    const root = await renderScreen();
    await press(root, 'Selecionar PDF');
    expect(callsTo(fetchMock, (url, init) => init?.method === 'POST')).toHaveLength(1);
    expect(getAllText(root)).toContain('Este PDF pede senha para abrir');
  });

  it('explains a PDF where no transaction row was recognised', async () => {
    useRoutes();
    routes.upload = () => json({ detail: 'No supported rows.', code: 'PDF_NO_SUPPORTED_ROWS' }, 422);
    const root = await renderScreen();
    await press(root, 'Selecionar PDF');
    expect(getAllText(root)).toContain('não encontramos lançamentos nele');
  });

  it('keeps a generic message when the service sends no code', async () => {
    useRoutes();
    routes.upload = () => json({ detail: 'Unprocessable.' }, 422);
    const root = await renderScreen();
    await press(root, 'Selecionar PDF');
    expect(getAllText(root)).toContain('Confira se ele tem texto selecionável');
  });

  it('asks for confirmation in the app dialog with the same text and lets the person go back without confirming', async () => {
    testState.accessToken = 'token';
    const fetchMock = useRoutes();
    const root = await renderScreen();
    await openDraft(root, fetchMock);
    await press(root, 'Confirmar importação');

    expect(testState.alert).not.toHaveBeenCalled();
    expect(getAllText(root)).toContain('Confirmar importação?');
    expect(getAllText(root)).toContain('1 para importar, 0 para ignorar.');
    expect(getByRole(root, 'button', 'Confirmar')).toBeTruthy();
    expect(getByRole(root, 'button', 'Voltar à revisão')).toBeTruthy();

    await press(root, 'Voltar à revisão');
    expect(getAllText(root)).not.toContain('Confirmar importação?');
    expect(callsTo(fetchMock, (url, init) => url.includes('/confirm') && init?.method === 'POST')).toHaveLength(0);
    expect(getAllText(root)).toContain('Revisar lançamentos');

    await press(root, 'Confirmar importação');
    await acceptConfirmAlert(root);
    expect(callsTo(fetchMock, (url, init) => url.includes('/confirm') && init?.method === 'POST')).toHaveLength(1);
    expect(getAllText(root)).toContain('Importação concluída');
  });

  it('turns the whole import off without connection, explains why and checks again from the notice', async () => {
    const fetchMock = useRoutes();
    testState.online = false;
    const root = await renderScreen();
    const text = getAllText(root);
    expect(text).toContain('Sem conexão com o servidor');
    expect(text).toContain('Importar PDF precisa de internet. Conecte-se e tente novamente.');
    expect(getByRole(root, 'button', 'Selecionar PDF').props.disabled).toBe(true);
    expect(getByRole(root, 'button', 'Selecionar PDF').props.accessibilityState?.disabled).toBe(true);
    // Toque forçado no botão desligado não abre o seletor nem chama a API.
    await act(async () => {
      getByRole(root, 'button', 'Selecionar PDF').props.onPress?.();
      await flushMicrotasks();
    });
    expect(testState.chooseDocument).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    // "Verificar conexão" reconsulta a rede; se o servidor voltou, a tela reabre o fluxo.
    testState.refreshOnline.mockImplementation(async () => { setOnline(true); return true; });
    await press(root, 'Verificar conexão');
    expect(testState.refreshOnline).toHaveBeenCalledOnce();
    expect(getAllText(root)).not.toContain('Importar PDF precisa de internet');
    expect(getByRole(root, 'button', 'Selecionar PDF').props.disabled).toBe(false);
  });

  it('keeps a loaded draft visible but turns off review actions while offline', async () => {
    testState.accessToken = 'token';
    const fetchMock = useRoutes();
    const root = await renderScreen();
    await openDraft(root, fetchMock);
    expect(getAllText(root)).toContain('Cafe Exemplo');

    await act(async () => { setOnline(false); await flushMicrotasks(); });
    expect(getAllText(root)).toContain('Revisar lançamentos');
    expect(getAllText(root)).toContain('Importar PDF precisa de internet');
    expect(getByRole(root, 'button', 'Confirmar importação').props.disabled).toBe(true);
    expect(getByRole(root, 'button', 'Editar: Cafe Exemplo').props.disabled).toBe(true);
    expect(getByRole(root, 'button', 'Importar: Cafe Exemplo').props.disabled).toBe(true);
    // Navegar continua permitido.
    expect(getByRole(root, 'button', '‹ Voltar').props.disabled).toBe(false);

    const before = fetchMock.mock.calls.length;
    await press(root, 'Confirmar importação');
    expect(getAllText(root)).not.toContain('Confirmar importação?');
    expect(fetchMock.mock.calls.length).toBe(before);
  });
});
