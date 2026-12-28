import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';

import { Brand } from '@/components/Brand';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ConflictDialog } from '@/components/ConflictDialog';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { useDiscreetNotice } from '@/components/DiscreetNotice';
import { addContribution, createGoal, createRecurring, deleteBudget, deleteExpense, deleteGoal, deleteIncome, deleteRecurring, getBudget, getCashFlowProjection, getGoals, getRecurring, getTransactions, isExpense, setBudget, updateRecurring, type CashFlowProjection, type Expense, type FinancialGoal, type Income, type MonthlyBudget, type RecurringTransaction } from '@/core/api/finance-api';
import { useAuth } from '@/core/auth/auth-context';
import { formatMonth, localDate, localMonth, shiftMonth } from '@/core/finance/month';
import { money } from '@/core/finance/money';
import { isoDateToBr } from '@/core/finance/date-input';
import { categoryLabel } from '@/core/finance/labels';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { connectionState, evaluatePendingCard, type PendingCardEvaluation, type PendingCardState } from '@/core/offline/pendencias';
import type { ConflictChoice, OfflineConflict, OfflineItem } from '@/core/offline/types';
import { buildFinanceRows, isConflictItem, offlineStatusLabel, pendingCardSubtitle, pendingSubtitle, pendingTitle, sumExpenses, type FinanceRow } from '@/core/offline/view';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

const categories = ['FOOD', 'TRANSPORT', 'RENT', 'LEISURE', 'HEALTH', 'OTHER'];
/** Identifica uma falha nova do mesmo item (o contador sobe a cada nova rodada que falha). */
const failureKey = (item: OfflineItem) => `${item.id}:${item.attempts}`;
/**
 * Chave de conteúdo de um lançamento: a mesma forma para a versão local e para a do servidor, que
 * não partilham identificador. Usada só para reconhecer, na resposta do mês, a linha que uma
 * criação/edição em espera já representa.
 */
const entryKey = (resource: string, entry: { description: string; amount: number | string; transactionDate: string; category?: string }) =>
  `${resource}|${entry.description}|${Number(entry.amount)}|${entry.transactionDate}|${entry.category ?? ''}`;
type ConflictTarget = { itemId: string; operation: 'edit' | 'remove'; conflict: OfflineConflict };
/**
 * Janela da guarda de herdeiro do "Remover". Quando uma linha sai, a linha que subiu para o lugar
 * dela (a seguinte na ordem da lista, identificada pelo id) é a única que pode receber, por um
 * instante, um toque que já estava a caminho: o "toque fantasma" (um duplo toque, ou o dedo que
 * descia quando a linha saiu). Só é absorvido o toque que chega à herdeira dentro desta janela
 * curta, e UMA vez: a tela mostra-o num aviso discreto no rodapé e a guarda cai ali mesmo; o toque
 * seguinte, se o utilizador insistir, remove a herdeira. Fora da janela qualquer toque é aceite na
 * hora. A guarda é por identidade, nunca por coordenada: qualquer outra linha sai sempre na hora,
 * mesmo que a geometria se sobreponha. A janela não decide se a sequência avança: num ritmo
 * deliberado (mais lento do que um toque fantasma, ~0,4–1 s) nada é absorvido e cada toque remove
 * a sua linha; mesmo num ritmo mais rápido, o toque absorvido é anunciado e o seguinte remove.
 * Nunca há rearme, nem absorção em silêncio, nem absorção da mesma herdeira duas vezes.
 * Nenhum botão muda de aparência, rótulo, cor ou estado.
 */
const HEIR_GUARD_MS = 300;

/**
 * B2 — na sessão local (aberta sem internet com os dados guardados) o que não entra na fila de
 * lançamentos precisa da rede. Orçamento, metas e recorrências ficam desligados e dizem por quê,
 * em vez de deixar o pedido falhar com uma mensagem que culpa o servidor.
 */
export const READ_ONLY_BUDGET_TEXT = 'Sem internet: salvar ou remover orçamento precisa da rede para isto.';
export const READ_ONLY_GOALS_TEXT = 'Sem internet: criar meta ou aportar precisa da rede para isto.';
export const READ_ONLY_RECURRING_TEXT = 'Sem internet: criar, pausar ou remover recorrência precisa da rede para isto.';
export const NETWORK_ONLY_TITLE = 'Sem internet';

export default function Finances() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest } = useAuth();
  const offline = useOffline();
  // B2: sessão local (só leitura para o que não é da fila). Fora dela, vale o comportamento de sempre.
  const localOnly = useLocalData().stale;
  const onlineRef = useRef(offline.online);
  onlineRef.current = offline.online;
  const [selectedMonth, setSelectedMonth] = useState(() => localMonth());
  const [entries, setEntries] = useState<Array<Income | Expense>>([]);
  const [budget, setBudgetState] = useState<MonthlyBudget | null>(null);
  // O orçamento carregado é do mês em `budgetMonth`; se a leitura do mês selecionado falhar, o
  // cartão não reaproveita o número do mês anterior (nem some como se não houvesse orçamento).
  // O erro é guardado com o mês a que se refere. Começa vazio: até a primeira leitura chegar o
  // mês ainda não está pronto (nada de "Nenhum orçamento definido" antes de perguntar ao servidor).
  const budgetMonth = useRef('');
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
  // com o mês a que se refere. Começa vazio: enquanto a primeira leitura não chega, o mês não
  // está pronto (indicador de carga e total "—", nunca R$ 0,00 nem "Nenhum lançamento").
  const [loadErrorMonth, setLoadErrorMonth] = useState<string | null>(null);
  const entriesMonth = useRef('');
  const [saving, setSaving] = useState(false);
  // Saída otimista: ids que saíram da lista e do total no toque e ainda não voltaram. O envio
  // é o de sempre (offline.removeEntry -> fila -> DELETE); o estado existe só para o render.
  // Também é a proteção POR ITEM do "Remover": o ref muda de forma síncrona no toque aceito e
  // guarda o id até a remoção terminar (confirmada ou devolvida). Toque repetido no MESMO item
  // (dois toques no mesmo quadro, handler reaproveitado, retoque na linha que está saindo) é
  // absorvido em silêncio. Toque no "Remover" de outra linha é aceito na hora, mesmo com o envio
  // anterior ainda em voo; só a herdeira (a linha que subiu para o lugar de uma removida há
  // pouco) tem a guarda de herdeiro abaixo.
  const [optimisticIds, setOptimisticIds] = useState<ReadonlySet<string>>(() => new Set());
  const optimisticRef = useRef<ReadonlySet<string>>(new Set());
  // Acompanhamento da fila: remoções que a fila assumiu ("queued"), remoções otimistas já
  // vistas como pending/sending e todo delete vivo (pending/sending) visto na fila.
  const queuedOptimisticRef = useRef(new Set<string>());
  const seenOptimisticAliveRef = useRef(new Set<string>());
  const aliveDeletesRef = useRef(new Set<string>());
  const announcedFailures = useRef<Set<string> | null>(null);
  // Remoções já confirmadas nesta visita à tela: o item não existe mais, e um handler que ainda
  // aponte para ele (toque no mesmo quadro ou resquício da rajada) não dispara um segundo DELETE.
  // Se a remoção falhar, o id não entra aqui (o item volta e pode ser removido de novo).
  const confirmedRemovalsRef = useRef(new Set<string>());
  // Guarda de herdeiro, por identidade: mapa id da linha que subiu -> { fromId: linha removida que
  // a fez subir, until }. Só ref: invisível e sem estado no render.
  const heirGuardsRef = useRef(new Map<string, { fromId: string; until: number }>());
  const [discardTarget, setDiscardTarget] = useState<OfflineItem | null>(null);
  // UX-002: linhas que a fila já confirmou (criação ou edição) e que seguem visíveis sem selo até a
  // releitura do mês trazer a versão do servidor. Sem isso a linha some (ou volta ao conteúdo
  // antigo) no instante em que o item sai da fila, e o total pisca antes de a resposta chegar.
  // O mapa vive num ref e é atualizado no próprio render (derivado de `offline.items`): a linha
  // confirmada troca de "na fila" para "em espera de leitura" no mesmo quadro, sem um commit
  // intermediário em que ela desapareça.
  const handoffRef = useRef(new Map<string, { item: OfflineItem; seq: number }>());
  // Contador de leituras do mês: uma linha em espera só sai quando uma leitura começada DEPOIS da
  // confirmação responder (comparação por sequência, não por relógio).
  const loadSeqRef = useRef(0);
  // Criações/edições já vistas na fila (último estado conhecido). Serve para reconhecer o instante
  // em que uma delas sai da fila porque foi confirmada, sem que a lista do servidor tenha chegado.
  const trackedSyncRef = useRef(new Map<string, OfflineItem>());
  // Itens que o utilizador mandou sair de propósito (Descartar, conflito resolvido pelo servidor,
  // criação local removida): sair da fila não deve deixar linha em espera na lista.
  const suppressedHandoffRef = useRef(new Set<string>());
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  const discreetNotice = useDiscreetNotice();
  const [conflictTarget, setConflictTarget] = useState<ConflictTarget | null>(null);
  const itemsRef = useRef(offline.items);
  itemsRef.current = offline.items;
  const mounted = useRef(true);
  const loadRequestId = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current;
    // Leitura começada agora: só ela pode substituir as linhas em espera de confirmações
    // anteriores. Uma resposta que já estava em voo quando a fila confirmou é velha e não as toca.
    const startedSeq = ++loadSeqRef.current;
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
      // A cópia local do servidor é substituída pela resposta (o otimismo dos toques é à parte, no render).
      entriesMonth.current = selectedMonth;
      // Se o servidor voltou a devolver um item já confirmado como removido, ele volta a ser removível.
      for (const item of transactions.value) confirmedRemovalsRef.current.delete(item.id);
      // Uma linha em espera só fica se a confirmação dela chegou DEPOIS de esta leitura começar
      // (a resposta pode ou não trazer o lançamento; nesse caso a linha em espera é a única cópia)
      // E a resposta ainda NÃO traz a versão do servidor. Se a confirmação é anterior à leitura, a
      // resposta já a inclui; e se, mesmo posterior, a resposta já trouxer o lançamento (o POST
      // chegou ao servidor antes do GET), deixá-la seria contar duas vezes. A correspondência é
      // pelo conteúdo (mesmo tipo, descrição, valor, data e categoria), porque a resposta do
      // servidor não conhece o id local. Empate de conteúdo com outro lançamento do mesmo mês
      // resolve a favor de sair: a versão do servidor já está na lista e a linha em espera não é
      // necessária para nada.
      const serverKeys = new Set(transactions.value.map(entry => entryKey(isExpense(entry) ? 'expense' : 'income', entry)));
      for (const [id, entry] of [...handoffRef.current]) {
        const local = entry.item;
        // Só criações e edições entram em espera; a remoção não tem `payload`.
        const content = local.op === 'delete' ? null : local.payload;
        if (entry.seq < startedSeq || (content && serverKeys.has(entryKey(local.resource, content)))) handoffRef.current.delete(id);
      }
      suppressedHandoffRef.current.clear();
      setEntries(transactions.value);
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
      showNotice('Não foi possível carregar os lançamentos', 'Tente novamente em instantes.');
    }
    setLoading(false);
  }, [authorizedRequest, selectedMonth, showNotice]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Trocar de mês é uma ação deliberada fora da lista: a herdeira protegida no mês anterior não
  // vale para o mês novo, onde aquela posição é de outro lançamento, de outra lista.
  useEffect(() => { heirGuardsRef.current.clear(); }, [selectedMonth]);
  useScreenRefresh(load, selectedMonth);
  // As linhas do mês vêm de `entries` + fila: remoção pendente/enviando já não desenha a linha
  // (ela só vive em Pendências); a que falhou volta com o selo. As linhas do servidor só valem
  // para o mês a que pertencem; criações locais do mês continuam vindo de `offline.items`.
  const monthReady = entriesMonth.current === selectedMonth;
  const loadError = loadErrorMonth === selectedMonth;
  const budgetReady = budgetMonth.current === selectedMonth;
  const budgetError = budgetErrorMonth === selectedMonth;
  // Conteúdo do cartão "Orçamento mensal": só o orçamento do próprio mês; erro claro quando a
  // leitura daquele mês falhou; indicador enquanto o mês novo ainda não chegou.
  const budgetSummary = budgetError
    ? localOnly
      // B2: na sessão local outro mês não tem cópia guardada; dizer a verdade, sem culpar o servidor.
      ? `Sem internet: o orçamento de ${formatMonth(selectedMonth)} não está guardado neste aparelho.`
      : `Não foi possível atualizar o orçamento de ${formatMonth(selectedMonth)} agora. Tente novamente em instantes.`
    : !budgetReady
      ? null
      : budget
        ? `${money(budget.totalSpent)} gastos de ${money(budget.totalPlanned)}`
        : 'Nenhum orçamento definido';
  const budgetCategories = budgetReady && budget ? budget.categories : [];
  // UX-002 (drenagem): derivação síncrona no render, sem efeito nem commit intermediário. Um item
  // de criação/edição visto a ser enviado que sai da fila sem ter falhado e sem o utilizador o ter
  // mandado embora foi confirmado: a linha fica em espera (sem selo, contada uma única vez) até uma
  // leitura do mês começada depois da confirmação trazer a versão do servidor.
  const queueSync = new Map<string, OfflineItem>();
  for (const item of offline.items) if (item.op === 'create' || item.op === 'update') queueSync.set(item.id, item);
  for (const [id, item] of queueSync) {
    trackedSyncRef.current.set(id, item);
    // Voltou à fila (ex.: "Tentar de novo" depois de uma falha): a supressão antiga já não vale.
    suppressedHandoffRef.current.delete(id);
  }
  for (const id of [...handoffRef.current.keys()]) if (queueSync.has(id)) handoffRef.current.delete(id);
  for (const [id, item] of [...trackedSyncRef.current]) {
    if (queueSync.has(id) || handoffRef.current.has(id)) continue;
    if (item.status !== 'pending' && item.status !== 'sending') { trackedSyncRef.current.delete(id); continue; }
    if (suppressedHandoffRef.current.has(id)) { trackedSyncRef.current.delete(id); continue; }
    handoffRef.current.set(id, { item, seq: loadSeqRef.current });
    trackedSyncRef.current.delete(id);
  }
  const handoffItems: OfflineItem[] = [];
  const handoffRowIds = new Set<string>();
  for (const { item } of handoffRef.current.values()) {
    handoffItems.push({ ...item, status: 'sending' });
    handoffRowIds.add(item.op === 'create' ? item.id : item.serverId);
  }
  const rows = buildFinanceRows(monthReady ? entries : [], [...handoffItems, ...offline.items], selectedMonth)
    .map(row => (handoffRowIds.has(row.id) ? { ...row, badge: undefined } : row));
  // Lista visível: as linhas do mês menos as que saíram em otimismo no toque (e só voltam se o
  // envio falhar). Sem selo "Removendo…", sem linha "Removido", sem espaço reservado e sem
  // disabled/opacity em nenhum botão.
  const displayRows: FinanceRow[] = rows.filter(row => !optimisticIds.has(row.id));
  // Última lista visível para o handler do "Remover": a herdeira de uma remoção é a linha logo
  // abaixo na ordem actual da lista (mesmo que o handler venha de um render anterior).
  const visibleRowsRef = useRef(displayRows);
  visibleRowsRef.current = displayRows;
  // O total acompanha exatamente o que está visível: cai no toque pelo valor da linha e é
  // restaurado se a remoção falhar.
  const expenseTotal = sumExpenses(displayRows);
  const totalKnown = monthReady && !loadError;
  // UX-006 — o cartão de Pendências só aparece quando há algo que o utilizador precise de ver:
  // falta de rede, falha, conflito ou espera de nova tentativa (na hora) e envio online que passa
  // do limite declarado (PENDING_CARD_DELAY_MS). O relógio é reavaliado no prazo devolvido pelo
  // módulo puro, sem intervalo a correr. O motivo "sem rede" só vale depois de uma verificação real
  // falhada (`offline.offline`): no arranque, antes de perguntar ao servidor, o estado é
  // "a verificar" e um envio saudável não faz o cartão piscar.
  const [pendingTick, setPendingTick] = useState(0);
  const pendingCardStateRef = useRef<PendingCardState>({});
  const pendingCard: PendingCardEvaluation = evaluatePendingCard(pendingCardStateRef.current, offline.items, connectionState(offline.online, offline.offline), Date.now());
  pendingCardStateRef.current = pendingCard.state;
  const pendingVisible = pendingCard.visible;
  useEffect(() => {
    if (pendingCard.nextDeadline === null) return;
    const timer = setTimeout(() => setPendingTick(tick => tick + 1), Math.max(0, pendingCard.nextDeadline - Date.now()));
    return () => clearTimeout(timer);
  }, [pendingCard.nextDeadline, pendingTick]);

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
    // O aviso nomeia o lançamento quando a falha é de remoção (o texto fixo da fila não traz o nome).
    const reason = first.error ?? (first.op === 'delete'
      ? 'A remoção ainda não foi confirmada. Verifique a conexão: o app atualiza a lista sozinho.'
      : 'A operação continua guardada neste aparelho. Verifique a conexão e tente novamente.');
    showNotice(
      first.op === 'delete' ? 'Não foi possível remover o lançamento' : first.op === 'update' ? 'Não foi possível salvar a alteração' : 'Não foi possível sincronizar o lançamento',
      first.op === 'delete' ? `${first.summary.description}: ${reason}` : reason,
    );
  }, [offline.items, conflictTarget, showNotice]);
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
    // Escolhas que tiram o item da fila sem o enviar (fica a versão do servidor, ou a do celular
    // vira outro lançamento) não deixam linha em espera: o conteúdo em tela volta a ser o do
    // servidor, que a releitura logo abaixo confirma.
    if (choice.type !== 'use-local') suppressedHandoffRef.current.add(target.itemId);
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

  function applyOptimistic(next: Set<string>) {
    optimisticRef.current = next;
    setOptimisticIds(next);
  }
  function forgetOptimistic(id: string) {
    queuedOptimisticRef.current.delete(id);
    seenOptimisticAliveRef.current.delete(id);
    if (!optimisticRef.current.has(id)) return;
    const next = new Set(optimisticRef.current);
    next.delete(id);
    applyOptimistic(next);
  }
  /** Remoção confirmada (servidor, 404 ou criação local cancelada): a linha sai também da cópia local do servidor. */
  function finishConfirmed(id: string) {
    aliveDeletesRef.current.delete(id);
    confirmedRemovalsRef.current.add(id);
    setEntries(previous => (previous.some(item => item.id === id) ? previous.filter(item => item.id !== id) : previous));
    forgetOptimistic(id);
  }
  // Vigia da fila: remoção que a fila confirmou (o delete some) tira a linha da cópia local do
  // servidor; remoção que falhou (servidor recusou, sem resposta ou conflito) devolve a linha. A
  // posição original vem da própria origem (`entries` na ordem do servidor; criação local na do
  // view), então o item reaparece exatamente onde estava.
  useEffect(() => {
    const deletes = new Map<string, OfflineItem & { op: 'delete' }>();
    for (const item of offline.items) if (item.op === 'delete') deletes.set(item.serverId, item);
    const confirmed: string[] = [];
    // Toda remoção viva já vista na fila (inclusive as que nasceram fora da tela, como o
    // "Tentar de novo" das Pendências): se sumir da fila sem estar failed, foi confirmada.
    for (const [id, item] of deletes) {
      if (item.status !== 'pending' && item.status !== 'sending') continue;
      aliveDeletesRef.current.add(id);
      if (optimisticRef.current.has(id)) seenOptimisticAliveRef.current.add(id);
    }
    for (const id of [...aliveDeletesRef.current]) {
      const current = deletes.get(id);
      if (current && (current.status === 'pending' || current.status === 'sending')) continue;
      aliveDeletesRef.current.delete(id);
      if (!current) confirmed.push(id);
    }
    let changed = false;
    const next = new Set(optimisticRef.current);
    for (const id of [...next]) {
      const current = deletes.get(id);
      if (current) {
        if (current.status === 'failed') {
          // Falhou: volta para a lista, com o selo de falha/conflito que o view já monta, e o id
          // sai da guarda (a linha não oferece Remover com selo; depois de Descartar, volta a ser
          // removível normalmente).
          next.delete(id);
          queuedOptimisticRef.current.delete(id);
          seenOptimisticAliveRef.current.delete(id);
          confirmedRemovalsRef.current.delete(id);
          disarmHeirGuard(id);
          changed = true;
        }
        continue;
      }
      if (queuedOptimisticRef.current.has(id) || seenOptimisticAliveRef.current.has(id)) {
        // A fila assumiu e o delete sumiu: confirmado.
        confirmed.push(id);
        next.delete(id);
        queuedOptimisticRef.current.delete(id);
        seenOptimisticAliveRef.current.delete(id);
        changed = true;
      }
      // Sem registro na fila ainda: o removeEntry acabou de ser chamado; a linha segue escondida.
    }
    if (confirmed.length) {
      const gone = new Set(confirmed);
      for (const id of gone) confirmedRemovalsRef.current.add(id);
      setEntries(previous => (previous.some(item => gone.has(item.id)) ? previous.filter(item => !gone.has(item.id)) : previous));
    }
    if (changed) applyOptimistic(next);
  }, [offline.items]);
  /** A remoção que armou a guarda da herdeira não chegou a acontecer (falhou ou a criação local
   *  voltou para a lista): a guarda que essa linha tinha armado cai, para um toque logo em seguida
   *  na herdeira não ser absorvido à toa. */
  function disarmHeirGuard(fromId: string) {
    for (const [heirId, guard] of [...heirGuardsRef.current]) if (guard.fromId === fromId) heirGuardsRef.current.delete(heirId);
  }
  function removeEntry(row: FinanceRow) {
    const id = row.id;
    const now = Date.now();
    // Proteção por item: o mesmo lançamento (ainda em envio ou já removido) duas vezes, mesmo
    // quadro ou handler reaproveitado, é ignorado em silêncio; nunca gera um segundo DELETE.
    if (optimisticRef.current.has(id) || confirmedRemovalsRef.current.has(id)) return;
    // Guarda de herdeiro: esta linha é a que subiu para o lugar de uma linha removida há pouco?
    // Dentro da janela, o toque que já estava a caminho é absorvido UMA vez e a tela mostra-o
    // (aviso discreto no rodapé); a guarda cai ali mesmo. O toque seguinte — dentro ou fora da
    // janela — é aceite: nunca há rearme nem absorção em silêncio. Linha que não é herdeira
    // nenhuma: aceite na hora, sem olhar a coordenada.
    const guard = heirGuardsRef.current.get(id);
    if (guard && now < guard.until) {
      heirGuardsRef.current.delete(id);
      discreetNotice.show(
        'Toque em Remover de novo',
        `${row.entry.description} subiu para o lugar do lançamento que saiu e não foi removido, para evitar um toque por engano. Toque em Remover de novo para removê-lo.`,
      );
      return;
    }
    // Toque aceite: a herdeira (a linha que sobe para o lugar desta) fica com a guarda por uma
    // janela curta. Guardas vencidas, de linhas que já saíram ou que outra remoção substituiu
    // não ficam.
    const visible = visibleRowsRef.current;
    const at = visible.findIndex(item => item.id === id);
    const heir = at >= 0 ? visible[at + 1] : undefined;
    heirGuardsRef.current.delete(id);
    for (const [heirId, other] of [...heirGuardsRef.current]) {
      if (other.until <= now || other.fromId === id) heirGuardsRef.current.delete(heirId);
    }
    if (heir) heirGuardsRef.current.set(heir.id, { fromId: id, until: now + HEIR_GUARD_MS });
    const { entry, resource } = row;
    // Remoção a pedido do utilizador: se uma criação/edição desta linha sair da fila por causa
    // dele (criação local cancelada, edição sem envio que a remoção arrastou), nada fica em espera.
    if (row.local) suppressedHandoffRef.current.add(id);
    else if (row.item?.op === 'update') suppressedHandoffRef.current.add(row.item.id);
    // Saída imediata: a linha some e o total cai neste mesmo quadro; o envio é o de sempre.
    applyOptimistic(new Set(optimisticRef.current).add(id));
    void (async () => {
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
      }
      if (!mounted.current) return;
      if (result === 'done' || result === 'cancelled') {
        finishConfirmed(id);
        return;
      }
      if (result === 'queued') {
        // Criação local que já estava sendo enviada: a fila não consegue mais cancelar; ela volta
        // para a lista com o estado em que está. Remoção de item do servidor segue na fila: o
        // vigia acima confirma ou devolve quando o estado mudar.
        if (row.local) {
          forgetOptimistic(id);
          disarmHeirGuard(id);
        } else if (optimisticRef.current.has(id)) queuedOptimisticRef.current.add(id);
        return;
      }
      // 'failed' (ou exceção da fila): o item volta na posição original; o aviso único sai do
      // estado da fila (failed) ou, se a fila nem chegou a registrar, daqui. A checagem do
      // catch espera o próximo tick para não duplicar o aviso quando a fila chega a registrar a falha.
      forgetOptimistic(id);
      // A remoção falhou: o lançamento volta para a lista (com o selo) e não fica marcado como
      // confirmado. Com o selo ele não oferece Remover; depois de Descartar, pode ser removido de novo.
      confirmedRemovalsRef.current.delete(id);
      disarmHeirGuard(id);
      if (result === undefined) {
        setTimeout(() => {
          if (!mounted.current) return;
          if (itemsRef.current.some(item => item.op === 'delete' && item.serverId === id && item.status === 'failed')) return;
          showNotice('Não foi possível remover o lançamento', `${entry.description}: Não foi possível remover agora. O lançamento continua na sua lista; tente de novo.`);
        }, 0);
      }
    })();
  }

  async function saveBudget() { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('salvar o orçamento'), 'info'); const amount = Number(budgetAmount.replace(/\./g, '').replace(',', '.')); if (!amount || amount < 0) return showNotice('Valor inválido', 'Informe um limite maior ou igual a zero.'); setSaving(true); try { await authorizedRequest(token => setBudget(token, budgetCategory, amount, selectedMonth)); setBudgetAmount(''); await load(); } catch { showNotice('Não foi possível salvar o orçamento', 'Tente novamente.'); } finally { setSaving(false); } }
  async function saveGoal() { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('criar a meta'), 'info'); const amount = Number(goalAmount.replace(/\./g, '').replace(',', '.')); if (!goalName.trim() || !amount || amount <= 0) return showNotice('Meta incompleta', 'Informe nome e valor da meta.'); setSaving(true); try { const targetDate = `${new Date().getFullYear() + 1}-12-31`; await authorizedRequest(token => createGoal(token, { name: goalName.trim(), targetAmount: amount, currentAmount: 0, targetDate })); setGoalName(''); setGoalAmount(''); await load(); } catch { showNotice('Não foi possível criar a meta', 'Tente novamente.'); } finally { setSaving(false); } }
  async function saveRecurring() { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('criar a recorrência'), 'info'); const amount = Number(recurringAmount.replace(/\./g, '').replace(',', '.')); if (!recurringDescription.trim() || !amount || amount <= 0) return showNotice('Recorrência incompleta', 'Informe descrição e valor.'); setSaving(true); try { await authorizedRequest(token => createRecurring(token, { kind: 'EXPENSE', description: recurringDescription.trim(), amount, category: 'OTHER', frequency: 'MONTHLY', startDate: `${selectedMonth}-01`, endDate: null })); setRecurringDescription(''); setRecurringAmount(''); await load(); } catch { showNotice('Não foi possível criar a recorrência', 'Tente novamente.'); } finally { setSaving(false); } }
  async function contribute(goal: FinancialGoal) { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('registrar o aporte na meta'), 'info'); const amount = Number(goal.requiredMonthlyContribution); if (!amount || amount <= 0) return showNotice('Meta concluída', 'Esta meta não precisa de novo aporte.', 'info'); try { await authorizedRequest(token => addContribution(token, goal.id, { amount, contributionDate: localDate(), note: 'Aporte mobile' })); await load(); } catch { showNotice('Não foi possível registrar o aporte', 'Tente novamente.'); } }
  async function deleteCategoryBudget(category: string) { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('remover o orçamento'), 'info'); try { await authorizedRequest(token => deleteBudget(token, category, selectedMonth)); await load(); } catch { showNotice('Não foi possível remover o orçamento', 'Tente novamente.'); } }
  async function removeGoal(goal: FinancialGoal) { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('remover a meta'), 'info'); try { await authorizedRequest(token => deleteGoal(token, goal.id)); await load(); } catch { showNotice('Não foi possível remover a meta', 'Tente novamente.'); } }
  async function toggleRecurring(item: RecurringTransaction) { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('pausar ou ativar a recorrência'), 'info'); try { await authorizedRequest(token => updateRecurring(token, item.id, { description: item.description, amount: Number(item.amount), category: item.category, endDate: item.endDate, active: !item.active })); await load(); } catch { showNotice('Não foi possível atualizar a recorrência', 'Tente novamente.'); } }
  async function removeRecurring(item: RecurringTransaction) { if (localOnly) return showNotice(NETWORK_ONLY_TITLE, needsNetworkNotice('remover a recorrência'), 'info'); try { await authorizedRequest(token => deleteRecurring(token, item.id)); await load(); } catch { showNotice('Não foi possível remover a recorrência', 'Tente novamente.'); } }

  return <Screen refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={colors.primary} />}>
    <Brand /><View><Text style={[s.title, { color: colors.text }]}>Finanças</Text><Text style={[s.muted, { color: colors.textMuted }]}>Lançamentos, orçamento, metas e projeções.</Text></View>
    <View style={[s.hero, { backgroundColor: colors.primary }]}><Text style={[s.heroLabel, { color: colors.onPrimary }]}>Despesas registradas no mês</Text><Text style={[s.heroValue, { color: colors.onPrimary }]}>{totalKnown ? money(expenseTotal) : '—'}</Text><View style={s.monthRow}><Pressable onPress={() => setSelectedMonth(shiftMonth(selectedMonth, -1))}><Text style={[s.monthButton, { color: colors.onPrimary }]}>‹</Text></Pressable><Text style={[s.monthLabel, { color: colors.onPrimary }]}>{formatMonth(selectedMonth)}</Text><Pressable onPress={() => setSelectedMonth(shiftMonth(selectedMonth, 1))}><Text style={[s.monthButton, { color: colors.onPrimary }]}>›</Text></Pressable></View></View>
    <Pressable accessibilityRole="button" onPress={() => router.push('/import-pdf')} style={[s.cta, { backgroundColor: colors.primarySoft }]}><Text style={[s.ctaText, { color: colors.text }]}>Importar PDF</Text></Pressable>
{pendingVisible.length > 0 ? <View testID="pendencias">
      <View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Text style={[s.pendingHeading, { color: colors.text }]}>Pendências ({pendingVisible.length})</Text>
        <Text style={[s.muted, { color: colors.textMuted }]}>{pendingCardSubtitle(pendingVisible, offline.offline)}</Text>
        {pendingVisible.map(item => { const failed = item.status === 'failed'; const conflicted = isConflictItem(item); return <View key={item.id} style={[s.pendingItem, { borderTopColor: colors.border }]}>
          <View style={s.pendingTop}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{pendingTitle(item)}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{pendingSubtitle(item, money)}</Text></View><View style={[s.badge, { borderColor: failed ? colors.danger : colors.border, backgroundColor: failed ? colors.surfaceMuted : colors.primarySoft }]}><Text style={[s.badgeText, { color: failed ? colors.danger : colors.primary }]}>{conflicted ? 'conflito' : offlineStatusLabel[item.status]}</Text></View></View>
          {failed && item.error ? <Text style={[s.pendingError, { color: colors.danger }]}>{item.error}</Text> : null}
          {conflicted ? <View style={s.pendingActions}><Pressable accessibilityRole="button" accessibilityLabel={`Resolver conflito: ${pendingTitle(item)}`} onPress={() => setConflictTarget({ itemId: item.id, operation: item.op === 'delete' ? 'remove' : 'edit', conflict: item.conflict! })} style={[s.pendingButton, { backgroundColor: colors.primary }]}><Text style={[s.pendingButtonText, { color: colors.onPrimary }]}>Resolver conflito</Text></Pressable></View> : failed ? <View style={s.pendingActions}><Pressable accessibilityRole="button" accessibilityLabel={`Tentar de novo: ${pendingTitle(item)}`} onPress={() => void offline.retry(item.id)} style={[s.pendingButton, { backgroundColor: colors.primary }]}><Text style={[s.pendingButtonText, { color: colors.onPrimary }]}>Tentar de novo</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={`Descartar: ${pendingTitle(item)}`} onPress={() => setDiscardTarget(item)} style={[s.pendingButton, { borderColor: colors.borderStrong, backgroundColor: colors.surface }]}><Text style={[s.pendingButtonText, { color: colors.text }]}>Descartar</Text></Pressable></View> : null}
        </View>; })}
      </View>
    </View> : null}
        <SectionTitle title="Lançamentos do mês" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{(loadError || displayRows.length) ? <>{loadError ? <View style={s.loadError}><Text accessibilityRole="alert" style={[s.name, { color: colors.text }]}>{localOnly ? 'Sem internet' : 'Não foi possível carregar os lançamentos'}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{localOnly ? `A lista e o total de ${formatMonth(selectedMonth)} não estão guardados neste aparelho. Conecte-se para ver outro mês.` : `A lista e o total de ${formatMonth(selectedMonth)} não puderam ser atualizados agora. Verifique a conexão e tente de novo.`}</Text>{localOnly ? null : <Pressable accessibilityRole="button" accessibilityLabel="Tentar carregar os lançamentos de novo" onPress={() => { setLoading(true); void load(); }} style={[s.pendingButton, { borderColor: colors.borderStrong, backgroundColor: colors.primary }]}><Text style={[s.pendingButtonText, { color: colors.onPrimary }]}>Tentar de novo</Text></Pressable>}</View> : null}{displayRows.map(row => {
      const entry = row.entry;
      const expense = row.resource === 'expense';
      const failed = row.badge?.status === 'failed';
      const canEdit = !failed && !row.conflict && (row.local ? row.item?.op === 'create' && row.item.status !== 'sending' : !row.item || (row.item.op === 'update' && row.item.status !== 'sending'));
      const canRemove = !failed && !row.conflict && row.item?.op !== 'delete' && !(row.local && row.item?.status === 'sending');
      return <View key={row.key} style={s.budgetRow}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{entry.description}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{isoDateToBr(entry.transactionDate)}{expense ? ` · ${categoryLabel((entry as Expense).category)}` : ' · Receita'}</Text>{row.badge ? <View style={[s.badge, s.badgeInline, { borderColor: failed ? colors.danger : colors.border, backgroundColor: failed ? colors.surfaceMuted : colors.primarySoft }]}><Text style={[s.badgeText, { color: failed ? colors.danger : colors.primary }]}>{row.badge.label}</Text></View> : null}</View><Text style={[s.amount, { color: expense ? colors.danger : colors.positive }]}>{expense ? '− ' : '+ '}{money(entry.amount)}</Text>{canEdit ? <Pressable accessibilityRole="button" accessibilityLabel={`Editar ${entry.description}`} onPress={() => router.push({ pathname: '/transaction-edit', params: { id: entry.id, kind: expense ? 'expense' : 'income' } })}><Text style={[s.link, { color: colors.primary }]}>Editar</Text></Pressable> : null}{canRemove ? <Pressable accessibilityRole="button" accessibilityLabel={`Remover ${entry.description}`} hitSlop={8} onPress={() => removeEntry(row)}><Text style={[s.remove, { color: colors.danger }]}>Remover</Text></Pressable> : null}</View>;
    })}</> : monthReady ? <Text style={[s.muted, { color: colors.textMuted }]}>Nenhum lançamento neste mês.</Text> : <ActivityIndicator color={colors.primary} />}</View>

    <SectionTitle title="Orçamento mensal" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}><Text style={[s.summary, { color: colors.text }]}>{budgetSummary ?? 'Carregando orçamento do mês…'}</Text>{localOnly ? <Text style={[s.muted, { color: colors.warning }]}>{READ_ONLY_BUDGET_TEXT}</Text> : null}{budgetCategories.map(item => <View key={item.category} style={s.budgetRow}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{item.name}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{money(item.spent)} / {money(item.planned)}</Text></View><Text style={[s.percent, { color: Number(item.usagePercentage) >= 100 ? colors.danger : colors.primary }]}>{Math.round(Number(item.usagePercentage))}%</Text><Pressable accessibilityRole="button" accessibilityLabel={`Remover orçamento de ${item.name}`} disabled={localOnly} accessibilityState={{ disabled: localOnly }} onPress={() => void deleteCategoryBudget(item.category)} style={localOnly && s.disabled}><Text style={[s.remove, { color: colors.danger }]}>Remover</Text></Pressable></View>)}<Text style={[s.label, { color: colors.textMuted }]}>Definir limite por categoria</Text><View style={s.inline}>{<SelectChips values={categories} selected={budgetCategory} onSelect={setBudgetCategory} colors={colors} />}<TextInput value={budgetAmount} onChangeText={setBudgetAmount} editable={!localOnly} keyboardType="decimal-pad" placeholder="0,00" placeholderTextColor={colors.textMuted} style={[s.smallInput, { color: colors.text, borderColor: colors.border }]} /></View><Button label="Salvar orçamento" onPress={() => void saveBudget()} colors={colors} disabled={saving || localOnly} loading={saving} /></View>
    <SectionTitle title="Metas financeiras" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{localOnly ? <Text style={[s.muted, { color: colors.warning }]}>{needsNetworkNotice('registrar o aporte na meta')}</Text> : null}{goals.map(goal => <View key={goal.id} style={s.goal}><View style={s.inline}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{goal.name}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{money(goal.currentAmount)} de {money(goal.targetAmount)} · {Math.round(Number(goal.progressPercentage))}%</Text></View><Pressable accessibilityRole="button" accessibilityLabel={`Aportar na meta ${goal.name}`} disabled={localOnly} accessibilityState={{ disabled: localOnly }} onPress={() => void contribute(goal)} style={localOnly && s.disabled}><Text style={[s.link, { color: colors.primary }]}>Aportar</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={`Remover a meta ${goal.name}`} disabled={localOnly} accessibilityState={{ disabled: localOnly }} onPress={() => void removeGoal(goal)} style={localOnly && s.disabled}><Text style={[s.remove, { color: colors.danger }]}>Remover</Text></Pressable></View><View style={[s.progress, { backgroundColor: colors.surfaceMuted }]}><View style={[s.progressFill, { backgroundColor: colors.primary, width: `${Math.min(100, Number(goal.progressPercentage))}%` }]} /></View></View>)}{localOnly ? <Text style={[s.muted, { color: colors.warning }]}>{READ_ONLY_GOALS_TEXT}</Text> : null}<Field placeholder="Nome da meta" value={goalName} onChangeText={setGoalName} editable={!localOnly} colors={colors} /><Field placeholder="Valor alvo" value={goalAmount} onChangeText={setGoalAmount} editable={!localOnly} keyboardType="decimal-pad" colors={colors} /><Button label="Criar meta" onPress={() => void saveGoal()} colors={colors} disabled={saving || localOnly} loading={saving} /></View>
    <SectionTitle title="Recorrências" colors={colors} /><View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>{localOnly ? <Text style={[s.muted, { color: colors.warning }]}>{needsNetworkNotice('pausar ou ativar a recorrência')}</Text> : null}{recurring.map(item => <View key={item.id} style={s.budgetRow}><View style={{ flex: 1 }}><Text style={[s.name, { color: colors.text }]}>{item.description}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{money(item.amount)} · {item.frequency === 'MONTHLY' ? 'Mensal' : item.frequency}</Text></View><Text style={[s.status, { color: item.active ? colors.positive : colors.textMuted }]}>{item.active ? 'Ativa' : 'Pausada'}</Text><Pressable accessibilityRole="button" accessibilityLabel={`${item.active ? 'Pausar' : 'Ativar'} a recorrência ${item.description}`} disabled={localOnly} accessibilityState={{ disabled: localOnly }} onPress={() => void toggleRecurring(item)} style={localOnly && s.disabled}><Text style={[s.link, { color: colors.primary }]}>{item.active ? 'Pausar' : 'Ativar'}</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={`Remover a recorrência ${item.description}`} disabled={localOnly} accessibilityState={{ disabled: localOnly }} onPress={() => void removeRecurring(item)} style={localOnly && s.disabled}><Text style={[s.remove, { color: colors.danger }]}>Remover</Text></Pressable></View>)}<Text style={[s.muted, { color: colors.warning }]}>{localOnly ? READ_ONLY_RECURRING_TEXT : ''}</Text><Field placeholder="Descrição da recorrência" value={recurringDescription} onChangeText={setRecurringDescription} editable={!localOnly} colors={colors} /><Field placeholder="Valor mensal" value={recurringAmount} onChangeText={setRecurringAmount} editable={!localOnly} keyboardType="decimal-pad" colors={colors} /><Button label="Criar recorrência mensal" onPress={() => void saveRecurring()} colors={colors} disabled={saving || localOnly} loading={saving} /></View>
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
      onConfirm={() => { const target = discardTarget; setDiscardTarget(null); if (target) { suppressedHandoffRef.current.add(target.id); void offline.discard(target.id); } }}
      onCancel={() => setDiscardTarget(null)}
    />
    <ConflictDialog
      visible={conflictTarget !== null}
      operation={conflictTarget?.operation ?? 'edit'}
      conflict={conflictTarget?.conflict ?? null}
      onChoose={resolveConflict}
      onClose={() => setConflictTarget(null)}
    />
    <NoticeDialog notice={notice} onClose={closeNotice} />
  </Screen>;
}
function SectionTitle({ title, colors }: { title: string; colors: typeof palette.light }) { return <Text style={[s.section, { color: colors.text }]}>{title}</Text>; }
function Field({ colors, ...props }: { colors: typeof palette.light } & React.ComponentProps<typeof TextInput>) { return <TextInput {...props} placeholderTextColor={colors.textMuted} style={[s.input, { color: colors.text, borderColor: colors.border }]} />; }
function Button({ label, onPress, colors, disabled, loading }: { label: string; onPress: () => void; colors: typeof palette.light; disabled: boolean; loading?: boolean }) { return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} accessibilityState={{ disabled }} onPress={onPress} style={[s.button, { backgroundColor: colors.primary }, disabled && s.disabled]}>{loading ? <ActivityIndicator color="#fff" /> : <Text style={s.buttonText}>{label}</Text>}</Pressable>; }
function SelectChips({ values, selected, onSelect, colors }: { values: string[]; selected: string; onSelect: (value: string) => void; colors: typeof palette.light }) { return <View style={s.chips}>{values.map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={categoryLabel(value)} accessibilityState={{ selected: value === selected }} onPress={() => onSelect(value)} style={[s.chip, { backgroundColor: value === selected ? colors.primary : colors.primarySoft }]}><Text style={{ color: value === selected ? '#fff' : colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>{categoryLabel(value)}</Text></Pressable>)}</View>; }
const s = StyleSheet.create({ title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 }, hero: { borderRadius: radius.card, padding: 20, gap: 7 }, heroLabel: { fontFamily: 'Inter_500Medium', fontSize: 13 }, heroValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 29 }, monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, monthButton: { fontFamily: 'Inter_800ExtraBold', fontSize: 25, paddingHorizontal: 12 }, monthLabel: { fontFamily: 'Inter_700Bold', fontSize: 14, textTransform: 'capitalize' }, section: { fontFamily: 'Inter_700Bold', fontSize: 19, marginTop: 4 }, card: { borderWidth: 1, borderRadius: radius.component, padding: 16, gap: 13 }, label: { fontFamily: 'Inter_700Bold', fontSize: 13 }, summary: { fontFamily: 'Inter_700Bold', fontSize: 16 }, budgetRow: { flexDirection: 'row', alignItems: 'center', gap: 10 }, name: { fontFamily: 'Inter_700Bold', fontSize: 14 }, amount: { fontFamily: 'Inter_700Bold', fontSize: 13 }, percent: { fontFamily: 'Inter_800ExtraBold', fontSize: 14 }, status: { fontFamily: 'Inter_700Bold', fontSize: 12 }, inline: { flexDirection: 'row', alignItems: 'center', gap: 8 }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, flex: 1 }, chip: { paddingHorizontal: 8, paddingVertical: 7, borderRadius: radius.pill }, smallInput: { width: 76, minHeight: 40, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 8, fontSize: 13 }, input: { minHeight: 46, borderWidth: 1, borderRadius: radius.control, paddingHorizontal: 12, fontFamily: 'Inter_400Regular', fontSize: 14 }, button: { minHeight: 46, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' }, buttonText: { color: '#fff', fontFamily: 'Inter_700Bold' }, disabled: { opacity: .6 }, goal: { gap: 9 }, link: { fontFamily: 'Inter_700Bold', fontSize: 12 }, remove: { fontFamily: 'Inter_700Bold', fontSize: 11 }, loadError: { gap: 10, alignItems: 'flex-start' }, badge: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4 }, badgeInline: { alignSelf: 'flex-start', marginTop: 4 }, badgeText: { fontFamily: 'Inter_700Bold', fontSize: 11 }, progress: { height: 7, borderRadius: 99, overflow: 'hidden' }, progressFill: { height: 7, borderRadius: 99 }, cta: { borderRadius: radius.control, minHeight: 50, alignItems: 'center', justifyContent: 'center' }, ctaText: { fontFamily: 'Inter_700Bold', color: '#fff' }, pendingHeading: { fontFamily: 'Inter_700Bold', fontSize: 16 }, pendingItem: { borderTopWidth: 1, paddingTop: 12, gap: 8 }, pendingTop: { flexDirection: 'row', alignItems: 'center', gap: 10 }, pendingError: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 }, pendingActions: { flexDirection: 'row', gap: 8 }, pendingButton: { flex: 1, minHeight: 42, borderRadius: radius.control, borderWidth: 1, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 }, pendingButtonText: { fontFamily: 'Inter_700Bold', fontSize: 13 } });
