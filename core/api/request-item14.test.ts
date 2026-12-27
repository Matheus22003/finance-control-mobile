import { afterEach, describe, expect, it, vi } from 'vitest';

import { OfflineReadError, request } from '@/core/api/request';
import { setReadGateway, type ReadGateway } from '@/core/offline/read-gateway';

/**
 * Item 14 — a costura entre o cliente HTTP e a cache de leitura: com a opção ligada, cada GET
 * autenticado bem-sucedido alimenta a cache; na sessão local (aberta sem rede) os GETs vêm só da
 * cache e nada sai para a rede; escrita e «replay» nunca passam.
 */

type Spy = { localOnly: boolean; entries: Map<string, unknown>; recorded: Array<[string, unknown]> };

function install(localOnly: boolean): Spy {
  const spy: Spy = { localOnly, entries: new Map(), recorded: [] };
  const gateway: ReadGateway = {
    get localOnly() { return spy.localOnly; },
    has: path => spy.entries.has(path),
    read: path => spy.entries.get(path),
    record: (path, body) => { spy.recorded.push([path, body]); if (spy.localOnly) return; spy.entries.set(path, body); },
  };
  setReadGateway(gateway);
  return spy;
}

function stubFetch() {
  const fetchMock = vi.fn(async (input: string) => {
    const url = String(input);
    if (url.endsWith('/api/v1/dashboard')) return Response.json({ balance: 120 });
    if (url.includes('/api/v1/finance/incomes')) return Response.json([{ id: 'i1', description: 'Salario', amount: 200, transactionDate: '2026-12-01' }]);
    if (url.includes('/api/v1/finance/expenses')) return Response.json([]);
    if (url.endsWith('/api/v1/auth/mobile/refresh')) return Response.json({ accessToken: 'novo' });
    return new Response(null, { status: 202 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  setReadGateway(null);
  vi.unstubAllGlobals();
});

describe('item 14 — request ↔ cache de leitura', () => {
  it('sem nada instalado (arranque, testes) o request continua só de rede, nada é guardado', async () => {
    const fetchMock = stubFetch();
    setReadGateway(null);
    await expect(request('/api/v1/dashboard', {}, 'token')).resolves.toEqual({ balance: 120 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('com a opção ligada, um GET autenticado guarda o corpo; um GET anónimo não', async () => {
    const fetchMock = stubFetch();
    const spy = install(false);
    await request('/api/v1/dashboard', {}, 'token');
    expect(spy.recorded).toEqual([['/api/v1/dashboard', { balance: 120 }]]);
    await request('/health', {});
    expect(spy.recorded).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('com o gateway desligado (opção por ligar) o record não guarda nada', async () => {
    stubFetch();
    const recorded: string[] = [];
    setReadGateway({ localOnly: false, has: () => false, read: () => undefined, record: path => { recorded.push(path); } });
    await request('/api/v1/dashboard', {}, 'token');
    // O request avisa sempre que há GET autenticado; quem decide guardar é o gateway (a opção).
    expect(recorded).toEqual(['/api/v1/dashboard']);
  });

  it('na sessão local, GET com corpo em cache serve da cache e não chama a rede', async () => {
    const fetchMock = stubFetch();
    const spy = install(true);
    spy.entries.set('/api/v1/dashboard', { balance: 120 });
    await expect(request('/api/v1/dashboard', {}, 'local-session')).resolves.toEqual({ balance: 120 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('na sessão local, GET sem nada em cache falha como OfflineReadError e não chama a rede', async () => {
    const fetchMock = stubFetch();
    install(true);
    await expect(request('/api/v1/finance/goals', {}, 'local-session')).rejects.toBeInstanceOf(OfflineReadError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('na sessão local, escrita (POST/PUT/DELETE) é recusada sem sair para a rede', async () => {
    const fetchMock = stubFetch();
    install(true);
    for (const method of ['POST', 'PUT', 'DELETE']) {
      await expect(request('/api/v1/finance/expenses', { method, body: '{}' }, 'local-session')).rejects.toBeInstanceOf(OfflineReadError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('na sessão local, uma leitura que falha não é um 401: nunca dispara renovação de sessão', async () => {
    const fetchMock = stubFetch();
    install(true);
    const error = await request('/api/v1/dashboard', {}, 'local-session').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OfflineReadError);
    expect((error as { status?: unknown }).status).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('na sessão local, pedidos sem token (login, renovar, logout) continuam a falar com o servidor', async () => {
    const fetchMock = stubFetch();
    install(true);
    await expect(request('/api/v1/auth/mobile/refresh', { method: 'POST', body: '{}' })).resolves.toEqual({ accessToken: 'novo' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('na sessão local, uma escrita anónima (sem token) não é bloqueada pelo gateway', async () => {
    const fetchMock = stubFetch();
    install(true);
    await expect(request('/api/v1/auth/mobile/logout', { method: 'POST', body: '{}' })).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('a sessão local não grava: um GET servido da cache não alimenta a cache outra vez', async () => {
    const fetchMock = stubFetch();
    const spy = install(true);
    spy.entries.set('/api/v1/dashboard', { balance: 120 });
    await request('/api/v1/dashboard', {}, 'local-session');
    expect(spy.recorded).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getTransactions (dois GET autenticados em paralelo) alimenta a cache com os dois caminhos', async () => {
    stubFetch();
    const spy = install(false);
    const { getTransactions } = await import('@/core/api/finance-api');
    const list = await getTransactions('token', '2026-12');
    expect(list).toHaveLength(1);
    expect(spy.recorded.map(([path]) => path).sort()).toEqual([
      '/api/v1/finance/expenses?from=2026-12-01&to=2026-12-31',
      '/api/v1/finance/incomes?from=2026-12-01&to=2026-12-31',
    ]);
  });
});
