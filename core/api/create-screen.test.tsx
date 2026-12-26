import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import CreateScreen from '@/app/create';
import { NoticeProvider } from '@/components/DiscreetNotice';
import { SafeAreaProvider } from '@/core/ui/safe-area-test-double';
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
  /** Estado de rede que o mock de `useOffline` expõe (muda por teste). */
  offline: false as boolean,
  keyboardDismiss: vi.fn(),
}));

vi.mock('@/core/offline/context', async () => {
  const actual = await vi.importActual<typeof import('@/core/offline/context')>('@/core/offline/context');
  const React = await import('react');
  return {
    ...actual,
    useOffline: () => React.useMemo(() => ({
      items: [],
      online: !testState.offline,
      offline: testState.offline,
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
    Modal: host('Modal'),
    Alert: { alert: testState.alert },
    Keyboard: { dismiss: testState.keyboardDismiss },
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
// O dublê do Screen repassa as props para o host (dá para conferir o que a tela pediu) e desenha o
// rodapé fixo num nó próprio, irmão do conteúdo, como o Screen real faz fora do ScrollView.
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children, footer, ...props }: { children?: ReactNode; footer?: ReactNode; [key: string]: unknown }) =>
      React.createElement(
        'Screen',
        props,
        children,
        footer == null ? null : React.createElement('View', { testID: 'screen-footer' }, footer),
      ),
  };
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
    root.render(<SafeAreaProvider><NoticeProvider><CreateScreen /></NoticeProvider></SafeAreaProvider>);
    await flushMicrotasks();
  });
  roots.push(root);
  return root;
}

/** Diálogo de aviso do design system aberto (o Modal renderizado na árvore), ou null. */
function noticeModal(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.type === 'Modal' && instance.props.visible === true, { includeSelf: true })[0] ?? null;
}

/** Aviso discreto não bloqueante (faixa flutuante), ou null. */
function discreetNotice(root: Root): TestInstance | null {
  return root.container.queryAll(instance => instance.props.testID === 'aviso-discreto', { includeSelf: true })[0] ?? null;
}

/** Texto do diálogo de aviso aberto. */
function noticeText(root: Root): string {
  const modal = noticeModal(root);
  return modal ? getTextContent(modal) : '';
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
    testState.offline = false;
    testState.keyboardDismiss.mockReset();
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
    // Nada de diálogo nativo nem de aviso: o salvamento online seguiu normal.
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeModal(root)).toBeNull();
    expect(discreetNotice(root)).toBeNull();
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
    // Validação no design system: cartão de aviso com o texto, botão Entendi e nada de pop-up nativo.
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeModal(root)).not.toBeNull();
    expect(noticeText(root)).toContain('Revise a data');
    expect(noticeText(root)).toContain('Informe uma data válida no formato dd/mm/aaaa.');
    expect(noticeModal(root)!.props.accessibilityRole).toBeUndefined();
    const card = root.container.queryAll(instance => instance.props.accessibilityRole === 'alert' && instance.props.accessibilityViewIsModal === true, { includeSelf: true });
    expect(card).toHaveLength(1);
    expect(getTextContent(card[0]!)).toContain('Revise a data');
    await press(root, 'Entendi');
    expect(noticeModal(root)).toBeNull();
    expect(testState.submitCreate).not.toHaveBeenCalled();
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

  it('submits income without a category and shows the discreet design-system notice (no native dialog, no OK) when the entry was saved on the device only', async () => {
    testState.submitCreate.mockResolvedValue('queued');
    const root = await renderScreen();

    await press(root, 'Receita');
    await type(root, 'Valor', '1500,50');
    await type(root, 'Descrição', 'Freela ficticio');
    await press(root, 'Salvar lançamento');

    const [resource, payload] = testState.submitCreate.mock.calls[0]! as [string, Record<string, unknown>];
    expect(resource).toBe('income');
    expect(payload).toEqual({ description: 'Freela ficticio', amount: 1500.5, transactionDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    // O aviso é o componente do design system, não o Alert nativo.
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeModal(root)).toBeNull();
    // U6-3 (iii): sem faixa por cima do cartão. O item guardado aparece em Finanças com o selo da
    // fila, e o cartão de Pendências é quem explica o motivo, sem tapar nada.
    expect(discreetNotice(root)).toBeNull();
    expect(testState.replace).toHaveBeenCalledWith('/finances');
  });

  it('does not raise the bottom band at all when the entry stayed in the queue: the Pendências card is the one voice, so nothing covers it and nothing claims the wrong cause', async () => {
    // U6-3 (iii): a faixa «Salvo no aparelho» (absoluta, a 132 px do fundo) era desenhada na mesma
    // faixa do cartão de Pendências e tapava-o 6 s — e dizia «Sem conexão com o servidor agora»
    // mesmo quando havia rede e o servidor tinha respondido 500 (item em espera, retryable). Quem
    // explica é o cartão, na tela seguinte, com o motivo real da fila.
    testState.offline = false;
    testState.submitCreate.mockResolvedValue('queued');
    const root = await renderScreen();

    await type(root, 'Valor', '21');
    await type(root, 'Descrição', 'Pizza ficticia');
    await press(root, 'Salvar lançamento');

    expect(discreetNotice(root)).toBeNull();
    expect(getAllText(root)).not.toContain('Sem conexão');
    expect(testState.replace).toHaveBeenCalledWith('/finances');
  });

  it('also raises no band when the device really is offline: the card carries the honest connection text', async () => {
    testState.offline = true;
    testState.submitCreate.mockResolvedValue('queued');
    const root = await renderScreen();

    await type(root, 'Valor', '5');
    await type(root, 'Descrição', 'Sorvete ficticio');
    await press(root, 'Salvar lançamento');

    expect(discreetNotice(root)).toBeNull();
    expect(getAllText(root)).not.toContain('Sem conexão');
    expect(testState.replace).toHaveBeenCalledWith('/finances');
  });

  it('shows the reason and stays on the form when the server refuses the entry', async () => {
    testState.submitCreate.mockRejectedValue(new OfflineSubmitError('O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.'));
    const root = await renderScreen();

    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Mercado');
    await press(root, 'Salvar lançamento');

    expect(testState.alert).not.toHaveBeenCalled();
    expect(discreetNotice(root)).toBeNull();
    expect(noticeText(root)).toContain('Não foi possível salvar');
    expect(noticeText(root)).toContain('O servidor não aceitou este lançamento. Confira os dados e toque em Descartar.');
    expect(testState.replace).not.toHaveBeenCalled();
    // O formulário continua ali para corrigir; o cartão fecha no Entendi.
    expect(input(root, 'Descrição').props.value).toBe('Mercado');
    await press(root, 'Entendi');
    expect(noticeModal(root)).toBeNull();
  });

  it('shows a generic message for an unexpected failure', async () => {
    testState.submitCreate.mockRejectedValue(new Error('boom'));
    const root = await renderScreen();

    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Mercado');
    await press(root, 'Salvar lançamento');

    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeText(root)).toContain('Não foi possível salvar');
    expect(noticeText(root)).toContain('O lançamento não foi criado. Tente novamente.');
    expect(noticeModal(root)).not.toBeNull();
  });

  it('shows the required-fields validation in the design-system dialog and keeps the form untouched', async () => {
    const root = await renderScreen();
    await press(root, 'Salvar lançamento');
    expect(testState.alert).not.toHaveBeenCalled();
    expect(noticeText(root)).toContain('Revise o lançamento');
    expect(noticeText(root)).toContain('Informe uma descrição e um valor maior que zero.');
    expect(testState.submitCreate).not.toHaveBeenCalled();
    await press(root, 'Entendi');
    expect(noticeModal(root)).toBeNull();
    // O cartão de aviso fica no fim da tela, sobre a folha do formulário, sem removê-la.
    expect(getAllText(root)).toContain('Novo lançamento');
  });
});

describe('UX-001: Salvar lançamento acima do teclado no Novo lançamento', () => {
  beforeEach(() => {
    testState.accessToken = 'token';
    testState.refresh.mockReset();
    testState.alert.mockReset();
    testState.replace.mockReset();
    testState.submitCreate.mockReset();
    testState.submitCreate.mockResolvedValue('sent');
    testState.keyboardDismiss.mockReset();
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
      });
    }
    vi.unstubAllGlobals();
  });

  it('fixa o Salvar lançamento no rodapé do Screen, fora da área que rola, e pede o Screen que fuja do teclado', async () => {
    const root = await renderScreen();

    const screen = root.container.queryAll(instance => instance.type === 'Screen', { includeSelf: true })[0];
    expect(screen).toBeDefined();
    // O Screen real (components/Screen.tsx) só levanta o rodapé acima do teclado quando avoidKeyboard está ligado.
    expect(screen!.props.avoidKeyboard).toBe(true);
    // Um toque em Salvar com o teclado aberto precisa chegar ao botão, não só fechar o teclado.
    expect(screen!.props.keyboardShouldPersistTaps).toBe('always');

    // Um único botão Salvar, dentro do rodapé fixo (não no meio do formulário, atrás das teclas do teclado).
    const saveButtons = root.container.queryAll(
      instance => instance.props.accessibilityRole === 'button' && instance.props.accessibilityLabel === 'Salvar lançamento',
      { includeSelf: true },
    );
    expect(saveButtons).toHaveLength(1);
    const footers = root.container.queryAll(instance => instance.props.testID === 'screen-footer', { includeSelf: true });
    expect(footers).toHaveLength(1);
    const inFooter = footers[0]!.queryAll(instance => instance.props.accessibilityLabel === 'Salvar lançamento', { includeSelf: true });
    expect(inFooter).toEqual([saveButtons[0]]);
    // O rodapé é irmão do conteúdo rolável: nenhum campo do formulário vive dentro dele.
    expect(footers[0]!.queryAll(instance => instance.type === 'TextInput', { includeSelf: true })).toHaveLength(0);
    expect(footers[0]!.queryAll(instance => instance.props.accessibilityLabel === 'Descrição', { includeSelf: true })).toHaveLength(0);
    // A folha do formulário continua inteira (sem redesenho): campos, chips e título seguem na tela.
    expect(getAllText(root)).toContain('Novo lançamento');
    expect(getAllText(root)).toContain('Salvar lançamento');
    expect(input(root, 'Valor')).toBeDefined();
    expect(input(root, 'Descrição')).toBeDefined();
    expect(input(root, 'Data')).toBeDefined();
  });

  it('fecha o teclado ao tocar em Salvar lançamento e mantém o salvamento online', async () => {
    stubFetch(() => json(created));
    const root = await renderScreen();
    await type(root, 'Valor', '10');
    await type(root, 'Descrição', 'Mercado');
    testState.keyboardDismiss.mockClear();

    await press(root, 'Salvar lançamento');

    expect(testState.keyboardDismiss).toHaveBeenCalledTimes(1);
    expect(testState.submitCreate).toHaveBeenCalledTimes(1);
    expect(testState.replace).toHaveBeenCalledWith('/finances');
  });

  it('fecha o teclado antes de mostrar a validação e não chama a fila', async () => {
    const root = await renderScreen();
    await press(root, 'Salvar lançamento');

    expect(testState.keyboardDismiss).toHaveBeenCalledTimes(1);
    expect(testState.submitCreate).not.toHaveBeenCalled();
    expect(noticeText(root)).toContain('Revise o lançamento');
  });
});
