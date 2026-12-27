import { getBudget, getCashFlowProjection, getDashboard, getGoals, getRecurring, getReportOverview, getTransactions } from '@/core/api/finance-api';
import { getDebts, getDebtSummary, getPendingPayments } from '@/core/api/debts-api';
import { getFriends, getGroups } from '@/core/api/social-api';
import { localMonth, shiftMonth } from '@/core/finance/month';

/**
 * Item 14 (B1) — ao ligar a opção «abrir sem internet», a cache de leitura não pode nascer vazia:
 * o retrato tem de ter dados desta conta antes de a promessa de ligar valer. Estas são as mesmas
 * leituras que as abas Início, Finanças, Relatórios, Dívidas e Amigos pedem ao abrir — feitas
 * agora, com a sessão de verdade, para o gateway as guardar (só guarda com a opção ligada).
 */
export const REPORT_WINDOW_MONTHS = 6;

type AuthorizedRunner = <T>(operation: (accessToken: string) => Promise<T>) => Promise<T>;

export async function warmLocalData(run: AuthorizedRunner): Promise<number> {
  const month = localMonth();
  const from = shiftMonth(month, -(REPORT_WINDOW_MONTHS - 1));
  const reads: Array<(token: string) => Promise<unknown>> = [
    token => getDashboard(token),
    token => getTransactions(token, month),
    token => getBudget(token, month),
    token => getGoals(token),
    token => getRecurring(token),
    token => getCashFlowProjection(token),
    token => getReportOverview(token, from, month),
    token => getDebtSummary(token),
    token => getDebts(token),
    token => getPendingPayments(token),
    token => getFriends(token),
    token => getGroups(token),
  ];
  // Uma leitura que falhe (ex.: dívidas indisponíveis) não impede as outras; conta-se o que chegou.
  const results = await Promise.allSettled(reads.map(read => run(read)));
  return results.filter(result => result.status === 'fulfilled').length;
}
