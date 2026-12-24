import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';

import { Brand } from '@/components/Brand';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ConflictDialog } from '@/components/ConflictDialog';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { addContribution, createGoal, createRecurring, deleteBudget, deleteExpense, deleteGoal, deleteIncome, deleteRecurring, getBudget, getCashFlowProjection, getGoals, getRecurring, getTransactions, isExpense, setBudget, updateRecurring, type CashFlowProjection, type Expense, type FinancialGoal, type Income, type MonthlyBudget, type RecurringTransaction } from '@/core/api/finance-api';
import { useAuth } from '@/core/auth/auth-context';
import { formatMonth, localDate, localMonth, shiftMonth } from '@/core/finance/month';
import { isoDateToBr } from '@/core/finance/date-input';
import { categoryLabel } from '@/core/finance/labels';
import { useOffline } from '@/core/offline/context';
import type { ConflictChoice, OfflineConflict, OfflineItem } from '@/core/offline/types';
import { buildFinanceRows, isConflictItem, offlineStatusLabel, pendingSubtitle, pendingTitle, sumExpenses, type FinanceRow } from '@/core/offline/view';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

const money = (value: number | string) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value));
const categories = ['FOOD', 'TRANSPORT', 'RENT', 'LEISURE', 'HEALTH', 'OTHER'];
/** Identifica uma falha nova do mesmo item (o contador sobe a cada nova rodada que falha). */
const failureKey = (item: OfflineItem) => `${item.id}:${item.attempts}`;
type ConflictTarget = { itemId: string; operation: 'edit' | 'remove'; conflict: OfflineConflict };
/**
 * Depois que o servidor confirma a remoção, a linha tocada ainda ocupa o lugar por este tempo,
 * como um espaço inerte "Removido", antes de a lista refletir a saída. É o que impede os toques
 * em rajada (cerca de 0,5 s entre eles) de caírem no "Remover" do vizinho que sobe, quando o
 * servidor responde rápido. Cobre a rajada inteira com folga: último toque por volta de 2 a 2,5 s.
 */
const SETTLE_CONFIRMED_REMOVAL_MS = 3000;

export default function Finances() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest } = useAuth();
  const offline = useOffline();
  const onlineRef = useRef(offline.online);
  onlineRef.current = offline.online;
  const [selectedMonth, setSelectedMonth] = useState(() => localMonth());
  const [entries, setEntries] = useState<Array<Income | Expense>>([]);
  const [budget, setBudgetState] = useState<MonthlyBudget | null>(null);
  // O orçamento carregado é do mês em `budgetMonth`; se a leitura do mês selecionado falhar, o
  // cartão não reaproveita o número do mês anterior (nem some como se não houvesse orçamento).
  // O erro é guardado com o mês a que se refere.
  const budgetMonth = useRef(selectedMonth);
  const [budgetErrorMonth, setBudgetErrorMonth] = useState<string | null>(null);
  const [goals, setGoals] = useState<FinancialGoal[]>([]);
  const [recurring, setRecurring] = useState<RecurringTransaction[]>([]);
  const [projection, setProjection] = useState<CashFlowProjection | null>(null);
  const [budgetCategory, setBudgetCategory] = useState('FOOD');
  const [budgetAmount, setBudgetAmount] = useState('');
  const [goalName, setGoalName] = useState('');
  const [goalAmount, setGoalAmount] = useState('');
  const [recurringDescription, setRecurringDescription] = useState('');
  const [recurringAmount, setRecurringAmount] = useState('');
  const [loading, setLoading] = useState(true);
  // A carga do mês selecionado falhou: a lista e o total daquele mês não são conhecidos. Em vez de
  // deixar as linhas do mês anterior sob o rótulo novo, as linhas antigas são descartadas e a tela
  // mostra o aviso de erro com a opção de tentar de novo. `entriesMonth` diz a que mês pertencem as
  // linhas em `entries` (só são desenhadas quando batem com o mês selecionado); o erro é guardado
  // com o mês a que se refere.
  const [loadErrorMonth, setLoadErrorMonth] = useState<string | null>(null);
  const entriesMonth = useRef(selectedMonth);
  const [saving, setSaving] = useState(false);
  // Só existe uma remoção em andamento por vez (trava global): o item tocado continua no lugar,
  // esmaecido com o selo "Removendo…", e a lista não reflui nem o total muda. A trava vale também
  // enquanto a fila ainda segura uma remoção (aguardando sincronizar / enviando) e enquanto a
  // linha confirmada ocupa o lugar como espaço inerte.
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(() => new Set());
  // Confirmada a remoção, a linha sai da lista ativa e do total, mas continua em `entries` (ou no
  // instantâneo, se era criação local) até a janela acabar. Enquanto isso o id fica aqui: a linha
  // é desenhada na MESMA posição como espaço inerte "Removido", sem botão, e a trava global
  // segue valendo. A reconsulta depois do DELETE já traz o servidor sem o item; o load recoloca a
  // linha em espera no lugar dela para ela não sumir antes da hora.
  const [settlingIds, setSettlingIds] = useState<ReadonlySet<string>>(() => new Set());
  const settlingSnapshots = useRef(new Map<string, { row: FinanceRow; index: number; local: boolean }>());
  const inFlightRemovals = useRef(new Set<string>());
  const settlingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const selectedMonthRef = useRef(selectedMonth);
  selectedMonthRef.current = selectedMonth;
  const settledMonthRef = useRef(selectedMonth);
  const announcedFailures = useRef<Set<string> | null>(null);
  /** Remoções já vistas na fila: se o item some sem ter falhado, a remoção foi confirmada. */
  const trackedDeletes = useRef(new Map<string, { status: OfflineItem['status']; row: FinanceRow; index: number }>());
  const [discardTarget, setDiscardTarget] = useState<OfflineItem | null>(null);
  const [conflictTarget, setConflictTarget] = useState<ConflictTarget | null>(null);
  const itemsRef = useRef(offline.items);
  itemsRef.current = offline.items;
  const mounted = useRef(true);
  const loadRequestId = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current;
    const results = await Promise.allSettled([
      authorizedRequest(token => getTransactions(token, selectedMonth)),
      authorizedRequest(token => getBudget(token, selectedMonth)),
      authorizedRequest(getGoals),
      authorizedRequest(getRecurring),
      authorizedRequest(token => getCashFlowProjection(token)),
    ]);
    if (!mounted.current || requestId !== loadRequestId.current) return;
    const [transactions, budgetResult, goalsResult, recurringResult, projectionResult] = results;
    if (transactions.status === 'fulfilled') {
      // Linhas ainda na janela do "Removido" continuam em `entries` na posição original, mesmo que
      // o servidor já não as devolva (a remoção foi confirmada e o espaço inerte precisa ficar).
      entriesMonth.current = selectedMonth;
      setEntries(previous => {
        if (!settlingTimers.current.size) return transactions.value;
        const next = [...transactions.value];
        previous.forEach((item, index) => {
          if (!settlingTimers.current.has(item.id) || next.some(other => other.id === item.id)) return;
          next.splice(Math.min(index, next.length), 0, item);
        });
        return next;
      });
      setLoadErrorMonth(null);
    } else if (entriesMonth.current !== selectedMonth) {
      // As linhas em tela são de outro mês (ou não há linhas): sem a lista do mês selecionado, elas
      // não podem ficar sob o rótulo novo. São descartadas junto com o total, e o aviso de erro
      // (do mês que falhou) assume o lugar da lista até uma carga dar certo. Falha no próprio mês
      // mantém as linhas dele (só o alerta).
      setLoadErrorMonth(selectedMonth);
      setEntries([]);
      // As linhas foram descartadas: `entries` não pertence mais a mês nenhum até a próxima carga dar certo.
      entriesMonth.current = '';
    }
    if (budgetResult.status === 'fulfilled') {
      budgetMonth.current = selectedMonth;
      setBudgetState(budgetResult.value);
      setBudgetErrorMonth(null);
    } else if (budgetMonth.current !== selectedMonth) {
      // Orçamento em tela é de outro mês e o do mês selecionado não veio: descarta o antigo e diz
      // que não foi possível atualizar (em vez de mostrar o gasto do mês anterior ou "nenhum").
      setBudgetState(null);
      setBudgetErrorMonth(selectedMonth);
      budgetMonth.current = '';
    }
    if (goalsResult.status === 'fulfilled') setGoals(goalsResult.value);
    if (recurringResult.status === 'fulfilled') setRecurring(recurringResult.value);
    if (projectionResult.status === 'fulfilled') setProjection(projectionResult.value);
    if (transactions.status === 'rejected' && onlineRef.current) {
      Alert.alert('Não foi possível carregar os lançamentos', 'Tente novamente em instantes.');
    }
    setLoading(false);
  }, [authorizedRequest, selectedMonth]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => () => {
    const timers = settlingTimers.current;
    timers.forEach(timer => clearTimeout(timer));
    timers.clear();
    settlingSnapshots.current.clear();
    inFlightRemovals.current.clear();
  }, []);
  useScreenRefresh(load, selectedMonth);
  // A lista é desenhada a partir de `entries` + fila, na ordem de sempre: a linha confirmada
  // continua no lugar como espaço inerte "Removido" até a janela acabar. A remoção que a fila
  // ainda está segurando mantém o lançamento no lugar, com selo, e contando no total.
  // As linhas do servidor só valem para o mês a que pertencem: enquanto o mês selecionado não foi
  // carregado (ou a carga falhou), a lista não desenha `entries` de outro mês; criações locais da
  // fila do próprio mês continuam aparecendo porque vêm de `offline.items`.
  const monthReady = entriesMonth.current === selectedMonth;
  const loadError = loadErrorMonth === selectedMonth;
  const budgetReady = budgetMonth.current === selectedMonth;
  const budgetError = budgetErrorMonth === selectedMonth;
  // Conteúdo do cartão "Orçamento mensal": só o orçamento do próprio mês; erro claro quando a
  // leitura daquele mês falhou; indicador enquanto o mês novo ainda não chegou.
  const budgetSummary = budgetError
    ? `Não foi possível atualizar o orçamento de ${formatMonth(selectedMonth)} agora. Tente novamente em instantes.`
    : !budgetReady
      ? null
      : budget
        ? `${money(budget.totalSpent)} gastos de ${money(budget.totalPlanned)}`
        : 'Nenhum orçamento definido';
  const budgetCategories = budgetReady && budget ? budget.categories : [];
  const rows = useMemo(
    () => buildFinanceRows(monthReady ? entries : [], offline.items, selectedMonth),
    [monthReady, entries, offline.items, selectedMonth],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // O espaço inerte só aparece no mês da própria linha; e trocar de mês encerra na hora o que
  // estiver pendente, porque a lista do outro mês já foi relida do servidor sem o item removido.
  useEffect(() => {
    if (settledMonthRef.current === selectedMonth) return;
    settledMonthRef.current = selectedMonth;
    finishSettledLines();
  }, [selectedMonth]);
  const displayRows = useMemo<FinanceRow[]>(() => {
    const active = rows.map(row => (settlingIds.has(row.id) ? { ...row, item: undefined, badge: undefined, settled: true } : row));
    if (!settlingIds.size) return active;
    // Linhas confirmadas ainda na janela do "Removido": as que estão em `rows` (o servidor ainda
    // devolve o item em `entries`, ou a criação local foi cancelada mas segue na fila até o
    // próximo passo) são desenhadas como espaço inerte no lugar original; as que já sumiram da
    // lista (criação local cancelada, ou reconsulta que não traz mais o item) entram pelo
    // instantâneo salvo na posição original.
    const present = new Set(active.map(row => row.id));
    const missing: Array<{ row: FinanceRow; index: number }> = [];
    settlingIds.forEach(id => {
      if (present.has(id)) return;
      const snapshot = settlingSnapshots.current.get(id);
      if (snapshot) missing.push(snapshot);
    });
    if (!missing.length) return active;
    const next = [...active];
    missing.sort((a, b) => a.index - b.index).forEach(snapshot => next.splice(Math.min(snapshot.index, next.length), 0, snapshot.row));
    return next;
  }, [rows, settlingIds]);
  // O total acompanha o que está ativo: a remoção aguardando/enviando ainda conta; o valor só sai
  // quando a linha vira "Removido". Sem a lista do mês selecionado o total não é conhecido (—).
  const expenseTotal = useMemo(() => sumExpenses(displayRows.filter(row => !row.settled)), [displayRows]);
  const totalKnown = monthReady && !loadError;
  // Remoção que a fila ainda está segurando (sem conexão ou em reenvio): a trava global vale para ela.
  const removalQueued = offline.items.some(item => item.op === 'delete' && (item.status === 'pending' || item.status === 'sending'));
  const busy = removingIds.size > 0 || settlingIds.size > 0 || removalQueued;

  // Avisa uma vez quando uma operação da fila termina em "não sincronizou". O que já estava
  // falhando quando a tela abriu não dispara aviso de novo: fica nas Pendências e no selo.
  // Conflito não vira alerta: abre direto a comparação "neste celular x no servidor".
  useEffect(() => {
    const failed = offline.items.filter(item => item.status === 'failed' && item.errorKind !== 'conflict');
    const conflicts = offline.items.filter(item => isConflictItem(item));
    if (announcedFailures.current === null) {
      if (!offline.items.length) return;
      announcedFailures.current = new Set([...failed, ...conflicts].map(failureKey));
      return;
    }
    for (const item of conflicts) {
      if (announcedFailures.current.has(failureKey(item))) continue;
      announcedFailures.current.add(failureKey(item));
      const conflict = item.conflict!;
      if (!conflictTarget) setConflictTarget({ itemId: item.id, operation: item.op === 'delete' ? 'remove' : 'edit', conflict });
      return;
    }
    const fresh = failed.filter(item => !announcedFailures.current!.has(failureKey(item)));
    if (!fresh.length) return;
    for (const item of fresh) announcedFailures.current.add(failureKey(item));
    const first = fresh[0]!;
    Alert.alert(
      first.op === 'delete' ? 'Não foi possível remover o lançamento' : first.op === 'update' ? 'Não foi possível salvar a alteração' : 'Não foi possível sincronizar o lançamento',
      first.error ?? (first.op === 'delete'
        ? 'A remoção ainda não foi confirmada. Verifique a conexão: o app atualiza a lista sozinho.'
        : 'A operação continua guardada neste aparelho. Verifique a conexão e tente novamente.'),
    );
  }, [offline.items, conflictTarget]);
  // Remoção que ficou "não sincronizou" sem confirmação (resposta perdida): a fila reconsulta o
  // servidor; se o item já não existe lá, a remoção é confirmada e sai da fila. Se continuar
  // existindo, a linha segue com o selo "não sincronizou" e o texto do erro. A tela relê o mês
  // quando uma dessas remoções sai da fila (confirmada como já apagada, ou descartada) para a
  // lista e o total passarem a refletir o servidor.
  const unconfirmedDeleteIds = offline.items
    .filter(item => item.op === 'delete' && item.status === 'failed' && item.errorKind === 'retryable')
    .map(item => item.id)
    .join('|');
  const observedUnconfirmed = useRef(unconfirmedDeleteIds);
  useEffect(() => {
    const before = observedUnconfirmed.current ? observedUnconfirmed.current.split('|') : [];
    const after = unconfirmedDeleteIds ? unconfirmedDeleteIds.split('|') : [];
    observedUnconfirmed.current = unconfirmedDeleteIds;
    if (before.some(id => !after.includes(id))) void load();
  }, [unconfirmedDeleteIds, load]);

  async function resolveConflict(choice: ConflictChoice) {
    if (!conflictTarget) return;
    const target = conflictTarget;
    const result = await offline.resolveConflict(target.itemId, choice);
    if (result === 'failed') {
      const updated = itemsRef.current.find(item => item.id === target.itemId);
      if (updated && isConflictItem(updated)) {
        setConflictTarget({ itemId: updated.id, operation: updated.op === 'delete' ? 'remove' : 'edit', conflict: updated.conflict });
      }
      return;
    }
    setConflictTarget(null);
    void load();
  }

  // Remoção que estava na fila e sumiu sem falhar foi confirmada pelo servidor (ou a criação local
  // foi cancelada): a linha vira o espaço inerte "Removido" no lugar original por 3 s. Roda como
  // layout effect para a linha nunca ficar um quadro ativa de novo entre a saída da fila e o selo.
  useLayoutEffect(() => {
    const previous = trackedDeletes.current;
    const current = new Map<string, { status: OfflineItem['status']; row: FinanceRow; index: number }>();
    for (const item of offline.items) {
      if (item.op !== 'delete') continue;
      const seen = previous.get(item.id);
      const index = seen ? seen.index : rowsRef.current.findIndex(candidate => candidate.key === `server:${item.serverId}`);
      current.set(item.id, { status: item.status, row: seen?.row ?? rowsRef.current[index], index });
    }
    trackedDeletes.current = current;
    for (const [id, seen] of previous) {
      if (current.has(id)) continue;
      // O que falhou e foi descartado (ou resolvido ficando com o servidor) não foi removido.
      if (seen.status !== 'pending' && seen.status !== 'sending') continue;
      if (seen.row) startSettling(seen.row, seen.index);
    }
  }, [offline.items]);

  function startSettling(row: FinanceRow, at?: number) {
    if (settlingTimers.current.has(row.id) || !mounted.current) return;
    // O espaço inerte só aparece no mês da própria linha: se a pessoa já está vendo outro mês, a
    // linha sai na hora daquele mês e nada reflui na lista que está na tela.
    if (row.entry.transactionDate.slice(0, 7) !== selectedMonthRef.current) {
      setEntries(previous => (previous.some(item => item.id === row.id) ? previous.filter(item => item.id !== row.id) : previous));
      return;
    }
    const found = rowsRef.current.findIndex(item => item.key === row.key);
    const index = at !== undefined && at >= 0 ? at : found < 0 ? rowsRef.current.length : found;
    settlingSnapshots.current.set(row.id, {
      row: { ...row, item: undefined, badge: undefined, settled: true },
      index,
      local: row.local,
    });
    settlingTimers.current.set(row.id, setTimeout(() => endSettling(row.id), SETTLE_CONFIRMED_REMOVAL_MS));
    setSettlingIds(previous => new Set(previous).add(row.id));
  }
  function endSettling(id: string) {
    settlingTimers.current.delete(id);
    settlingSnapshots.current.delete(id);
    if (!mounted.current) return;
    setSettlingIds(previous => { if (!previous.has(id)) return previous; const next = new Set(previous); next.delete(id); return next; });
    setEntries(previous => (previous.some(item => item.id === id) ? previous.filter(item => item.id !== id) : previous));
  }
  function finishSettledLines() {
    const timers = settlingTimers.current;
    if (!timers.size) return;
    const ids = new Set(timers.keys());
    timers.forEach(timer => clearTimeout(timer));
    timers.clear();
    settlingSnapshots.current.clear();
    if (!mounted.current) return;
    setEntries(previous => previous.filter(item => !ids.has(item.id)));
    setSettlingIds(new Set());
  }
  async function removeEntry(row: FinanceRow) {
    // Trava global: enquanto qualquer remoção está em andamento (a do toque, a que a fila ainda
    // está segurando ou a linha confirmada que ainda ocupa o lugar como espaço inerte), nenhum
    // "Remover" de nenhum item dispara outra remoção — nem o de uma criação local. O item tocado
    // não sai da lista antes da confirmação, então a lista não reflui e o total não muda antes da hora.
    if (inFlightRemovals.current.size > 0) return;
    if (settlingTimers.current.size > 0) return;
    if (offline.items.some(item => item.op === 'delete' && item.status !== 'failed')) return;
    const { entry, resource } = row;
    const id = row.id;
    inFlightRemovals.current.add(id);
    setRemovingIds(new Set([id]));
    let result: Awaited<ReturnType<typeof offline.removeEntry>> | undefined;
    try {
      result = await offline.removeEntry(
        resource,
        entry.id,
        { description: entry.description, amount: Number(entry.amount), transactionDate: entry.transactionDate },
        isExpense(entry) ? entry.updatedAt : undefined,
      );
    } catch {
      result = undefined;
    } finally {
      inFlightRemovals.current.delete(id);
    }
    if (!mounted.current) return;
    setRemovingIds(previous => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
    // 'done' (servidor confirmou ou 404) e 'cancelled' (criação local cancelada) são confirmações;
    // 'queued' segue na fila e é confirmado quando o item some dela; 'failed' volta para a lista.
    if (result === 'done' || result === 'cancelled') startSettling(row);
  }
  async function saveBudget() { const amount = Number(budgetAmount.replace(/\./g, '').replace(',', '.')); if (!amount || amount < 0) return Alert.alert('Valor inválido', 'Informe um limite maior ou igual a zero.'); setSaving(true); try { await authorizedRequest(token => setBudget(token, budgetCategory, amount, selectedMonth)); setBudgetAmount(''); await load(); } catch { Alert.alert('Não foi possível salvar o orçamento', 'Tente novamente.'); } finally { setSaving(false); } }
  async function saveGoal() { const amount = Number(goalAmount.replace(/\./g, '').replace(',', '.')); if (!goalName.trim() || !amount || amount <= 0) return Alert.alert('Meta incompleta', 'Informe nome e valor da meta.'); setSaving(true); try { const targetDate = `${new Date().getFullYear() + 1}-12-31`; await authorizedRequest(token => createGoal(token, { name: goalName.trim(), targetAmount: amount, currentAmount: 0, targetDate })); setGoalName(''); setGoalAmount(''); await load(); } catch { Alert.alert('Não foi possível criar a meta', 'Tente novamente.'); } finally { setSaving(false); } }
  async function saveRecurring() { const amount = Number(recurringAmount.replace(/\./g, '').replace(',', '.')); if (!recurringDescription.trim() || !amount || amount <= 0) return Alert.alert('Recorrência incompleta', 'Informe descrição e valor.'); setSaving(true); try { await authorizedRequest(token => createRecurring(token, { kind: 'EXPENSE', description: recurringDescription.trim(), amount, category: 'OTHER', frequency: 'MONTHLY', startDate: `${selectedMonth}-01`, endDate: null })); setRecurringDescription(''); setRecurringAmount(''); await load(); } catch { Alert.alert('Não foi possível criar a recorrência', 'Tente novamente.'); } finally { setSaving(false); } }
  async function contribute(goal: FinancialGoal) { const amount = Number(goal.requiredMonthlyContribution); if (!amount || amount <= 0) return Alert.alert('Meta concluída', 'Esta meta não precisa de novo aporte.'); try { await authorizedRequest(token => addContribution(token, goal.id, { amount, contributionDate: localDate(), note: 'Aporte mobile' })); await load(); } catch { Alert.alert('Não foi possível registrar o aporte', 'Tente novamente.'); } }
  async function deleteCategoryBudget(category: string) { try { await authorizedRequest(token => deleteBudget(token, category, selectedMonth)); await load(); } catch { Alert.alert('Não foi possível remover o orçamento', 'Tente novamente.'); } }
  async function removeGoal(goal: FinancialGoal) { try { await authorizedRequest(token => deleteGoal(token, goal.id)); await load(); } catch { Alert.alert('Não foi possível remover a meta', 'Tente novamente.'); } }
  async function toggleRecurring(item: RecurringTransaction) { try { await authorizedRequest(token => updateRecurring(token, item.id, { description: item.description, amount: Number(item.amount), category: item.category, endDate: item.endDate, active: !item.active })); await load(); } catch { Alert.alert('Não foi possível atualizar a recorrência', 'Tente novamente.'); } }
  async function removeRecurring(item: RecurringTransaction) { try { await authorizedRequest(token => deleteRecurring(token, item.id)); await load(); } catch { Alert.alert('Não foi possível remover a recorrência', 'Tente novamente.'); } }

  return <Screen refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={colors.primary} />}>
    <Brand /><View><Text style={[s.title, { color: colors.text }]}>Planejamento</Text><Text style={[s.muted, { color: colors.textMuted }]}>Orçamento, metas e futuro financeiro em um só lugar.</Text></View>
    {offline.items.length > 0 ? <View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text style={[s.pendingHeading, { color: colors.text }]}>Pendências ({offline.items.length})</Text>
      <Text style={[s.muted, { color: colors.textMuted }]}>{offline.online ? 'Estes lançamentos serão enviados ao servidor em instantes.' : 'Sem conexão com o servidor. Estes lançamentos estão guardados neste aparelho e serão enviados quando a rede voltar.'}</Text>
      {offline.items.map(item => { const failed = item.status === 'failed'; const conflicted = isConflictItem(item); return <View key={item.id} style={[s.pendingItem, { borderTopColor: colors.border }]}>
        <View style={s.pendingTop}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{pendingTitle(item)}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{pendingSubtitle(item, money)}</Text></View><View style={[s.badge, { borderColor: failed ? colors.danger : colors.border, backgroundColor: failed ? colors.surfaceMuted : colors.primarySoft }]}><Text style={[s.badgeText, { color: failed ? colors.danger : colors.primary }]}>{conflicted ? 'conflito' : offlineStatusLabel[item.status]}</Text></View></View>
        {failed && item.error ? <Text style={[s.pendingError, { color: colors.danger }]}>{item.error}</Text> : null}
        {conflicted ? <View style={s.pendingActions}><Pressable accessibilityRole="button" accessibilityLabel={`Resolver conflito: ${pendingTitle(item)}`} onPress={() => setConflictTarget({ itemId: item.id, operation: item.op === 'delete' ? 'remove' : 'edit', conflict: item.conflict! })} style={[s.pendingButton, { backgroundColor: colors.primary }]}><Text style={[s.pendingButtonText, { color: colors.onPrimary }]}>Resolver conflito</Text></Pressable></View> : failed ? <View style={s.pendingActions}><Pressable accessibilityRole="button" accessibilityLabel={`Tentar de novo: ${pendingTitle(item)}`} onPress={() => void offline.retry(item.id)} style={[s.pendingButton, { backgroundColor: colors.primary }]}><Text style={[s.pendingButtonText, { color: colors.onPrimary }]}>Tentar de novo</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={`Descartar: ${pendingTitle(item)}`} onPress={() => setDiscardTarget(item)} style={[s.pendingButton, { borderColor: colors.borderStrong, backgroundColor: colors.surface }]}><Text style={[s.pendingButtonText, { color: colors.text }]}>Descartar</Text></Pressable></View> : null}
      </View>; })}
    </View> : null}
    <View style={[s.hero, { backgroundColor: colors.primary }]}><Text style={[s.heroLabel, { color: colors.onPrimary }]}>Despesas registradas no mês</Text><Text style={[s.heroValue, { color: colors.onPrimary }]}>{totalKnown ? money(expenseTotal) : '—'}</Text><View style={s.monthRow}><Pressable onPress={() => setSelectedMonth(shiftMonth(selectedMonth, -1))}><Text style={[s.monthButton, { color: colors.onPrimary }]}>‹</Text></Pressable><Text style={[s.monthLabel, { color: colors.onPrimary }]}>{formatMonth(selectedMonth)}</Text><Pressable onPress={() => setSelectedMonth(shiftMonth(selectedMonth, 1))}><Text style={[s.monthButton, { color: colors.onPrimary }]}>›</Text></Pressable></View></View>
    <Pressable accessibilityRole="button" onPress={() => router.push('/import-pdf')} style={[s.cta, { backgroundColor: colors.primarySoft }]}><Text style={[s.ctaText, { color: colors.text }]}>Importar PDF</Text></Pressable>
    <SectionTitle title="Lançamentos do mês" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{loadError ? <View style={s.loadError}><Text accessibilityRole="alert" style={[s.name, { color: colors.text }]}>Não foi possível carregar os lançamentos</Text><Text style={[s.muted, { color: colors.textMuted }]}>A lista e o total de {formatMonth(selectedMonth)} não puderam ser atualizados agora. Verifique a conexão e tente de novo.</Text><Pressable accessibilityRole="button" accessibilityLabel="Tentar carregar os lançamentos de novo" onPress={() => { setLoading(true); void load(); }} style={[s.pendingButton, { borderColor: colors.borderStrong, backgroundColor: colors.primary }]}><Text style={[s.pendingButtonText, { color: colors.onPrimary }]}>Tentar de novo</Text></Pressable></View> : displayRows.length ? displayRows.map(row => { const entry = row.entry; const expense = row.resource === 'expense'; const settled = row.settled === true; const failed = !settled && row.badge?.status === 'failed'; const tapped = !settled && removingIds.has(row.id); const badge = tapped ? { status: 'sending' as const, label: 'Removendo…' } : row.badge; const dimmed = tapped || (row.item?.op === 'delete' && row.item.status === 'sending'); if (settled) return <View key={row.key} style={[s.budgetRow, s.settledRow]}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.textMuted }]}>{entry.description}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{isoDateToBr(entry.transactionDate)}{expense ? ` · ${categoryLabel((entry as Expense).category)}` : ' · Receita'}</Text><View style={[s.badge, s.badgeInline, { borderColor: colors.border, backgroundColor: colors.surfaceMuted }]}><Text style={[s.badgeText, { color: colors.textMuted }]}>Removido</Text></View></View><Text style={[s.amount, { color: colors.textMuted }]}>{expense ? '− ' : '+ '}{money(entry.amount)}</Text></View>; const canEdit = !failed && !row.conflict && (row.local ? row.item?.op === 'create' && row.item.status !== 'sending' : !row.item || (row.item.op === 'update' && row.item.status !== 'sending')); const canRemove = !failed && !row.conflict && row.item?.op !== 'delete' && !(row.local && row.item?.status === 'sending'); return <View key={row.key} style={s.budgetRow}><View style={{ flex: 1 }}><Text style={[s.name, { color: dimmed ? colors.textMuted : colors.text }]}>{entry.description}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{isoDateToBr(entry.transactionDate)}{expense ? ` · ${categoryLabel((entry as Expense).category)}` : ' · Receita'}</Text>{badge ? <View style={[s.badge, s.badgeInline, { borderColor: failed ? colors.danger : colors.border, backgroundColor: failed ? colors.surfaceMuted : colors.primarySoft }]}><Text style={[s.badgeText, { color: failed ? colors.danger : colors.primary }]}>{badge.label}</Text></View> : null}</View><Text style={[s.amount, { color: dimmed ? colors.textMuted : expense ? colors.danger : colors.positive }]}>{expense ? '− ' : '+ '}{money(entry.amount)}</Text>{canEdit ? <Pressable accessibilityRole="button" accessibilityLabel={`Editar ${entry.description}`} onPress={() => router.push({ pathname: '/transaction-edit', params: { id: entry.id, kind: expense ? 'expense' : 'income' } })}><Text style={[s.link, { color: colors.primary }]}>Editar</Text></Pressable> : null}{canRemove ? <Pressable accessibilityRole="button" accessibilityLabel={tapped ? `Removendo ${entry.description}` : `Remover ${entry.description}`} accessibilityState={{ disabled: busy }} disabled={busy} hitSlop={8} onPress={() => void removeEntry(row)}><Text style={[s.remove, { color: tapped ? colors.textMuted : colors.danger }, busy && s.removeDisabled]}>Remover</Text></Pressable> : null}</View>; }) : monthReady ? <Text style={[s.muted, { color: colors.textMuted }]}>Nenhum lançamento neste mês.</Text> : <ActivityIndicator color={colors.primary} />}</View>

    <SectionTitle title="Orçamento mensal" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}><Text style={[s.summary, { color: colors.text }]}>{budgetSummary ?? 'Carregando orçamento do mês…'}</Text>{budgetCategories.map(item => <View key={item.category} style={s.budgetRow}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{item.name}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{money(item.spent)} / {money(item.planned)}</Text></View><Text style={[s.percent, { color: Number(item.usagePercentage) >= 100 ? colors.danger : colors.primary }]}>{Math.round(Number(item.usagePercentage))}%</Text><Pressable onPress={() => void deleteCategoryBudget(item.category)}><Text style={[s.remove, { color: colors.danger }]}>Remover</Text></Pressable></View>)}<Text style={[s.label, { color: colors.textMuted }]}>Definir limite por categoria</Text><View style={s.inline}>{<SelectChips values={categories} selected={budgetCategory} onSelect={setBudgetCategory} colors={colors} />}<TextInput value={budgetAmount} onChangeText={setBudgetAmount} keyboardType="decimal-pad" placeholder="0,00" placeholderTextColor={colors.textMuted} style={[s.smallInput, { color: colors.text, borderColor: colors.border }]} /></View><Button label="Salvar orçamento" onPress={() => void saveBudget()} colors={colors} disabled={saving} /></View>
    <SectionTitle title="Metas financeiras" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{goals.map(goal => <View key={goal.id} style={s.goal}><View style={s.inline}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{goal.name}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{money(goal.currentAmount)} de {money(goal.targetAmount)} · {Math.round(Number(goal.progressPercentage))}%</Text></View><Pressable onPress={() => void contribute(goal)}><Text style={[s.link, { color: colors.primary }]}>Aportar</Text></Pressable><Pressable onPress={() => void removeGoal(goal)}><Text style={[s.remove, { color: colors.danger }]}>Remover</Text></Pressable></View><View style={[s.progress, { backgroundColor: colors.surfaceMuted }]}><View style={[s.progressFill, { backgroundColor: colors.primary, width: `${Math.min(100, Number(goal.progressPercentage))}%` }]} /></View></View>)}<Field placeholder="Nome da meta" value={goalName} onChangeText={setGoalName} colors={colors} /><Field placeholder="Valor alvo" value={goalAmount} onChangeText={setGoalAmount} keyboardType="decimal-pad" colors={colors} /><Button label="Criar meta" onPress={() => void saveGoal()} colors={colors} disabled={saving} /></View>
    <SectionTitle title="Recorrências" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{recurring.map(item => <View key={item.id} style={s.budgetRow}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{item.description}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{money(item.amount)} · {item.frequency === 'MONTHLY' ? 'Mensal' : item.frequency}</Text></View><Text style={[s.status, { color: item.active ? colors.positive : colors.textMuted }]}>{item.active ? 'Ativa' : 'Pausada'}</Text><Pressable onPress={() => void toggleRecurring(item)}><Text style={[s.link, { color: colors.primary }]}>{item.active ? 'Pausar' : 'Ativar'}</Text></Pressable><Pressable onPress={() => void removeRecurring(item)}><Text style={[s.remove, { color: colors.danger }]}>Remover</Text></Pressable></View>)}<Field placeholder="Descrição da recorrência" value={recurringDescription} onChangeText={setRecurringDescription} colors={colors} /><Field placeholder="Valor mensal" value={recurringAmount} onChangeText={setRecurringAmount} keyboardType="decimal-pad" colors={colors} /><Button label="Criar recorrência mensal" onPress={() => void saveRecurring()} colors={colors} disabled={saving} /></View>
    <SectionTitle title="Projeção de caixa" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{projection ? <><Text style={[s.summary, { color: colors.text }]}>Saldo projetado: {money(projection.projectedCumulativeBalance)}</Text>{projection.items.slice(0, 6).map(item => <View key={item.referenceMonth} style={s.budgetRow}><Text style={[s.name, { color: colors.text }]}>{formatMonth(item.referenceMonth)}</Text><Text style={[s.muted, { color: Number(item.projectedNet) >= 0 ? colors.positive : colors.danger }]}>{money(item.projectedNet)}</Text></View>)}</> : <ActivityIndicator color={colors.primary} />}</View>
    <Pressable onPress={() => router.push('/create')} style={[s.cta, { backgroundColor: colors.primary }]}><Text style={s.ctaText}>+ Adicionar lançamento</Text></Pressable>
    <ConfirmDialog
      visible={discardTarget !== null}
      title={discardTarget?.op === 'create' ? 'Descartar lançamento?' : discardTarget?.op === 'update' ? 'Descartar alteração?' : 'Descartar remoção?'}
      message={discardTarget?.op === 'create'
        ? 'Ele ainda não foi enviado ao servidor e será apagado deste aparelho.'
        : discardTarget?.op === 'update'
          ? 'A versão do servidor continua valendo e a alteração feita neste celular será perdida.'
          : discardTarget?.errorKind === 'retryable'
            // Remoção sem resposta: o servidor pode ter apagado ou não; não dá para afirmar que o item continua lá.
            ? 'A remoção deixa de ser tentada. Se o lançamento ainda existir no servidor, ele continua na sua lista.'
            : 'O lançamento continua na sua lista e não será removido.'}
      confirmLabel="Descartar"
      cancelLabel="Voltar"
      onConfirm={() => { const target = discardTarget; setDiscardTarget(null); if (target) void offline.discard(target.id); }}
      onCancel={() => setDiscardTarget(null)}
    />
    <ConflictDialog
      visible={conflictTarget !== null}
      operation={conflictTarget?.operation ?? 'edit'}
      conflict={conflictTarget?.conflict ?? null}
      onChoose={resolveConflict}
      onClose={() => setConflictTarget(null)}
    />
  </Screen>;
}
function SectionTitle({ title, colors }: { title: string; colors: typeof palette.light }) { return <Text style={[s.section, { color: colors.text }]}>{title}</Text>; }
function Field({ colors, ...props }: { colors: typeof palette.light } & React.ComponentProps<typeof TextInput>) { return <TextInput {...props} placeholderTextColor={colors.textMuted} style={[s.input, { color: colors.text, borderColor: colors.border }]} />; }
function Button({ label, onPress, colors, disabled }: { label: string; onPress: () => void; colors: typeof palette.light; disabled: boolean }) { return <Pressable disabled={disabled} onPress={onPress} style={[s.button, { backgroundColor: colors.primary }, disabled && s.disabled]}>{disabled ? <ActivityIndicator color="#fff" /> : <Text style={s.buttonText}>{label}</Text>}</Pressable>; }
function SelectChips({ values, selected, onSelect, colors }: { values: string[]; selected: string; onSelect: (value: string) => void; colors: typeof palette.light }) { return <View style={s.chips}>{values.map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={categoryLabel(value)} accessibilityState={{ selected: value === selected }} onPress={() => onSelect(value)} style={[s.chip, { backgroundColor: value === selected ? colors.primary : colors.primarySoft }]}><Text style={{ color: value === selected ? '#fff' : colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>{categoryLabel(value)}</Text></Pressable>)}</View>; }
const s = StyleSheet.create({ title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 }, hero: { borderRadius: radius.card, padding: 20, gap: 7 }, heroLabel: { fontFamily: 'Inter_500Medium', fontSize: 13 }, heroValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 29 }, monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, monthButton: { fontFamily: 'Inter_800ExtraBold', fontSize: 25, paddingHorizontal: 12 }, monthLabel: { fontFamily: 'Inter_700Bold', fontSize: 14, textTransform: 'capitalize' }, section: { fontFamily: 'Inter_700Bold', fontSize: 19, marginTop: 4 }, card: { borderWidth: 1, borderRadius: radius.component, padding: 16, gap: 13 }, label: { fontFamily: 'Inter_700Bold', fontSize: 13 }, summary: { fontFamily: 'Inter_700Bold', fontSize: 16 }, budgetRow: { flexDirection: 'row', alignItems: 'center', gap: 10 }, name: { fontFamily: 'Inter_700Bold', fontSize: 14 }, amount: { fontFamily: 'Inter_700Bold', fontSize: 13 }, percent: { fontFamily: 'Inter_800ExtraBold', fontSize: 14 }, status: { fontFamily: 'Inter_700Bold', fontSize: 12 }, inline: { flexDirection: 'row', alignItems: 'center', gap: 8 }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, flex: 1 }, chip: { paddingHorizontal: 8, paddingVertical: 7, borderRadius: radius.pill }, smallInput: { width: 76, minHeight: 40, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 8, fontSize: 13 }, input: { minHeight: 46, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 12, fontFamily: 'Inter_400Regular', fontSize: 14 }, button: { minHeight: 46, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' }, buttonText: { color: '#fff', fontFamily: 'Inter_700Bold' }, disabled: { opacity: .6 }, goal: { gap: 9 }, link: { fontFamily: 'Inter_700Bold', fontSize: 12 }, remove: { fontFamily: 'Inter_700Bold', fontSize: 11 }, removeDisabled: { opacity: .35 }, settledRow: { opacity: .5 }, loadError: { gap: 10, alignItems: 'flex-start' }, badge: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4 }, badgeInline: { alignSelf: 'flex-start', marginTop: 4 }, badgeText: { fontFamily: 'Inter_700Bold', fontSize: 11 }, progress: { height: 7, borderRadius: 99, overflow: 'hidden' }, progressFill: { height: 7, borderRadius: 99 }, cta: { borderRadius: radius.control, minHeight: 50, alignItems: 'center', justifyContent: 'center' }, ctaText: { fontFamily: 'Inter_700Bold', color: '#fff' }, pendingHeading: { fontFamily: 'Inter_700Bold', fontSize: 16 }, pendingItem: { borderTopWidth: 1, paddingTop: 12, gap: 8 }, pendingTop: { flexDirection: 'row', alignItems: 'center', gap: 10 }, pendingError: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 }, pendingActions: { flexDirection: 'row', gap: 8 }, pendingButton: { flex: 1, minHeight: 42, borderRadius: radius.control, borderWidth: 1, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 }, pendingButtonText: { fontFamily: 'Inter_700Bold', fontSize: 13 } });
