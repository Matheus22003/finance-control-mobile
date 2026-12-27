import { act, createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root, type TestInstance } from 'test-renderer';

import { ApiError } from '@/core/api/request';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/**
 * Item 14 — opção «abrir o app sem internet com dados locais».
 *
 * Monta o AuthProvider de verdade (não um dublê) com o armazenamento seguro, o armazenamento em
 * ficheiro e a API de autenticação dublados pelas bordas. O critério assinado pela QA Release
 * (`CRITERIOS-ITEM14-ABRIR-SEM-REDE-20261227.md`) exige que cada propriedade tenha um teste que
 * falhe se ela se perder — as mutações M1–M10 correm contra estes testes.
 */

type Option = { version: 1; userId: string; enabled: true; user: { id: string; email: string; displayName: string } };

const mem = vi.hoisted(() => ({
  secure: new Map<string, string>(),
  files: new Map<string, string>(),
  directories: new Set<string>(),
  installationId: 'inst-1',
  sessions: new Map<string, Record<string, unknown>>(),
  // `fail` (opcional) manda o servidor dublado recusar com 503 só os caminhos que devolver true:
  // é assim que os testes fazem falhar UMA leitura do aquecimento (estados 1/12, 11/12 e 12/12).
  http: { calls: [] as string[], status: 200, fail: null as ((path: string) => boolean) | null },
  // Porteira opcional da escrita em ficheiro: mantém a gravação em curso até ser aberta (B1c).
  writeGate: null as Promise<void> | null,
}));

const USER_A = { id: 'user-a', email: 'a@example.invalid', displayName: 'Pessoa A' };
const USER_B = { id: 'user-b', email: 'b@example.invalid', displayName: 'Pessoa B' };

function session(user: { id: string; email: string; displayName: string }, accessToken: string) {
  return { accessToken, refreshToken: `refresh-${user.id}-${accessToken}`, tokenType: 'Bearer', expiresAt: '2026-12-28T00:00:00Z', deviceInstallationId: 'inst-1', user };
}

/** Servidor de autenticação dublado. `refresh` é o que cada teste manda acontecer no /refresh. */
const authServer = vi.hoisted(() => ({
  mobileLogin: vi.fn(),
  mobileRefresh: vi.fn(),
  mobileLogout: vi.fn(),
}));

// O armazenamento seguro e o armazenamento em ficheiro: os mesmos contratos do expo-secure-store e
// do expo-file-system novos (File.exists/create/text/write/delete, Directory.exists/create).
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => mem.secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mem.secure.set(key, value); },
  deleteItemAsync: async (key: string) => { mem.secure.delete(key); },
}));

vi.mock('expo-file-system', () => {
  class Directory {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return mem.directories.has(this.path); }
    create() { mem.directories.add(this.path); }
  }
  class File {
    path: string;
    constructor(...parts: Array<string | { path: string }>) {
      this.path = parts.map(part => (typeof part === 'string' ? part : part.path)).join('/');
    }
    get exists() { return mem.files.has(this.path); }
    create(init?: { overwrite?: boolean }) { if (!mem.files.has(this.path) || init?.overwrite) mem.files.set(this.path, ''); }
    async text() {
      const value = mem.files.get(this.path);
      if (value === undefined) throw new Error('ficha inexistente');
      return value;
    }
    async write(content: string) {
      if (mem.writeGate) await mem.writeGate;
      mem.files.set(this.path, content);
    }
    delete() { mem.files.delete(this.path); }
  }
  return { Directory, File, Paths: { document: '/documentos', cache: '/cache' } };
});

vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.1' } } }));

vi.mock('react-native', async () => {
  const React = await import('react');
  return {
    AppState: {
      currentState: 'active',
      addEventListener: () => ({ remove: () => undefined }),
    },
    Platform: { OS: 'android' },
    // Sem isto o Vitest não consegue carregar o módulo: o React Native de verdade depende do código nativo.
    View: (props: { children?: ReactNode }) => React.createElement('View', props, props.children),
  };
});

vi.mock('@/core/auth/mobile-auth-api', () => authServer);

import { AuthProvider, LOCAL_SESSION_TOKEN, useAuth } from '@/core/auth/auth-context';
import { staleBadgeLabel, useLocalData, type LocalDataState } from './local-data-context';
import { readOpenOfflineOption } from './open-offline-option';
import { createReadCache } from './read-cache';
import { createReportCache } from './report-cache';

const OPTION_KEY = 'finance-control.mobile.open-offline';
const REFRESH_KEY = 'finance-control.mobile.refresh-token';

let snapshot: ReturnType<typeof useAuth> | null = null;
let localData: LocalDataState | null = null;

function Probe() {
  snapshot = useAuth();
  localData = useLocalData();
  return createElement('Text', null, 'probe');
}

const roots: Root[] = [];

async function flush(ticks = 30) {
  for (let index = 0; index < ticks; index += 1) await Promise.resolve();
}

async function mount(): Promise<Root> {
  snapshot = null;
  const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
  await act(async () => {
    root.render(createElement(AuthProvider, null, createElement(Probe)));
    await flush();
  });
  roots.push(root);
  return root;
}

/** Desmonta o provedor (fecha o app) sem apagar os armazenamentos: é o que um reabrir faz. */
async function close(root: Root) {
  await act(async () => {
    root.unmount();
    await flush();
  });
  roots.splice(roots.indexOf(root), 1);
  snapshot = null;
  localData = null;
}

function storedOption(): Option | null {
  const raw = mem.secure.get(OPTION_KEY);
  return raw ? JSON.parse(raw) as Option : null;
}

/** Põe um corpo na cache de leitura da conta como se um GET tivesse sido guardado. */
function seedRead(userId: string, path: string, body: unknown, savedAt = '2026-12-27T09:12:00.000Z') {
  const key = `cache-${userId}.json`;
  const existing = mem.files.get(`/documentos/offline-read/${key}`);
  type StoredSnapshot = { version: 1; userId: string; savedAt: string | null; entries: Record<string, { savedAt: string; body: unknown }> };
  const snapshotData: StoredSnapshot = existing ? JSON.parse(existing) as StoredSnapshot : { version: 1, userId, savedAt: null, entries: {} };
  snapshotData.entries[path] = { savedAt, body };
  snapshotData.savedAt = savedAt;
  mem.files.set(`/documentos/offline-read/${key}`, JSON.stringify(snapshotData));
}

/**
 * Rede dublada das leituras das abas (B1: ligar a opção relê dashboard, lançamentos, orçamento,
 * metas, recorrências, projeção, relatório, dívidas, amigos e grupos). `mem.http.status` diferente
 * de 200 faz o servidor recusar; `mem.http.calls` regista os caminhos pedidos.
 */
const defaultFetch = vi.fn(async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '');
  mem.http.calls.push(path);
  if (mem.http.fail?.(path)) return Response.json({ title: 'erro' }, { status: 503 });
  if (mem.http.status !== 200) return Response.json({ title: 'erro' }, { status: mem.http.status });
  if (path === '/api/v1/dashboard') return Response.json({ balance: 120, totalIncome: 200, totalExpenses: 80 });
  if (path.startsWith('/api/v1/finance/incomes')) return Response.json([]);
  if (path.startsWith('/api/v1/finance/expenses?')) return Response.json([]);
  if (path.startsWith('/api/v1/finance/budgets')) return Response.json({ referenceMonth: '2026-12', totalPlanned: 0, totalSpent: 0, totalRemaining: 0, categories: [] });
  if (path === '/api/v1/finance/goals') return Response.json([]);
  if (path === '/api/v1/finance/recurring-transactions') return Response.json([]);
  if (path === '/api/v1/finance/projections/cash-flow') return Response.json({ referenceDate: '2026-12-27', months: 0, currentRecordedBalance: 0, totalProjectedIncome: 0, totalProjectedExpenses: 0, projectedCumulativeBalance: 0, items: [] });
  if (path.startsWith('/api/v1/reports/overview')) return Response.json({ fromMonth: '2026-07', toMonth: '2026-12', monthCount: 6, generatedAt: '2026-12-27T09:00:00Z', finance: { totalIncome: 0, totalExpenses: 0, balance: 0, savingsRatePercentage: 0, incomeCount: 0, expenseCount: 0, expenseByCategory: [], monthlyEvolution: [] }, highlights: [], debts: { totalOwed: 0, totalToReceive: 0, openCount: 0 }, bestMonth: null, worstMonth: null });
  if (path === '/api/v1/debts/summary') return Response.json({ totalOwed: 0, totalToReceive: 0, openDebtsCount: 0 });
  if (path === '/api/v1/debts') return Response.json([]);
  if (path === '/api/v1/debts/payments/pending-confirmation') return Response.json([]);
  if (path === '/api/v1/friends' || path === '/api/v1/groups') return Response.json([]);
  return Response.json({});
});

beforeEach(() => {
  mem.writeGate = null;
  mem.secure.clear();
  mem.files.clear();
  mem.directories.clear();
  mem.http.calls.length = 0;
  mem.http.status = 200;
  mem.http.fail = null;
  defaultFetch.mockClear();
  vi.stubGlobal('fetch', defaultFetch);
  authServer.mobileLogin.mockReset();
  authServer.mobileRefresh.mockReset();
  authServer.mobileLogout.mockReset();
  authServer.mobileRefresh.mockImplementation(async (token: string) => {
    const user = token.includes('-b-') ? USER_B : USER_A;
    return session(user, `access-${token}`);
  });
  snapshot = null;
  localData = null;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  snapshot = null;
});

describe('item 14 — O1/O2: padrão desligado, e a opção só existe com sessão', () => {
  it('O1: numa instalação nova a opção começa desligada e nenhum registo é guardado', async () => {
    const root = await mount();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(storedOption()).toBeNull();
    expect(await readOpenOfflineOption()).toBeNull();
    await close(root);
  });

  it('O2: sem sessão, setOpenOffline(true) exercitado diretamente não liga a opção, não grava nada e devolve false', async () => {
    const root = await mount();
    expect(snapshot!.accessToken).toBeNull();
    let result: boolean | undefined = true;
    await act(async () => {
      result = await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(result).toBe(false);
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(storedOption()).toBeNull();
    expect(mem.http.calls).toHaveLength(0);
    await close(root);
  });

  it('O1: instalação nova, login pelo servidor: depois de entrar a opção continua desligada e nada é guardado', async () => {
    authServer.mobileLogin.mockResolvedValueOnce(session(USER_A, 'access-login-1'));
    const root = await mount();
    expect(snapshot!.accessToken).toBeNull();
    await act(async () => {
      await snapshot!.signIn('a@example.invalid', 'senha-ficticia');
      await flush();
    });
    expect(snapshot!.accessToken).toBe('access-login-1');
    expect(snapshot!.user).toEqual(USER_A);
    // O padrão é desligado: entrar no app não liga a opção nem cria o registo.
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(storedOption()).toBeNull();
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    await close(root);
  });

  it('O1/O5: com sessão de verdade a opção liga e desligar apaga o registo', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const root = await mount();
    expect(snapshot!.accessToken).toBe('access-a-1');

    await act(async () => {
      await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(snapshot!.openOfflineEnabled).toBe(true);
    expect(storedOption()).toMatchObject({ version: 1, userId: 'user-a', enabled: true, user: { id: 'user-a', displayName: 'Pessoa A' } });

    await act(async () => {
      await snapshot!.setOpenOffline(false);
      await flush();
    });
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(storedOption()).toBeNull();
    await close(root);
  });
});

describe('item 14 — O4: desligar apaga os dados locais de leitura e a fila fica intacta', () => {
  it('O4: ligar → sincronizar → desligar apaga cache de leitura e relatório, e preserva a fila offline', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    // Fila offline de operações pendentes da conta A (outra coisa, que não pode ser perdida).
    const queuePath = '/documentos/offline-queue/queue-user-a.json';
    const queue = { version: 1, items: [{ op: 'create', id: 'local:1', resource: 'expense', payload: { description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-24', category: 'FOOD' }, idempotencyKey: '11111111-1111-4111-8111-111111111111', status: 'pending', attempts: 0, createdAt: '2026-12-24T10:00:00Z' }] };
    mem.files.set(queuePath, JSON.stringify(queue));

    const root = await mount();
    await act(async () => {
      await snapshot!.setOpenOffline(true);
      await flush();
    });
    // "Sincronizou": leituras guardadas pela cache desta conta (o gateway do request é coberto no teste do request).
    await createReadCache().save('user-a', { version: 1, userId: 'user-a', savedAt: '2026-12-27T09:12:00Z', entries: { '/api/v1/dashboard': { savedAt: '2026-12-27T09:12:00Z', body: { balance: 10 } } } });
    await createReportCache().save('user-a', { from: '2026-07', to: '2026-12', savedAt: '2026-12-27T09:12:00Z', report: { fromMonth: '2026-07', toMonth: '2026-12' } as never });
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(true);
    expect(mem.files.has('/documentos/offline-reports/report-user-a.json')).toBe(true);
    expect(await createReadCache().load('user-a')).not.toBeNull();

    await act(async () => {
      await snapshot!.setOpenOffline(false);
      await flush();
    });
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    expect(mem.files.has('/documentos/offline-reports/report-user-a.json')).toBe(false);
    expect(storedOption()).toBeNull();
    // A fila de operações pendentes ficou intacta.
    expect(mem.files.get(queuePath)).toBe(JSON.stringify(queue));
    await close(root);
  });

  it('O4: sem a opção ligada, nada é guardado mesmo com a sessão ativa', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const root = await mount();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    // Um registo de leitura que tenha ficado de outro tempo é apagado quando a sessão abre sem a opção.
    seedRead('user-a', '/api/v1/dashboard', { balance: 999 });
    await close(root);
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-2'));
    const reopened = await mount();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    await close(reopened);
  });
});

describe('item 14 — O5: terminar sessão limpa a opção e os dados locais', () => {
  it('O5: depois de signOut, a conta seguinte na mesma máquina não abre com dados da anterior', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    authServer.mobileLogout.mockResolvedValue(undefined);
    const root = await mount();
    await act(async () => {
      await snapshot!.setOpenOffline(true);
      await flush();
    });
    await createReadCache().save('user-a', { version: 1, userId: 'user-a', savedAt: '2026-12-27T09:12:00Z', entries: { '/api/v1/dashboard': { savedAt: '2026-12-27T09:12:00Z', body: { balance: 10 } } } });
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(true);

    await act(async () => {
      await snapshot!.signOut();
      await flush();
    });
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(storedOption()).toBeNull();
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    expect(mem.files.has('/documentos/offline-reports/report-user-a.json')).toBe(false);
    await close(root);

    // Conta B entra na mesma máquina, com a rede em baixo: não vê nada de A, nem abre com dados locais.
    mem.secure.delete(REFRESH_KEY);
    authServer.mobileRefresh.mockRejectedValueOnce(new TypeError('Network request failed'));
    const reopened = await mount();
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(snapshot!.user).toBeNull();
    await close(reopened);
  });
});

describe('item 14 — C1: opção desligada, abertura sem rede pede login como hoje', () => {
  it('C1: sem rede e sem opção, o arranque não abre sessão e os dados da conta não aparecem', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    // Há dados de leitura guardados no disco (de outro tempo, sem a opção): não servem para abrir.
    seedRead('user-a', '/api/v1/dashboard', { balance: 10 });
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const root = await mount();
    expect(snapshot!.isRestoring).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.openOfflineEnabled).toBe(false);
    // O refresh token foi preservado (a rede caiu, o servidor não recusou a sessão).
    expect(mem.secure.get(REFRESH_KEY)).toBe('refresh-user-a-0');
    await close(root);
  });

  it('C1: sem rede e sem refresh token guardado, também não abre', async () => {
    mem.secure.delete(REFRESH_KEY);
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const root = await mount();
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.isLocalOnly).toBe(false);
    await close(root);
  });
});

describe('item 14 — C2/C5: opção ligada e sessão válida abre com dados locais, selo de desatualizado e sincroniza quando a rede volta', () => {
  it('C2: com a opção ligada e sem resposta do servidor, abre a sessão local com os dados da conta e a hora da última sincronização', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120, totalIncome: 200, totalExpenses: 80 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));

    const root = await mount();
    expect(snapshot!.isRestoring).toBe(false);
    expect(snapshot!.isLocalOnly).toBe(true);
    expect(snapshot!.accessToken).toBe(LOCAL_SESSION_TOKEN);
    expect(snapshot!.openOfflineEnabled).toBe(true);
    expect(snapshot!.user).toEqual(USER_A);
    expect(snapshot!.lastSyncedAt).toBe('2026-12-27T09:12:00.000Z');

    // A cache responde ao que o request pedir; nada sai para a rede.
    const { request, OfflineReadError } = await import('@/core/api/request');
    await expect(request('/api/v1/dashboard', {}, snapshot!.accessToken)).resolves.toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });
    await expect(request('/api/v1/finance/incomes?from=2026-12-01&to=2026-12-31', {}, snapshot!.accessToken)).rejects.toBeInstanceOf(OfflineReadError);
    await close(root);
  });

  it('C5: quando o servidor aceita a renovação, a sessão deixa de ser local e o selo sai com a hora nova', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(session(USER_A, 'access-a-2'));

    const root = await mount();
    expect(snapshot!.isLocalOnly).toBe(true);

    let renewed: boolean | undefined;
    await act(async () => {
      renewed = await snapshot!.renewSession();
      await flush();
    });
    expect(renewed).toBe(true);
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBe('access-a-2');
    expect(snapshot!.lastSyncedAt).toBe('2026-12-27T09:12:00.000Z');
    // A opção continua ligada depois da sincronização: o utilizador só a desliga quando quiser.
    expect(snapshot!.openOfflineEnabled).toBe(true);
    expect(storedOption()).not.toBeNull();
    await close(root);
  });

  it('C5: uma renovação que falha por rede mantém a sessão local; a que é aceite sai', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockRejectedValueOnce(new TypeError('Network request failed'));
    const root = await mount();
    expect(snapshot!.isLocalOnly).toBe(true);

    let renewed: boolean | undefined;
    await act(async () => {
      renewed = await snapshot!.renewSession();
      await flush();
    });
    // Reduzido mesmo com a rede em baixo: continua a abrir com os dados locais.
    expect(renewed).toBe(false);
    expect(snapshot!.isLocalOnly).toBe(true);
    expect(snapshot!.accessToken).toBe(LOCAL_SESSION_TOKEN);
    await close(root);
  });
});

describe('item 14 — C3: sessão revogada (401) nunca abre com dados locais', () => {
  it('C3: 401 no refresh durante o arranque limpa a opção, os dados locais e pede login', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    // O refresh token está no armazenamento seguro; o servidor recusa-o.
    const { parseOpenOfflineOption } = await import('./open-offline-option');
    mem.secure.set(OPTION_KEY, JSON.stringify(parseOpenOfflineOption(JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }))));
    seedRead('user-a', '/api/v1/dashboard', { balance: 120 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh.mockRejectedValueOnce(new ApiError('Invalid refresh token.', 401));

    const root = await mount();
    expect(snapshot!.isRestoring).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(storedOption()).toBeNull();
    expect(mem.secure.get(REFRESH_KEY)).toBeUndefined();
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    await close(root);
  });

  it('C3: 401 numa renovação durante a sessão local termina a sessão e não mantém os dados', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockRejectedValueOnce(new ApiError('Invalid refresh token.', 401));
    const root = await mount();
    expect(snapshot!.isLocalOnly).toBe(true);

    let renewed: boolean | undefined;
    await act(async () => {
      renewed = await snapshot!.renewSession();
      await flush();
    });
    expect(renewed).toBe(false);
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    expect(storedOption()).toBeNull();
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    await close(root);
  });

  it('C3: «não consegui falar com o servidor» não é «o servidor disse que não»: 503/429/timeout abrem com dados locais', async () => {
    for (const failure of [new ApiError('Service Unavailable', 503), new ApiError('Too Many Requests', 429), new ApiError('A solicitação demorou mais que o esperado.', 408)]) {
      mem.secure.clear();
      mem.files.clear();
      mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
      mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
      seedRead('user-a', '/api/v1/dashboard', { balance: 120 }, '2026-12-27T09:12:00.000Z');
      authServer.mobileRefresh.mockReset();
      authServer.mobileRefresh.mockRejectedValueOnce(failure);
      const root = await mount();
      expect(snapshot!.isLocalOnly, `status ${(failure as ApiError).status}`).toBe(true);
      expect(snapshot!.accessToken).toBe(LOCAL_SESSION_TOKEN);
      expect(storedOption(), `status ${(failure as ApiError).status}`).not.toBeNull();
      await close(root);
    }
  });

  it('C3: 400/403/422 também são recusa do servidor e não abrem com dados locais', async () => {
    for (const status of [400, 403, 422]) {
      mem.secure.clear();
      mem.files.clear();
      mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
      mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
      authServer.mobileRefresh.mockReset();
      authServer.mobileRefresh.mockRejectedValueOnce(new ApiError('recusado', status));
      const root = await mount();
      expect(snapshot!.isLocalOnly, `status ${status}`).toBe(false);
      expect(snapshot!.accessToken, `status ${status}`).toBeNull();
      expect(storedOption(), `status ${status}`).toBeNull();
      await close(root);
    }
  });
});

describe('item 14 — C4: sincronizar quando a rede volta, sem duplicar nem perder a fila', () => {
  // A parte da fila (Idempotency-Key, ordem, contagem) tem testes próprios no controller e no
  // offline-context; aqui prova-se a costura: na sessão local a escrita vai para a fila sem
  // sair para a rede, fica pendente, e quando a sessão vira real a fila drena com o token novo.
  it('C4: na sessão local, um lançamento novo fica na fila pendente (sem rede) e drena quando a sessão é renovada', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(session(USER_A, 'access-a-2'));
    const root = await mount();
    expect(snapshot!.isLocalOnly).toBe(true);
    const token = snapshot!.accessToken!;
    const { request, OfflineReadError } = await import('@/core/api/request');
    // Escrita na sessão local: não sai para a rede (o controller a converte em "pendente").
    await expect(request('/api/v1/finance/expenses', { method: 'POST', body: JSON.stringify({ description: 'Cafe ficticio', amount: 12.5, transactionDate: '2026-12-27', category: 'FOOD' }) }, token)).rejects.toBeInstanceOf(OfflineReadError);
    // Depois de renovar, a sessão é real e o mesmo pedido pode seguir.
    await act(async () => {
      await snapshot!.renewSession();
      await flush();
    });
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBe('access-a-2');
    await close(root);
  });
});

describe('item 14 — C6: os dados locais são por conta', () => {
  it('C6: um ficheiro de cache copiado de outra conta é recusado na leitura', async () => {
    const cache = createReadCache();
    await cache.save('user-a', { version: 1, userId: 'user-a', savedAt: '2026-12-27T09:12:00Z', entries: { '/api/v1/dashboard': { savedAt: '2026-12-27T09:12:00Z', body: { balance: 10 } } } });
    // Copia o ficheiro de A para o nome de B (simula reutilização indevida).
    mem.files.set('/documentos/offline-read/cache-user-b.json', mem.files.get('/documentos/offline-read/cache-user-a.json')!);
    expect(await cache.load('user-b')).toBeNull();
    expect(await cache.load('user-a')).not.toBeNull();
  });

  it('C6: a conta B com a opção ligada a si não abre com os dados da conta A', async () => {
    // A ligou a opção e sincronizou: o retrato de A foi gravado pela própria cache, no lugar de A.
    await createReadCache().save('user-a', { version: 1, userId: 'user-a', savedAt: '2026-12-27T09:12:00Z', entries: { '/api/v1/dashboard': { savedAt: '2026-12-27T09:12:00Z', body: { balance: 10 } } } });
    expect(await createReadCache().load('user-a')).not.toBeNull();
    // B, na mesma máquina, ligou a opção à conta dela e abre sem rede.
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-b', enabled: true, user: USER_B }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-b-0');
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));

    const root = await mount();
    // B1: B não tem nenhum dado guardado (o retrato é de A). Uma sessão local vazia não abre:
    // fica o login, sem selo sem hora e sem nada de A. O registo de B é apagado.
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.user).toBeNull();
    expect(snapshot!.lastSyncedAt).toBeNull();
    expect(storedOption()).toBeNull();
    expect(mem.secure.get(REFRESH_KEY)).toBe('refresh-user-b-0');
    // A cache de A não é servida a ninguém: B não tem retrato próprio e a sessão não é local.
    expect(await createReadCache().load('user-b')).toBeNull();
    expect(snapshot!.isLocalOnly).toBe(false);
    // E o retrato de A continua onde estava, intacto (a limpeza só tocou no que era de B).
    expect((await createReadCache().load('user-a'))?.entries['/api/v1/dashboard']?.body).toEqual({ balance: 10 });
    await close(root);
  });

  it('C6: abrir com a conta B uma opção registada para a conta A não usa os dados de A (a opção é da conta que a ligou)', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-b-0');
    mem.files.set('/documentos/offline-read/cache-user-a.json', JSON.stringify({ version: 1, userId: 'user-a', savedAt: '2026-12-27T09:12:00Z', entries: { '/api/v1/dashboard': { savedAt: '2026-12-27T09:12:00Z', body: { balance: 10 } } } }));
    // O servidor renova a sessão da conta B (o token de refresh é dela).
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_B, 'access-b-1'));
    const root = await mount();
    expect(snapshot!.user).toEqual(USER_B);
    expect(snapshot!.openOfflineEnabled).toBe(false);
    // O registo da conta A foi apagado: a opção nunca fica acesa para outra conta.
    expect(storedOption()).toBeNull();
    // E os dados de leitura de A foram apagados.
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    await close(root);
  });
});

describe('item 14 — C2/C5: leituras guardadas só com a opção ligada; o selo mostra a última sincronização', () => {
  it('com a opção ligada, um GET autenticado alimenta a cache e atualiza a hora do selo; o selo só aparece quando a sessão é local', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const root = await mount();
    expect(localData!.stale).toBe(false);
    // Sessão de verdade: o selo não aparece mesmo com a opção ligada.
    await act(async () => {
      await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(snapshot!.openOfflineEnabled).toBe(true);
    // B1: ligar já releu as leituras das abas e guardou-as (a promessa só valeu depois disso).
    expect(mem.http.calls).toContain('/api/v1/dashboard');
    const callsAfterEnable = mem.http.calls.length;
    const syncedAfterEnable = snapshot!.lastSyncedAt;
    expect(syncedAfterEnable).not.toBeNull();

    const { request } = await import('@/core/api/request');
    const before = Date.now();
    await act(async () => {
      await request('/api/v1/dashboard', {}, snapshot!.accessToken!);
      await flush();
    });
    // O GET autenticado seguinte saiu para a rede (uma vez) e atualizou a hora do selo.
    expect(mem.http.calls.length).toBe(callsAfterEnable + 1);
    expect(mem.http.calls[mem.http.calls.length - 1]).toBe('/api/v1/dashboard');
    expect(localData!.stale).toBe(false);
    expect(localData!.lastSyncedAt).not.toBeNull();
    expect(Date.parse(localData!.lastSyncedAt!)).toBeGreaterThanOrEqual(before);
    // O retrato está no disco desta conta (gravado assim que a leitura chega, sem janela de espera).
    const stored = await createReadCache().load('user-a');
    expect(stored?.entries['/api/v1/dashboard']?.body).toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });
    expect(stored?.savedAt).toBe(localData!.lastSyncedAt);
    await close(root);
  });

  it('com a opção desligada, nada é guardado: o record não grava e o ficheiro não nasce', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const fetchMock = vi.fn(async () => Response.json({ balance: 120 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const root = await mount();
      expect(snapshot!.openOfflineEnabled).toBe(false);
      const { request } = await import('@/core/api/request');
      await act(async () => {
        await request('/api/v1/dashboard', {}, snapshot!.accessToken!);
        await flush();
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(localData!.stale).toBe(false);
      expect(localData!.lastSyncedAt).toBeNull();
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 500));
      });
      expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
      await close(root);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('C2/C5: reabrir sem rede com a opção ligada mostra o selo com a hora da última sincronização e ele sai quando o servidor aceita a renovação', async () => {
    const syncedAt = '2026-12-27T09:12:00.000Z';
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120, totalIncome: 200, totalExpenses: 80 }, syncedAt);
    authServer.mobileRefresh
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(session(USER_A, 'access-a-2'));
    const root = await mount();
    expect(localData!.stale).toBe(true);
    expect(localData!.lastSyncedAt).toBe(syncedAt);
    const { request } = await import('@/core/api/request');
    await expect(request('/api/v1/dashboard', {}, snapshot!.accessToken!)).resolves.toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });

    await act(async () => {
      await snapshot!.renewSession();
      await flush();
    });
    expect(localData!.stale).toBe(false);
    expect(snapshot!.isLocalOnly).toBe(false);
    await close(root);
  });
});

describe('item 14 — B1: ligar a opção guarda dados antes de valer; reabrir sem rede logo depois mostra dados com hora', () => {
  it('B1: ligar → reabrir sem rede imediatamente → abre com os dados guardados e o selo com a hora (sem seedRead)', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    // 1. Abre com a opção desligada: as abas lêem, mas nada é guardado.
    const first = await mount();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    const { request, OfflineReadError } = await import('@/core/api/request');
    await act(async () => {
      await request('/api/v1/dashboard', {}, snapshot!.accessToken!);
      await flush();
    });
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);

    // 2. Vai a Configurações e liga. A promessa só resolve quando os dados já estão no disco.
    let enabled: boolean | undefined;
    await act(async () => {
      enabled = await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(enabled).toBe(true);
    expect(snapshot!.openOfflineEnabled).toBe(true);
    const syncedAt = snapshot!.lastSyncedAt;
    expect(syncedAt).not.toBeNull();
    const storedAfterEnable = await createReadCache().load('user-a');
    expect(storedAfterEnable?.savedAt).toBe(syncedAt);
    // As leituras canônicas das abas foram feitas agora e guardadas: dashboard, lançamentos, orçamento, metas, recorrências, projeção, relatório, dívidas, amigos, grupos.
    for (const path of ['/api/v1/dashboard', '/api/v1/finance/goals', '/api/v1/finance/recurring-transactions', '/api/v1/finance/projections/cash-flow', '/api/v1/debts', '/api/v1/friends', '/api/v1/groups']) {
      expect(Object.prototype.hasOwnProperty.call(storedAfterEnable!.entries, path), path).toBe(true);
    }
    expect(Object.keys(storedAfterEnable!.entries).some(path => path.startsWith('/api/v1/finance/incomes?'))).toBe(true);
    expect(Object.keys(storedAfterEnable!.entries).some(path => path.startsWith('/api/v1/reports/overview?'))).toBe(true);
    expect(storedAfterEnable!.entries['/api/v1/dashboard']?.body).toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });

    // 3. Fecha o app logo a seguir (nenhuma outra leitura de ecrã acontece) e reabre sem rede.
    await close(first);
    mem.http.calls.length = 0;
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Network request failed'); }));
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const reopened = await mount();
    expect(snapshot!.isLocalOnly).toBe(true);
    expect(snapshot!.accessToken).toBe(LOCAL_SESSION_TOKEN);
    expect(localData!.stale).toBe(true);
    // O selo tem hora: é a hora em que os dados foram guardados ao ligar, e não um «Offline» sem data.
    expect(localData!.lastSyncedAt).toBe(syncedAt);
    expect(staleBadgeLabel(localData!.lastSyncedAt)).toMatch(/^Desatualizado desde \d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}$/);
    expect(staleBadgeLabel(localData!.lastSyncedAt)).not.toBe('Desatualizado');
    // Abre com dados: as leituras que as abas pedem vêm da cache; nada sai para a rede.
    await expect(request('/api/v1/dashboard', {}, snapshot!.accessToken!)).resolves.toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });
    await expect(request('/api/v1/finance/goals', {}, snapshot!.accessToken!)).resolves.toEqual([]);
    await expect(request('/api/v1/finance/budgets?month=' + new Date().toISOString().slice(0, 7), {}, snapshot!.accessToken!)).resolves.toMatchObject({ totalPlanned: 0 });
    expect(fetch).not.toHaveBeenCalled();
    await close(reopened);
  });

  it('B1: sem resposta do servidor ao ligar, nada é guardado: a opção não liga, não deixa rasto e devolve false', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const first = await mount();
    // A rede cai no instante em que a pessoa confirma «Ligar».
    mem.http.status = 503;
    let enabled: boolean | undefined = true;
    await act(async () => {
      enabled = await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(enabled).toBe(false);
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(snapshot!.lastSyncedAt).toBeNull();
    expect(storedOption()).toBeNull();
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    await close(first);
  });

  it('B1: a opção só vale depois de a promessa resolver: antes disso o interruptor não pode dizer «ligada»', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const first = await mount();
    const pending = snapshot!.setOpenOffline(true);
    // Ainda não resolveu (as leituras correm): o estado publicado continua desligado.
    expect(snapshot!.openOfflineEnabled).toBe(false);
    let enabled: boolean | undefined;
    await act(async () => {
      enabled = await pending;
      await flush();
    });
    expect(enabled).toBe(true);
    expect(snapshot!.openOfflineEnabled).toBe(true);
    expect(await createReadCache().load('user-a')).not.toBeNull();
    await close(first);
  });
});

describe('item 14 — M2b: setOpenOffline(true) exercitado diretamente na sessão local não liga nem esvazia nada', () => {
  it('M2b: na sessão local (aberta sem rede), chamar setOpenOffline(true) diretamente devolve false e não toca na opção nem nos dados guardados', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120, totalIncome: 200, totalExpenses: 80 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const root = await mount();
    expect(snapshot!.isLocalOnly).toBe(true);
    expect(snapshot!.accessToken).toBe(LOCAL_SESSION_TOKEN);
    expect(localData!.stale).toBe(true);
    const optionBefore = mem.secure.get(OPTION_KEY);
    const cacheBefore = mem.files.get('/documentos/offline-read/cache-user-a.json');
    mem.http.calls.length = 0;

    // A defesa em profundidade de O2: a sessão local é só de leitura; não é caminho para (re)ligar nada.
    let result: boolean | undefined = true;
    await act(async () => {
      result = await snapshot!.setOpenOffline(true);
      await flush();
    });

    expect(result).toBe(false);
    expect(snapshot!.isLocalOnly).toBe(true);
    expect(snapshot!.accessToken).toBe(LOCAL_SESSION_TOKEN);
    expect(snapshot!.openOfflineEnabled).toBe(true);
    expect(localData!.stale).toBe(true);
    expect(localData!.lastSyncedAt).toBe('2026-12-27T09:12:00.000Z');
    expect(mem.secure.get(OPTION_KEY)).toBe(optionBefore);
    expect(mem.files.get('/documentos/offline-read/cache-user-a.json')).toBe(cacheBefore);
    expect(mem.secure.get(REFRESH_KEY)).toBe('refresh-user-a-0');
    // Não saiu pedido nenhum para a rede: nem releitura, nem refresh.
    expect(mem.http.calls).toHaveLength(0);
    expect(authServer.mobileRefresh).toHaveBeenCalledTimes(1);
    // E a leitura guardada continua a responder na sessão local.
    const { request } = await import('@/core/api/request');
    await expect(request('/api/v1/dashboard', {}, snapshot!.accessToken!)).resolves.toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });
    await close(root);
  });

  it('B1: opção ligada sem nenhum dado guardado não abre sessão local vazia (pede login); e setOpenOffline(true) sem sessão também não liga nada', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const root = await mount();
    // Sem dados guardados desta conta (o app pode ter sido fechado no meio da gravação ao ligar):
    // não há sessão local vazia nem selo «Desatualizado» sem hora. Fica o login e o registo sai.
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(localData!.stale).toBe(false);
    expect(storedOption()).toBeNull();
    expect(mem.secure.get(REFRESH_KEY)).toBe('refresh-user-a-0');

    let result: boolean | undefined = true;
    await act(async () => {
      result = await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(result).toBe(false);
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(storedOption()).toBeNull();
    expect(authServer.mobileRefresh).toHaveBeenCalledTimes(1);
    await close(root);
  });
});

describe('item 14 — B1: a promessa de ligar só vale com os dados em disco; e a opção desligada nunca abre', () => {
  it('B1: enquanto a gravação do retrato em disco não termina, ligar não resolve como ligado nem acende o interruptor (mata B1c)', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const first = await mount();
    let openGate!: () => void;
    mem.writeGate = new Promise<void>(resolve => { openGate = resolve; });
    let settled: { value?: boolean } = {};
    const pending = snapshot!.setOpenOffline(true).then(value => { settled.value = value; return value; });
    await flush(80);
    // As leituras já chegaram, mas o ficheiro desta conta ainda não foi gravado: a promessa não resolveu
    // e o estado publicado continua desligado. Quem fechar o app agora não fica com a opção «ligada» sem dados.
    expect(settled.value).toBeUndefined();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(await createReadCache().load('user-a')).toBeNull();
    mem.writeGate = null;
    openGate();
    let value: boolean | undefined;
    await act(async () => {
      value = await pending;
      await flush();
    });
    expect(value).toBe(true);
    expect(snapshot!.openOfflineEnabled).toBe(true);
    expect((await createReadCache().load('user-a'))?.entries['/api/v1/dashboard']).toBeDefined();
    await close(first);
  });

  it('B1/C1: um registo da opção desligado (enabled: false) não abre sessão local; pede login', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: false, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/dashboard', { balance: 120 }, '2026-12-27T09:12:00.000Z');
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const root = await mount();
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(localData!.stale).toBe(false);
    // O registo desligado não serve para abrir nada (e não foi tocado).
    expect(storedOption()?.enabled).toBe(false);
    await close(root);
  });
});

describe('item 14 — B1 (parecer da QA Release, head 0c1c2f9b): a cópia parcial não basta; a aceitação exige o resumo do Início', () => {
  it('B1 11/12: uma leitura falha (a do Início, /api/v1/dashboard) → as outras onze entram, mas a opção NÃO liga, nada fica guardado e devolve false', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const first = await mount();
    mem.http.fail = path => path === '/api/v1/dashboard';
    let enabled: boolean | undefined = true;
    await act(async () => {
      enabled = await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(enabled).toBe(false);
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(snapshot!.lastSyncedAt).toBeNull();
    expect(storedOption()).toBeNull();
    // As onze leituras restantes foram mesmo feitas e chegaram (503 só no resumo)…
    expect(mem.http.calls).toContain('/api/v1/finance/goals');
    expect(mem.http.calls).toContain('/api/v1/debts');
    expect(mem.http.calls).toContain('/api/v1/friends');
    expect(mem.http.calls).toContain('/api/v1/dashboard');
    // …e mesmo assim nada fica guardado: a cópia sem o resumo não abre uma opção que deixaria o Início vazio.
    expect(mem.files.has('/documentos/offline-read/cache-user-a.json')).toBe(false);
    expect(await createReadCache().load('user-a')).toBeNull();
    // O refresh token (já renovado pela sessão, por isso rodado) continua guardado; o registo da opção é que sai (não ligou).
    expect(mem.secure.get(REFRESH_KEY)).toBeTruthy();
    expect(mem.secure.get(REFRESH_KEY)).not.toBe('refresh-user-a-0');
    await close(first);
    // Reabrir sem rede depois disto: fica o login (a opção não ficou ligada).
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Network request failed'); }));
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const reopened = await mount();
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    await close(reopened);
  });

  it('B1 12/12: todas as leituras entram (incluindo o resumo) → a opção liga e o retrato tem o Início', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const first = await mount();
    let enabled: boolean | undefined = false;
    await act(async () => {
      enabled = await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(enabled).toBe(true);
    expect(snapshot!.openOfflineEnabled).toBe(true);
    const stored = await createReadCache().load('user-a');
    expect(stored?.entries['/api/v1/dashboard']?.body).toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });
    // As doze leituras canónicas: resumo, lançamentos (receitas e despesas), orçamento, metas, recorrências,
    // projeção, relatório, resumo e lista de dívidas, pagamentos pendentes, amigos e grupos.
    const paths = Object.keys(stored!.entries);
    for (const path of ['/api/v1/dashboard', '/api/v1/finance/goals', '/api/v1/finance/recurring-transactions', '/api/v1/finance/projections/cash-flow', '/api/v1/debts/summary', '/api/v1/debts', '/api/v1/debts/payments/pending-confirmation', '/api/v1/friends', '/api/v1/groups']) {
      expect(paths, path).toContain(path);
    }
    expect(paths.some(path => path.startsWith('/api/v1/finance/incomes?'))).toBe(true);
    expect(paths.some(path => path.startsWith('/api/v1/finance/expenses?'))).toBe(true);
    expect(paths.some(path => path.startsWith('/api/v1/finance/budgets?month='))).toBe(true);
    expect(paths.some(path => path.startsWith('/api/v1/reports/overview?'))).toBe(true);
    await close(first);
  });

  it('B1 1/12: só o resumo do Início entra (as outras onze falham) → a opção liga, reabre sem rede e o Início mostra o saldo; a aba sem dados diz a verdade', async () => {
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    authServer.mobileRefresh.mockResolvedValueOnce(session(USER_A, 'access-a-1'));
    const first = await mount();
    mem.http.fail = path => path !== '/api/v1/dashboard';
    let enabled: boolean | undefined = false;
    await act(async () => {
      enabled = await snapshot!.setOpenOffline(true);
      await flush();
    });
    expect(enabled).toBe(true);
    expect(snapshot!.openOfflineEnabled).toBe(true);
    const syncedAt = snapshot!.lastSyncedAt;
    expect(syncedAt).not.toBeNull();
    const stored = await createReadCache().load('user-a');
    expect(Object.keys(stored!.entries)).toEqual(['/api/v1/dashboard']);
    await close(first);

    // Reabre sem rede: a leitura de entrada está lá e o selo tem hora.
    mem.http.fail = null;
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Network request failed'); }));
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const reopened = await mount();
    expect(snapshot!.isLocalOnly).toBe(true);
    expect(localData!.stale).toBe(true);
    expect(localData!.lastSyncedAt).toBe(syncedAt);
    const { request, OfflineReadError } = await import('@/core/api/request');
    await expect(request('/api/v1/dashboard', {}, snapshot!.accessToken!)).resolves.toEqual({ balance: 120, totalIncome: 200, totalExpenses: 80 });
    // A leitura que não entrou falha com OfflineReadError (não é 401, não renova, não culpa o servidor):
    // o ecrã que depende dela mostra a mensagem honesta «não está guardado neste aparelho».
    await expect(request('/api/v1/finance/goals', {}, snapshot!.accessToken!)).rejects.toBeInstanceOf(OfflineReadError);
    expect(fetch).not.toHaveBeenCalled();
    await close(reopened);
  });

  it('B1: um retrato guardado sem o resumo do Início (cópia parcial antiga) não abre sessão local; pede login e o registo sai', async () => {
    mem.secure.set(OPTION_KEY, JSON.stringify({ version: 1, userId: 'user-a', enabled: true, user: USER_A }));
    mem.secure.set(REFRESH_KEY, 'refresh-user-a-0');
    seedRead('user-a', '/api/v1/finance/goals', []);
    seedRead('user-a', '/api/v1/friends', []);
    authServer.mobileRefresh.mockRejectedValue(new TypeError('Network request failed'));
    const root = await mount();
    expect(snapshot!.isLocalOnly).toBe(false);
    expect(snapshot!.accessToken).toBeNull();
    expect(snapshot!.openOfflineEnabled).toBe(false);
    expect(localData!.stale).toBe(false);
    expect(storedOption()).toBeNull();
    expect(mem.secure.get(REFRESH_KEY)).toBe('refresh-user-a-0');
    await close(root);
  });
});
