import { act, useContext, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import {
  addSource, APP_CACHE, expireSource, fakeFs, pdfBytes, resetFakeFileSystem, sharedPdfCacheBytes, sharedPdfCacheFiles,
} from './expo-file-system-double';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SOURCE = 'content://com.android.providers.downloads.documents/document/42';

const testState = vi.hoisted(() => ({
  accessToken: 'token-1' as string | null,
  refresh: vi.fn(),
  back: vi.fn(),
  canGoBack: true,
  replace: vi.fn(),
  chooseDocument: vi.fn(),
  notifyRefresh: vi.fn(),
  online: true,
  offlineListeners: new Set<() => void>(),
  refreshOnline: vi.fn(async () => true),
  payloads: [] as Array<{ value: string; mimeType?: string; shareType?: string }>,
  clearCalls: 0,
  urlListeners: new Set<() => void>(),
  appStateListeners: new Set<(state: string) => void>(),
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
    AppState: {
      addEventListener: (event: string, listener: (state: string) => void) => {
        if (event === 'change') testState.appStateListeners.add(listener);
        return { remove: () => testState.appStateListeners.delete(listener) };
      },
    },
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
  router: {
    back: (...args: unknown[]) => testState.back(...args),
    canGoBack: () => testState.canGoBack,
    replace: (...args: unknown[]) => testState.replace(...args),
  },
}));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: testState.chooseDocument }));
vi.mock('expo-file-system', async () => (await import('./expo-file-system-double')).expoFileSystemDouble());
vi.mock('expo-sharing', () => ({
  getSharedPayloads: () => testState.payloads,
  clearSharedPayloads: () => {
    testState.clearCalls += 1;
    testState.payloads = [];
  },
}));
vi.mock('expo-linking', () => ({
  addEventListener: (event: string, listener: () => void) => {
    if (event === 'url') testState.urlListeners.add(listener);
    return { remove: () => testState.urlListeners.delete(listener) };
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

import { withAuthorizedAccessToken } from '@/core/auth/authorized-request';
import { LocalDataContext } from '@/core/offline/local-data-context';
import {
  PDF_IMPORT_GENERIC_MESSAGE, PDF_UNREADABLE_MESSAGE, SHARED_PDF_SAVE_FAILED_MESSAGE, SHARED_PDF_TOO_LARGE_MESSAGE,
  SHARED_PDF_UNAVAILABLE_MESSAGE,
} from '@/core/api/pdf-import-messages';
import { PendingSharedPdfContext, usePendingSharedPdf, type PendingSharedPdfContextValue } from './pending-pdf-context';
import { SharedPdfProvider } from './shared-pdf-provider';
import ImportPdfScreen, { READ_ONLY_IMPORT_PDF_TEXT } from '@/app/import-pdf';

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

const routes = {
  upload: (): Response => Response.json(draft),
  confirm: (): Response => Response.json(receipt),
};
let fetchMock: ReturnType<typeof vi.fn>;
let sharedProbe: PendingSharedPdfContextValue | null = null;

function SharedProbe() {
  sharedProbe = usePendingSharedPdf();
  return null;
}

const roots: Root[] = [];

async function flush(ticks = 24) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

function getTextContent(instance: TestInstance): string {
  return instance.children.map(child => (typeof child === 'string' ? child : getTextContent(child))).join('');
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
    await flush();
  });
}

async function renderApp(options: { localOnly?: boolean } = {}) {
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  const localState = {
    stale: options.localOnly ?? false,
    lastSyncedAt: options.localOnly ? '2026-12-27T09:12:00.000Z' : null,
    retry: async () => false,
  };
  await act(async () => {
    root.render(
      <LocalDataContext.Provider value={localState}>
        <SharedPdfProvider>
          <SharedProbe />
          <ImportPdfScreen />
        </SharedPdfProvider>
      </LocalDataContext.Provider>,
    );
    await flush();
  });
  roots.push(root);
  return root;
}

function uploads() {
  return fetchMock.mock.calls.filter(([url, init]) => init?.method === 'POST' && String(url).includes('/imports') && !String(url).includes('/confirm'));
}

function uploadBody(call: unknown[]): Uint8Array {
  const init = call[1] as RequestInit;
  const body = init.body as ArrayBuffer;
  expect(body).toBeInstanceOf(ArrayBuffer);
  return new Uint8Array(body);
}

function bearerOf(call: unknown[]) {
  return new Headers((call[1] as RequestInit).headers).get('Authorization');
}

describe('Importar PDF recebido pelo compartilhamento do Android', () => {
  beforeEach(() => {
    resetFakeFileSystem();
    testState.accessToken = 'token-1';
    testState.refresh.mockReset();
    testState.back.mockReset();
    testState.canGoBack = true;
    testState.replace.mockReset();
    testState.chooseDocument.mockReset();
    testState.notifyRefresh.mockReset();
    testState.online = true;
    testState.offlineListeners.clear();
    testState.payloads = [];
    testState.clearCalls = 0;
    testState.urlListeners.clear();
    testState.appStateListeners.clear();
    routes.upload = () => Response.json(draft);
    routes.confirm = () => Response.json(receipt);
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (String(url).includes('/confirm') && method === 'POST') return routes.confirm();
      if (method === 'POST') return routes.upload();
      return Response.json(draft);
    });
    vi.stubGlobal('fetch', fetchMock);
    sharedProbe = null;
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
    vi.unstubAllGlobals();
  });

  it('P3: o PDF recebido chega à tela como "PDF recebido" e NADA é enviado sozinho, nem depois de esperar', async () => {
    addSource(SOURCE, pdfBytes(180));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf', shareType: 'file' }];
    const root = await renderApp();
    await act(async () => { await flush(100); });
    const text = getAllText(root);
    expect(text).toContain('PDF recebido');
    expect(text).toContain('Importar PDF recebido');
    // O alternador continua lá, com Extrato marcado por omissão, sem decidir pelo utilizador.
    expect(getByRole(root, 'button', 'Extrato').props.accessibilityState).toMatchObject({ selected: true });
    expect(getByRole(root, 'button', 'Fatura').props.accessibilityState).toMatchObject({ selected: false });
    // Nenhuma chamada de rede até o toque em importar.
    expect(fetchMock).not.toHaveBeenCalled();
    // O arquivo já está na cache do app (não depende mais do URI do outro app).
    expect(sharedPdfCacheFiles()).toHaveLength(2);
    expireSource(SOURCE);
    expect((await sharedProbe!.readBytes()).byteLength).toBe(180);
    // Não mostra o seletor vazio ("Selecionar PDF") nem pede para escolher arquivo de novo.
    expect(queryByRole(root, 'button', 'Selecionar PDF')).toBeUndefined();
    expect(testState.chooseDocument).not.toHaveBeenCalled();
  });

  it('P3: escolher Fatura e tocar em importar envia o PDF copiado com kind=CARD_BILL; depois vai para revisão e confirmação', async () => {
    const bytes = pdfBytes(210);
    addSource(SOURCE, bytes);
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf', shareType: 'file' }];
    const root = await renderApp();
    await press(root, 'Fatura');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getByRole(root, 'button', 'Fatura').props.accessibilityState).toMatchObject({ selected: true });
    expect(getByRole(root, 'button', 'Extrato').props.accessibilityState).toMatchObject({ selected: false });
    await press(root, 'Importar PDF recebido');
    const calls = uploads();
    expect(calls).toHaveLength(1);
    const url = new URL(String(calls[0]![0]));
    expect(url.pathname).toMatch(/\/imports$/);
    expect(url.searchParams.get('kind')).toBe('CARD_BILL');
    expect(bearerOf(calls[0]!)).toBe('Bearer token-1');
    expect(new Headers((calls[0]![1] as RequestInit).headers).get('Content-Type')).toBe('application/pdf');
    expect([...uploadBody(calls[0]!)]).toEqual([...bytes]);
    // Mesmo caminho de revisão/conflitos/confirmação de sempre.
    expect(getAllText(root)).toContain('Revisar lançamentos');
    expect(getAllText(root)).toContain('Cafe Exemplo');
    expect(getAllText(root)).toContain('Possíveis duplicatas: 1');
    await press(root, 'Importar: Cafe Exemplo');
    await press(root, 'Confirmar importação');
    expect(getAllText(root)).toContain('Confirmar importação?');
    expect(getAllText(root)).toContain('1 para importar, 0 para ignorar.');
    // Nada confirmado antes do toque em Confirmar.
    expect(fetchMock.mock.calls.some(([u, init]) => String(u).includes('/confirm') && init?.method === 'POST')).toBe(false);
    await act(async () => {
      getByRole(root, 'button', 'Confirmar').props.onPress?.();
      await flush();
    });
    const confirms = fetchMock.mock.calls.filter(([u, init]) => String(u).includes('/confirm') && init?.method === 'POST');
    expect(confirms).toHaveLength(1);
    expect(getAllText(root)).toContain('Importação concluída');
    expect(getAllText(root)).toContain('Salvos: 1 · Ignorados: 0');
    expect(testState.notifyRefresh).toHaveBeenCalledOnce();
    // P6: no fim do fluxo a cache não guarda o extrato.
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(sharedProbe?.pending).toBeNull();
  });

  it('sem trocar o tipo, o envio usa o valor por omissão Extrato (kind=STATEMENT) só depois do toque', async () => {
    const bytes = pdfBytes(150);
    addSource(SOURCE, bytes);
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    await press(root, 'Importar PDF recebido');
    const calls = uploads();
    expect(calls).toHaveLength(1);
    expect(new URL(String(calls[0]![0])).searchParams.get('kind')).toBe('STATEMENT');
    expect([...uploadBody(calls[0]!)]).toEqual([...bytes]);
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('P7: PDF que o servidor recusa (com senha) mantém o arquivo à espera e mostra a mensagem específica, sem rascunho pela metade', async () => {
    addSource(SOURCE, pdfBytes(150));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    routes.upload = () => Response.json({ detail: 'PDF relies on encryption.', code: 'PDF_PASSWORD_REQUIRED' }, { status: 422 });
    const root = await renderApp();
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain('Este PDF pede senha para abrir.');
    expect(getAllText(root)).not.toContain('Revisar lançamentos');
    // O PDF recebido continua à espera para tentar de novo ou descartar; a cópia não foi apagada.
    expect(getByRole(root, 'button', 'Importar PDF recebido')).toBeTruthy();
    expect(sharedPdfCacheFiles()).toHaveLength(2);

    // Segundo toque: tenta de novo o mesmo arquivo copiado.
    routes.upload = () => Response.json(draft);
    await press(root, 'Importar PDF recebido');
    expect(uploads()).toHaveLength(2);
    expect(getAllText(root)).toContain('Revisar lançamentos');
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('P7: extrato sem lançamentos e PDF genérico recebem as mensagens específicas já existentes', async () => {
    addSource(SOURCE, pdfBytes(150));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    routes.upload = () => Response.json({ detail: 'No supported rows.', code: 'PDF_NO_SUPPORTED_ROWS' }, { status: 422 });
    const root = await renderApp();
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain('O PDF abriu, mas não encontramos lançamentos nele.');

    routes.upload = () => Response.json({ detail: 'PDF ilegível.', code: 'PDF_UNREADABLE' }, { status: 422 });
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain(PDF_UNREADABLE_MESSAGE);

    routes.upload = () => Response.json({ detail: 'Unprocessable.' }, { status: 422 });
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain(PDF_IMPORT_GENERIC_MESSAGE);
  });

  it('P7: PDF acima do limite é barrado NA CHEGADA com mensagem de tamanho e nada é copiado', async () => {
    const big = 'content://outro/app/grande';
    addSource(big, pdfBytes(64), { declaredSize: 5 * 1024 * 1024 + 1 });
    testState.payloads = [{ value: big, mimeType: 'application/pdf' }];
    const root = await renderApp();
    expect(getAllText(root)).toContain(SHARED_PDF_TOO_LARGE_MESSAGE);
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(sharedProbe?.pending).toBeNull();
    // A tela não trava: o seletor de arquivo continua disponível.
    expect(getByRole(root, 'button', 'Selecionar PDF')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falha ao guardar na cache mostra aviso honesto e a tela segue utilizável', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    fakeFs.failWrite = () => true;
    const root = await renderApp();
    fakeFs.failWrite = null;
    expect(getAllText(root)).toContain(SHARED_PDF_SAVE_FAILED_MESSAGE);
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(getByRole(root, 'button', 'Selecionar PDF')).toBeTruthy();
  });

  it('cópia que sumiu da cache antes do envio: mensagem própria, sem envio e sem travar', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    fakeFs.files.delete(`${APP_CACHE}/shared-pdf/${sharedProbe!.pending!.id}.pdf`);
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain(SHARED_PDF_UNAVAILABLE_MESSAGE);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getByRole(root, 'button', 'Descartar PDF recebido')).toBeTruthy();
  });

  it('descartar tira o PDF da cache e volta ao seletor de arquivo comum', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    expect(getAllText(root)).toContain('PDF recebido');
    await press(root, 'Descartar PDF recebido');
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(sharedProbe?.pending).toBeNull();
    expect(getAllText(root)).not.toContain('Importar PDF recebido');
    expect(getByRole(root, 'button', 'Selecionar PDF')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('‹ Voltar com PDF recebido e nada importado descarta o arquivo da cache', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    await press(root, '‹ Voltar');
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(sharedProbe?.pending).toBeNull();
    expect(testState.back).toHaveBeenCalledOnce();
  });

  it('‹ Voltar sem histórico (abertura fria pelo compartilhamento) descarta e vai para a home em vez de sair do app', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    testState.canGoBack = false;
    const root = await renderApp();
    await press(root, '‹ Voltar');
    expect(sharedPdfCacheFiles()).toEqual([]);
    expect(testState.replace).toHaveBeenCalledWith('/');
    expect(testState.back).not.toHaveBeenCalled();
  });

  it('data de fim de período inválida no PDF recebido é recusada antes de qualquer envio', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    const field = root.container.queryAll(
      instance => instance.type === 'TextInput' && String(instance.props.accessibilityLabel).startsWith('Fim do período'),
      { includeSelf: true },
    )[0]!;
    await act(async () => { field.props.onChangeText?.('31/02/2026'); await flush(); });
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain('Informe uma data válida no formato dd/mm/aaaa.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sharedPdfCacheFiles()).toHaveLength(2);
  });

  it('data de fim de período válida vai junto do envio como periodEnd', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    const field = root.container.queryAll(
      instance => instance.type === 'TextInput' && String(instance.props.accessibilityLabel).startsWith('Fim do período'),
      { includeSelf: true },
    )[0]!;
    await act(async () => { field.props.onChangeText?.('31/01/2026'); await flush(); });
    await press(root, 'Importar PDF recebido');
    const calls = uploads();
    expect(calls).toHaveLength(1);
    const url = new URL(String(calls[0]![0]));
    expect(url.searchParams.get('periodEnd')).toBe('2026-01-31');
    expect(url.searchParams.get('kind')).toBe('STATEMENT');
  });

  it('sem rede: o toque em Importar PDF recebido não envia e avisa; o arquivo continua guardado', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    await act(async () => { setOnline(false); await flush(); });
    expect(getByRole(root, 'button', 'Importar PDF recebido').props.accessibilityState?.disabled).toBe(true);
    await press(root, 'Importar PDF recebido');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sharedPdfCacheFiles()).toHaveLength(2);
    // Descartar continua possível sem rede.
    expect(getByRole(root, 'button', 'Descartar PDF recebido').props.accessibilityState?.disabled).toBe(false);
  });

  it('P7: sessão local (aberta sem internet) não é contornada pelo compartilhamento: aviso existente e nada enviado', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp({ localOnly: true });
    expect(getAllText(root)).toContain(READ_ONLY_IMPORT_PDF_TEXT);
    expect(getAllText(root)).toContain('PDF recebido');
    expect(getByRole(root, 'button', 'Importar PDF recebido').props.accessibilityState?.disabled).toBe(true);
    await press(root, 'Importar PDF recebido');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sharedPdfCacheFiles()).toHaveLength(2);
  });

  it('erro de rede no envio mantém o PDF recebido para tentar de novo', async () => {
    addSource(SOURCE, pdfBytes(80));
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    const root = await renderApp();
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain('Não foi possível importar. Confira a conexão e toque em Importar PDF recebido para tentar novamente.');
    expect(getByRole(root, 'button', 'Importar PDF recebido')).toBeTruthy();
    expect(sharedPdfCacheFiles()).toHaveLength(2);
    await press(root, 'Importar PDF recebido');
    expect(getAllText(root)).toContain('Revisar lançamentos');
    expect(sharedPdfCacheFiles()).toEqual([]);
  });

  it('recebendo: enquanto o app lê/guarda o PDF recém-chegado a tela mostra "Lendo o PDF recebido…"', async () => {
    const value: PendingSharedPdfContextValue = {
      pending: null, notice: null, receiving: true, readBytes: async () => new Uint8Array(), discard: async () => {}, complete: async () => {}, clearNotice: () => {},
    };
    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    await act(async () => {
      root.render(<PendingSharedPdfContext.Provider value={value}><ImportPdfScreen /></PendingSharedPdfContext.Provider>);
      await flush();
    });
    roots.push(root);
    expect(getAllText(root)).toContain('Lendo o PDF recebido…');
    expect(queryByRole(root, 'button', 'Selecionar PDF')).toBeUndefined();
  });

  it('aviso de recusa some ao escolher manualmente um PDF (Selecionar PDF) e o seletor segue funcionando', async () => {
    const notPdf = 'content://outro/app/texto';
    addSource(notPdf, new TextEncoder().encode('não é pdf'));
    testState.payloads = [{ value: notPdf, mimeType: 'application/pdf' }];
    const root = await renderApp();
    const alertText = getAllText(root);
    expect(alertText).toContain('Não conseguimos ler este PDF');
    // O papel de alerta é do aviso.
    expect(root.container.queryAll(instance => instance.props.accessibilityRole === 'alert', { includeSelf: true }).length).toBe(1);
    expect(sharedProbe?.notice?.code).toBe('UNREADABLE');
    // Sem arquivo à espera, o cartão normal aparece com Selecionar PDF.
    expect(getByRole(root, 'button', 'Selecionar PDF')).toBeTruthy();
    const picked = pdfBytes(90);
    fakeFs.files.set(`${APP_CACHE}/pick-1.pdf`, picked);
    testState.chooseDocument.mockResolvedValue({ canceled: false, assets: [{ uri: `${APP_CACHE}/pick-1.pdf`, name: 'ficticio.pdf' }] });
    await press(root, 'Selecionar PDF');
    expect(testState.chooseDocument).toHaveBeenCalledOnce();
    expect(fakeFs.files.has(`${APP_CACHE}/pick-1.pdf`)).toBe(false);
    expect(getAllText(root)).toContain('Revisar lançamentos');
    expect(getAllText(root)).not.toContain('Não conseguimos ler este PDF');
  });

  it('app aberto: um novo compartilhamento com a tela na revisão carrega o arquivo recebido para a importação', async () => {
    addSource(SOURCE, pdfBytes(120));
    const root = await renderApp();
    // Tela comum, sem PDF recebido.
    expect(getByRole(root, 'button', 'Selecionar PDF')).toBeTruthy();
    // Chega um compartilhamento com o app já aberto: o listener nativo emite 'url'.
    testState.payloads = [{ value: SOURCE, mimeType: 'application/pdf' }];
    await act(async () => {
      for (const listener of [...testState.urlListeners]) listener();
      await flush();
    });
    expect(getAllText(root)).toContain('PDF recebido');
    expect(fetchMock).not.toHaveBeenCalled();
    await press(root, 'Importar PDF recebido');
    expect(uploads()).toHaveLength(1);
    expect(getAllText(root)).toContain('Revisar lançamentos');
  });
});
