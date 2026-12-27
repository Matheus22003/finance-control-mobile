import { afterEach, describe, expect, it, vi } from 'vitest';

import { getReadGateway, setReadGateway, type ReadGateway } from '@/core/offline/read-gateway';
import { HOME_ENTRY_READ_PATH, REPORT_WINDOW_MONTHS, hasHomeEntryRead, warmLocalData } from '@/core/offline/warm-local-data';

/**
 * Item 14 — B1 (parecer da QA Release, head 0c1c2f9b): a aceitação de ligar a opção pergunta pela
 * chave de entrada (o resumo do Início), e o número de leituras que entraram tem de ser o real
 * (não «1 se alguma entrou»). Estas duas propriedades ficam aqui, ao nível do módulo, e não só
 * pelo AuthProvider: sem isto, o estado 1/12 e o estado 11/12 deixavam de ser distinguíveis.
 */

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  setReadGateway(null);
  vi.restoreAllMocks();
});

function serverOk(): void {
  globalThis.fetch = vi.fn(async (url: unknown) => {
    const target = String(url);
    if (target.includes('/api/v1/debts/summary')) return Response.json({ totalOwed: 0, totalToReceive: 0, openDebtsCount: 0 });
    if (target.endsWith('/api/v1/debts')) return Response.json([]);
    if (target.endsWith('/api/v1/debts/payments/pending-confirmation')) return Response.json([]);
    if (target === 'https://finance-control.shares.zrok.io/api/v1/finance/goals') return Response.json([]);
    if (target.endsWith('/api/v1/finance/recurring-transactions')) return Response.json([]);
    if (target.endsWith('/api/v1/finance/projections/cash-flow')) return Response.json({ items: [] });
    if (target.endsWith('/api/v1/friends')) return Response.json([]);
    if (target.endsWith('/api/v1/groups')) return Response.json([]);
    return Response.json([]);
  }) as typeof fetch;
}

describe('item 14 — aquecimento das leituras ao ligar (B1: a aceitação exige a chave do Início)', () => {
  it('sem nada a falhar: as 12 leituras canónicas entram e o gateway recebe cada caminho, incluindo o resumo do Início', async () => {
    serverOk();
    const recorded: string[] = [];
    const gateway: ReadGateway = { localOnly: false, has: () => false, read: () => undefined, record: path => { recorded.push(path); } };
    setReadGateway(gateway);
    // A porta tem de ser a mesma que o request consulta: o gateway instalado é o observado abaixo.
    expect(getReadGateway()).toBe(gateway);

    const saved = await warmLocalData(run => run('access-a'));

    expect(saved).toBe(12);
    expect(recorded).toContain(HOME_ENTRY_READ_PATH);
    // 12 leituras canónicas = 13 GETs: a dos lançamentos pede receitas e despesas do mês.
    expect(recorded).toHaveLength(13);
    // As leituras do Início e de Finanças/Relatórios/Dívidas/Amigos: os caminhos que as abas pedem.
    expect(recorded.filter(path => path.startsWith('/api/v1/finance/incomes'))).toHaveLength(1);
    expect(recorded.filter(path => path.startsWith('/api/v1/finance/expenses?'))).toHaveLength(1);
    expect(recorded.some(path => path.startsWith('/api/v1/finance/budgets?month='))).toBe(true);
    expect(recorded.some(path => path.startsWith('/api/v1/reports/overview?from='))).toBe(true);
    // A janela do relatório tem 6 meses (REPORT_WINDOW_MONTHS): from e to com 5 meses de diferença.
    const report = recorded.find(path => path.startsWith('/api/v1/reports/overview?'))!;
    const params = new URLSearchParams(report.split('?')[1]);
    const [fy, fm] = params.get('from')!.split('-').map(Number) as [number, number];
    const [ty, tm] = params.get('to')!.split('-').map(Number) as [number, number];
    expect((ty - fy) * 12 + (tm - fm)).toBe(REPORT_WINDOW_MONTHS - 1);
  });

  it('W1: o número devolvido é o real — só a leitura de entrada a entrar conta 1, não 12; e sem nenhuma conta 0', async () => {
    const recorded: string[] = [];
    setReadGateway({ localOnly: false, has: () => false, read: () => undefined, record: path => { recorded.push(path); } });
    // Todas as respostas chegam, exceto as que não são o resumo do Início (503 nelas).
    globalThis.fetch = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target.endsWith('/api/v1/dashboard')) return Response.json({ balance: 120, totalIncome: 200, totalExpenses: 80 });
      return Response.json({ title: 'erro' }, { status: 503 });
    }) as typeof fetch;

    const onlyHome = await warmLocalData(run => run('access-a'));

    // Exatamente a contagem real: 1 leitura entrou (o resumo), as outras 11 falharam.
    // Uma implementação que devolvesse «1 se alguma entrou» daria o mesmo número aqui…
    expect(onlyHome).toBe(1);
    expect(recorded).toEqual([HOME_ENTRY_READ_PATH]);

    // …e daria 1 também aqui, onde tudo entrou: é por isso que o caso 12/12 é o que a distingue.
    serverOk();
    const all = await warmLocalData(run => run('access-a'));
    expect(all).toBe(12);

    // Nada entrou: 0 — a aceitação recusa.
    globalThis.fetch = vi.fn(async () => Response.json({ title: 'erro' }, { status: 503 })) as typeof fetch;
    expect(await warmLocalData(run => run('access-a'))).toBe(0);
  });

  it('hasHomeEntryRead: só a chave exata do resumo do Início conta (não um caminho parecido nem vazio)', () => {
    expect(HOME_ENTRY_READ_PATH).toBe('/api/v1/dashboard');
    expect(hasHomeEntryRead({ '/api/v1/dashboard': { body: {} } })).toBe(true);
    expect(hasHomeEntryRead({ '/api/v1/finance/goals': { body: [] } })).toBe(false);
    expect(hasHomeEntryRead({ '/api/v1/dashboard/extra': { body: {} } })).toBe(false);
    expect(hasHomeEntryRead({})).toBe(false);
  });
});
