import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import { Brand } from '@/components/Brand';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { OfflineNotice, useOfflineGate } from '@/components/OfflineNotice';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { confirmPayment, getDebts, getDebtSummary, getPendingPayments, rejectPayment, type Debt, type DebtSummary, type Payment } from '@/core/api/debts-api';
import { useAuth } from '@/core/auth/auth-context';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { categoryLabel } from '@/core/finance/labels';
import { money } from '@/core/finance/money';
import { palette, radius } from '@/constants/Colors';

/**
 * B2 — na sessão local (aberta sem internet) os dados de dívidas vêm guardados, mas confirmar ou
 * recusar pagamento (e criar dívida) precisa da rede. Fica desligado com aviso honesto; o pedido
 * não chega a sair para falhar com uma mensagem que culpa o servidor.
 */
export const READ_ONLY_DEBTS_ACTIONS_TEXT = 'Sem internet: confirmar pagamentos, recusar pagamentos e criar dívida precisam da rede para isto.';

export default function Debts() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest } = useAuth();
  const offline = useOffline();
  const offlineRef = useRef(offline.offline);
  offlineRef.current = offline.offline;
  // B2: sessão local = dados guardados; ações que falam com o servidor ficam desligadas.
  const localOnly = useLocalData().stale;
  const localOnlyRef = useRef(localOnly);
  localOnlyRef.current = localOnly;
  const [summary, setSummary] = useState<DebtSummary | null>(null);
  const [debts, setDebts] = useState<Debt[]>([]);
  const [pendingPayments, setPendingPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  const [offlineAction, blockOffline] = useOfflineGate(offline.offline);
  const mounted = useRef(true);
  const loadRequestId = useRef(0);
  const load = useCallback(async (force = false) => {
    const requestId = ++loadRequestId.current;
    if (!force && offlineRef.current && !localOnlyRef.current) {
      // Dívidas ficam só no servidor: sem conexão não há o que atualizar nem aviso de falha.
      // Na sessão local (item 14), mesmo sem rede, os dados guardados aparecem: vêm da cache de leitura.
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
      return;
    }
    try {
      const [nextSummary, nextDebts, nextPending] = await Promise.all([authorizedRequest(getDebtSummary), authorizedRequest(getDebts), authorizedRequest(getPendingPayments)]);
      if (!mounted.current || requestId !== loadRequestId.current) return;
      setSummary(nextSummary); setDebts(nextDebts); setPendingPayments(nextPending);
    } catch {
      if (!mounted.current || requestId !== loadRequestId.current) return;
      if (!offlineRef.current) {
        if (localOnlyRef.current) showNotice('Sem internet', 'Sem internet: as dívidas não estão guardadas neste aparelho. Conecte-se e tente novamente.', 'info');
        else showNotice('Não foi possível carregar dívidas', 'Tente novamente em instantes.');
      }
    } finally {
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
    }
  }, [authorizedRequest, showNotice]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useScreenRefresh(load);

  async function retry() {
    if (await offline.refreshOnline().catch(() => false)) {
      setLoading(true);
      await load(true);
    }
  }

  async function decidePayment(payment: Payment, accepted: boolean) {
    if (localOnly) {
      // B2: a sessão local não tem servidor; avisar, não fingir que tentou.
      showNotice('Sem internet', needsNetworkNotice(accepted ? 'confirmar o pagamento' : 'recusar o pagamento'), 'info');
      return;
    }
    if (offline.offline) {
      blockOffline(accepted ? 'confirmar pagamentos' : 'recusar pagamentos');
      return;
    }
    try {
      await authorizedRequest(token => accepted ? confirmPayment(token, payment.debtId, payment.id) : rejectPayment(token, payment.debtId, payment.id));
      void load();
    } catch { showNotice('Não foi possível atualizar o pagamento', 'Tente novamente.'); }
  }

  // Sem servidor de verdade (offline) e fora da sessão local: só o cartão de verificação.
  // Na sessão local, mesmo sem rede, os dados guardados aparecem para consulta.
  const blocked = offline.offline && !localOnly;
  // B2: na sessão local, confirmar/recusar pagamento e criar dívida ficam desligados (com o aviso acima).
  const actionsBlocked = blocked || localOnly;
  return <Screen refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={colors.primary} />}>
    <Brand /><View><Text style={[s.title, { color: colors.text }]}>Dívidas</Text><Text style={[s.muted, { color: colors.textMuted }]}>Acompanhe o que falta pagar e receber.</Text></View>
    {blocked ? <OfflineNotice message={offlineAction ?? 'ver e atualizar suas dívidas'} onRetry={retry} /> : null}
    {localOnly ? <Text style={[s.muted, { color: colors.warning }]}>{READ_ONLY_DEBTS_ACTIONS_TEXT}</Text> : null}
    <View style={s.cards}><Metric label="Você deve" value={summary ? money(summary.totalOwed) : '—'} color={colors.danger} background={colors.surface} border={colors.border} /><Metric label="Vão te pagar" value={summary ? money(summary.totalToReceive) : '—'} color={colors.positive} background={colors.surface} border={colors.border} /></View>
    <Pressable onPress={() => router.push('/settlement')} style={[s.settlement, { backgroundColor: colors.primarySoft }]}><View><Text style={[s.settlementTitle, { color: colors.primary }]}>Liquidação simplificada</Text><Text style={[s.muted, { color: colors.textMuted }]}>Reduza transferências desnecessárias.</Text></View><Text style={[s.chevron, { color: colors.primary }]}>›</Text></Pressable>
    {pendingPayments.length ? <><Text style={[s.section, { color: colors.text }]}>Aguardando sua confirmação</Text>{localOnly ? <Text style={[s.muted, { color: colors.warning }]}>{needsNetworkNotice('confirmar o pagamento')}</Text> : null}{pendingPayments.map(payment => <View key={payment.id} style={[s.confirmation, { backgroundColor: colors.surface, borderColor: colors.border }]}><View style={{ flex: 1 }}><Text style={[s.debtName, { color: colors.text }]}>{payment.fromPerson.name} pagou {money(payment.amount)}</Text><Text style={[s.muted, { color: colors.textMuted }]}>Para {payment.toPerson.name}</Text></View><Pressable accessibilityRole="button" accessibilityLabel={`Confirmar pagamento de ${payment.fromPerson.name}`} accessibilityState={{ disabled: actionsBlocked }} disabled={actionsBlocked} onPress={() => void decidePayment(payment, true)} style={actionsBlocked && s.disabled}><Text style={[s.confirm, { color: colors.positive }]}>Confirmar</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={`Recusar pagamento de ${payment.fromPerson.name}`} accessibilityState={{ disabled: actionsBlocked }} disabled={actionsBlocked} onPress={() => void decidePayment(payment, false)} style={actionsBlocked && s.disabled}><Text style={[s.confirm, { color: colors.danger }]}>Recusar</Text></Pressable></View>)}</> : null}
    <View style={s.row}><Text style={[s.section, { color: colors.text }]}>Em aberto {summary ? `(${summary.openDebtsCount})` : ''}</Text><Pressable accessibilityRole="button" accessibilityLabel="Nova dívida" accessibilityState={{ disabled: actionsBlocked }} disabled={actionsBlocked} onPress={() => { if (!actionsBlocked) router.push('/debt-create'); }} style={actionsBlocked && s.disabled}><Text style={[s.create, { color: colors.primary }]}>+ Nova dívida</Text></Pressable></View>
    {!blocked && loading && !debts.length ? <ActivityIndicator color={colors.primary} /> : debts.map(debt => <Pressable key={debt.id} onPress={() => router.push({ pathname: '/debt/[id]', params: { id: debt.id } })} style={[s.debt, { backgroundColor: colors.surface, borderColor: colors.border }]}><View style={{ flex: 1, gap: 4 }}><Text style={[s.debtName, { color: colors.text }]}>{debt.description}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{debt.shares.length} participante{debt.shares.length === 1 ? '' : 's'} · {categoryLabel(debt.category)}</Text></View><View style={{ alignItems: 'flex-end', gap: 5 }}><Text style={[s.amount, { color: colors.text }]}>{money(debt.totalAmount)}</Text><Text style={[s.status, { color: debt.status === 'PAID' ? colors.positive : colors.warning }]}>{debt.status === 'PAID' ? 'Quitada' : 'Em aberto'}</Text></View></Pressable>)}
    {blocked ? <Text style={[s.muted, { color: colors.textMuted }]}>Sem conexão com o servidor. Os dados guardados aparecem quando a internet voltar.</Text> : null}
    {!blocked && !loading && !debts.length ? <Text style={[s.muted, { color: colors.textMuted }]}>Nenhuma dívida registrada. Crie a primeira para dividir uma conta com alguém.</Text> : null}
    <NoticeDialog notice={notice} onClose={closeNotice} />
  </Screen>;
}
function Metric({ label, value, color, background, border }: { label: string; value: string; color: string; background: string; border: string }) { return <View style={[s.metric, { backgroundColor: background, borderColor: border }]}><Text style={s.metricLabel}>{label}</Text><Text style={[s.metricValue, { color }]}>{value}</Text></View>; }
const s = StyleSheet.create({ title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 }, cards: { flexDirection: 'row', gap: 10 }, metric: { flex: 1, borderRadius: radius.component, borderWidth: 1, padding: 14, gap: 7 }, metricLabel: { fontFamily: 'Inter_500Medium', fontSize: 12, color: '#64747D' }, metricValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 18 }, settlement: { borderRadius: radius.component, padding: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, settlementTitle: { fontFamily: 'Inter_700Bold', fontSize: 15 }, chevron: { fontSize: 28 }, row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }, section: { fontFamily: 'Inter_700Bold', fontSize: 19 }, create: { fontFamily: 'Inter_700Bold', fontSize: 13 }, debt: { borderWidth: 1, borderRadius: radius.component, padding: 16, flexDirection: 'row', gap: 10 }, debtName: { fontFamily: 'Inter_700Bold', fontSize: 15 }, confirmation: { borderWidth: 1, borderRadius: radius.component, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }, confirm: { fontFamily: 'Inter_700Bold', fontSize: 12 }, amount: { fontFamily: 'Inter_700Bold', fontSize: 14 }, status: { fontFamily: 'Inter_700Bold', fontSize: 12 }, disabled: { opacity: 0.45 } });
