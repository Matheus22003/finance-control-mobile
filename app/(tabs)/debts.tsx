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
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { categoryLabel } from '@/core/finance/labels';
import { palette, radius } from '@/constants/Colors';

const money = (value: number | string) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value));

export default function Debts() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest } = useAuth();
  const offline = useOffline();
  const offlineRef = useRef(offline.offline);
  offlineRef.current = offline.offline;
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
    if (!force && offlineRef.current) {
      // Dívidas ficam só no servidor: sem conexão não há o que atualizar nem aviso de falha.
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
      return;
    }
    try {
      const [nextSummary, nextDebts, nextPending] = await Promise.all([authorizedRequest(getDebtSummary), authorizedRequest(getDebts), authorizedRequest(getPendingPayments)]);
      if (!mounted.current || requestId !== loadRequestId.current) return;
      setSummary(nextSummary); setDebts(nextDebts); setPendingPayments(nextPending);
    } catch {
      if (!mounted.current || requestId !== loadRequestId.current) return;
      if (!offlineRef.current) showNotice('Não foi possível carregar dívidas', 'Tente novamente em instantes.');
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
    if (offline.offline) {
      blockOffline(accepted ? 'confirmar pagamentos' : 'recusar pagamentos');
      return;
    }
    try {
      await authorizedRequest(token => accepted ? confirmPayment(token, payment.debtId, payment.id) : rejectPayment(token, payment.debtId, payment.id));
      void load();
    } catch { showNotice('Não foi possível atualizar o pagamento', 'Tente novamente.'); }
  }

  const blocked = offline.offline;
  return <Screen refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={colors.primary} />}>
    <Brand /><View><Text style={[s.title, { color: colors.text }]}>Dívidas</Text><Text style={[s.muted, { color: colors.textMuted }]}>Acompanhe o que falta pagar e receber.</Text></View>
    {blocked ? <OfflineNotice message={offlineAction ?? 'ver e atualizar suas dívidas'} onRetry={retry} /> : null}
    <View style={s.cards}><Metric label="Você deve" value={summary ? money(summary.totalOwed) : '—'} color={colors.danger} background={colors.surface} border={colors.border} /><Metric label="Vão te pagar" value={summary ? money(summary.totalToReceive) : '—'} color={colors.positive} background={colors.surface} border={colors.border} /></View>
    <Pressable onPress={() => router.push('/settlement')} style={[s.settlement, { backgroundColor: colors.primarySoft }]}><View><Text style={[s.settlementTitle, { color: colors.primary }]}>Liquidação simplificada</Text><Text style={[s.muted, { color: colors.textMuted }]}>Reduza transferências desnecessárias.</Text></View><Text style={[s.chevron, { color: colors.primary }]}>›</Text></Pressable>
    {pendingPayments.length ? <><Text style={[s.section, { color: colors.text }]}>Aguardando sua confirmação</Text>{pendingPayments.map(payment => <View key={payment.id} style={[s.confirmation, { backgroundColor: colors.surface, borderColor: colors.border }]}><View style={{ flex: 1 }}><Text style={[s.debtName, { color: colors.text }]}>{payment.fromPerson.name} pagou {money(payment.amount)}</Text><Text style={[s.muted, { color: colors.textMuted }]}>Para {payment.toPerson.name}</Text></View><Pressable accessibilityRole="button" accessibilityLabel={`Confirmar pagamento de ${payment.fromPerson.name}`} accessibilityState={{ disabled: blocked }} disabled={blocked} onPress={() => void decidePayment(payment, true)} style={blocked && s.disabled}><Text style={[s.confirm, { color: colors.positive }]}>Confirmar</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={`Recusar pagamento de ${payment.fromPerson.name}`} accessibilityState={{ disabled: blocked }} disabled={blocked} onPress={() => void decidePayment(payment, false)} style={blocked && s.disabled}><Text style={[s.confirm, { color: colors.danger }]}>Recusar</Text></Pressable></View>)}</> : null}
    <View style={s.row}><Text style={[s.section, { color: colors.text }]}>Em aberto {summary ? `(${summary.openDebtsCount})` : ''}</Text><Pressable accessibilityRole="button" accessibilityLabel="Nova dívida" accessibilityState={{ disabled: blocked }} disabled={blocked} onPress={() => { if (!blocked) router.push('/debt-create'); }} style={blocked && s.disabled}><Text style={[s.create, { color: colors.primary }]}>+ Nova dívida</Text></Pressable></View>
    {!blocked && loading && !debts.length ? <ActivityIndicator color={colors.primary} /> : debts.map(debt => <Pressable key={debt.id} onPress={() => router.push({ pathname: '/debt/[id]', params: { id: debt.id } })} style={[s.debt, { backgroundColor: colors.surface, borderColor: colors.border }]}><View style={{ flex: 1, gap: 4 }}><Text style={[s.debtName, { color: colors.text }]}>{debt.description}</Text><Text style={[s.muted, { color: colors.textMuted }]}>{debt.shares.length} participante{debt.shares.length === 1 ? '' : 's'} · {categoryLabel(debt.category)}</Text></View><View style={{ alignItems: 'flex-end', gap: 5 }}><Text style={[s.amount, { color: colors.text }]}>{money(debt.totalAmount)}</Text><Text style={[s.status, { color: debt.status === 'PAID' ? colors.positive : colors.warning }]}>{debt.status === 'PAID' ? 'Quitada' : 'Em aberto'}</Text></View></Pressable>)}
    {!blocked && !loading && !debts.length ? <Text style={[s.muted, { color: colors.textMuted }]}>Nenhuma dívida registrada. Crie a primeira para dividir uma conta com alguém.</Text> : null}
    <NoticeDialog notice={notice} onClose={closeNotice} />
  </Screen>;
}
function Metric({ label, value, color, background, border }: { label: string; value: string; color: string; background: string; border: string }) { return <View style={[s.metric, { backgroundColor: background, borderColor: border }]}><Text style={s.metricLabel}>{label}</Text><Text style={[s.metricValue, { color }]}>{value}</Text></View>; }
const s = StyleSheet.create({ title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 }, cards: { flexDirection: 'row', gap: 10 }, metric: { flex: 1, borderRadius: radius.component, borderWidth: 1, padding: 14, gap: 7 }, metricLabel: { fontFamily: 'Inter_500Medium', fontSize: 12, color: '#64747D' }, metricValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 18 }, settlement: { borderRadius: radius.component, padding: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, settlementTitle: { fontFamily: 'Inter_700Bold', fontSize: 15 }, chevron: { fontSize: 28 }, row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }, section: { fontFamily: 'Inter_700Bold', fontSize: 19 }, create: { fontFamily: 'Inter_700Bold', fontSize: 13 }, debt: { borderWidth: 1, borderRadius: radius.component, padding: 16, flexDirection: 'row', gap: 10 }, debtName: { fontFamily: 'Inter_700Bold', fontSize: 15 }, confirmation: { borderWidth: 1, borderRadius: radius.component, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }, confirm: { fontFamily: 'Inter_700Bold', fontSize: 12 }, amount: { fontFamily: 'Inter_700Bold', fontSize: 14 }, status: { fontFamily: 'Inter_700Bold', fontSize: 12 }, disabled: { opacity: 0.45 } });
