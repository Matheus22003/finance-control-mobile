import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams, Redirect } from 'expo-router';

import { useDiscreetNotice } from '@/components/DiscreetNotice';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { OfflineNotice, useOfflineGate } from '@/components/OfflineNotice';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { createPayment, getDebt, getDebtPayments, type Debt, type Payment } from '@/core/api/debts-api';
import { useAuth } from '@/core/auth/auth-context';
import { localDate } from '@/core/finance/month';
import { money } from '@/core/finance/money';
import { categoryLabel } from '@/core/finance/labels';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

// B2: na sessão local (aberta sem internet) registrar pagamento precisa da rede; fica desligado com aviso honesto.
export const READ_ONLY_DEBT_DETAIL_TEXT = 'Sem internet: registrar pagamento precisa da rede para isto.';

export default function DebtDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = palette[useColorScheme() ?? 'light'];
  const { accessToken, isRestoring, authorizedRequest } = useAuth();
  const offline = useOffline();
  const offlineRef = useRef(offline.offline);
  offlineRef.current = offline.offline;
  // B2: sessão local = dados guardados; registrar pagamento fica desligado.
  const localOnly = useLocalData().stale;
  const localOnlyRef = useRef(localOnly);
  localOnlyRef.current = localOnly;
  const [debt, setDebt] = useState<Debt | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  const discreetNotice = useDiscreetNotice();
  const [offlineAction, blockOffline] = useOfflineGate(offline.offline);
  const mounted = useRef(true);
  const loadRequestId = useRef(0);
  const load = useCallback(async (force = false) => {
    const requestId = ++loadRequestId.current;
    if (!force && offlineRef.current && !localOnlyRef.current) {
      // Na sessão local (item 14), mesmo sem rede, os dados guardados aparecem: vêm da cache de leitura.
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
      return;
    }
    try {
      const [nextDebt, nextPayments] = await Promise.all([authorizedRequest(token => getDebt(token, id)), authorizedRequest(token => getDebtPayments(token, id))]);
      if (!mounted.current || requestId !== loadRequestId.current) return;
      setDebt(nextDebt);
      setPayments(nextPayments);
    } catch {
      if (!mounted.current || requestId !== loadRequestId.current) return;
      if (!offlineRef.current) {
        if (localOnlyRef.current) showNotice('Dívida não guardada', 'Sem internet: esta dívida não está guardada neste aparelho. Conecte-se e tente novamente.', 'info');
        else showNotice('Não foi possível abrir a dívida', 'Tente novamente.');
      }
    } finally {
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
    }
  }, [authorizedRequest, id, showNotice]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useScreenRefresh(load, id ?? '');

  async function retry() {
    if (await offline.refreshOnline().catch(() => false)) {
      setLoading(true);
      await load(true);
    }
  }

  async function pay(shareId: string, remaining: number | string) {
    if (localOnly) {
      // B2: a sessão local não tem servidor; avisar que precisa da rede, sem culpar o servidor.
      showNotice('Sem internet', needsNetworkNotice('registrar o pagamento'), 'info');
      return;
    }
    if (offline.offline) {
      blockOffline('registrar o pagamento');
      return;
    }
    try {
      await authorizedRequest(token => createPayment(token, id, shareId, { amount: Number(remaining), paymentDate: localDate(), note: null }));
      discreetNotice.show('Pagamento registrado', 'O pagamento foi enviado para confirmação quando necessário.');
      void load();
    } catch {
      showNotice('Não foi possível registrar', 'Tente novamente.');
    }
  }

  if (isRestoring) return null;
  if (!accessToken) return <Redirect href="/login" />;
  if (offline.offline && !localOnly) {
    return (
      <Screen>
        <Pressable onPress={() => router.back()}><Text style={[s.back, { color: colors.primary }]}>‹ Voltar</Text></Pressable>
        <Text style={[s.title, { color: colors.text }]}>Dívida</Text>
        <OfflineNotice message={offlineAction ?? 'abrir dívidas e registrar pagamentos'} onRetry={retry} />
        <NoticeDialog notice={notice} onClose={closeNotice} />
      </Screen>
    );
  }
  if (loading) return <Screen><ActivityIndicator color={colors.primary} /></Screen>;
  if (!debt) return (
    <Screen>
      <Pressable onPress={() => router.back()}><Text style={[s.back, { color: colors.primary }]}>‹ Voltar</Text></Pressable>
      <Text style={[s.title, { color: colors.text }]}>Dívida</Text>
      <Text style={{ color: colors.text }}>Dívida indisponível.</Text>
      <NoticeDialog notice={notice} onClose={closeNotice} />
    </Screen>
  );
  const payBlocked = localOnly;
  return (
    <Screen>
      <Pressable onPress={() => router.back()}><Text style={[s.back, { color: colors.primary }]}>‹ Voltar</Text></Pressable>
      {payBlocked ? <Text style={[s.muted, { color: colors.warning }]}>{`${READ_ONLY_DEBT_DETAIL_TEXT} ${needsNetworkNotice('registrar o pagamento')}`}</Text> : null}
      <View>
        <Text style={[s.title, { color: colors.text }]}>{debt.description}</Text>
        <Text style={[s.muted, { color: colors.textMuted }]}>{categoryLabel(debt.category)} · {debt.status === 'PAID' ? 'Quitada' : 'Em aberto'}</Text>
      </View>
      <View style={[s.total, { backgroundColor: colors.primary }]}>
        <Text style={s.totalLabel}>Valor total</Text>
        <Text style={s.totalValue}>{money(debt.totalAmount)}</Text>
        <Text style={s.totalLabel}>Pago por {debt.paidBy.name}</Text>
      </View>
      <Text style={[s.section, { color: colors.text }]}>Participantes</Text>
      {debt.shares.map(share => (
        <View key={share.id} style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={{ flex: 1 }}>
            <Text style={[s.name, { color: colors.text }]}>{share.person.name}{share.isPayer ? ' · pagador' : ''}</Text>
            <Text style={[s.muted, { color: colors.textMuted }]}>Restante: {money(share.remainingAmount)}</Text>
          </View>
          {Number(share.remainingAmount) > 0 && share.person.isCurrentUser ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Registrar pagamento de ${share.person.name}`} accessibilityState={{ disabled: payBlocked }} disabled={payBlocked} onPress={() => void pay(share.id, share.remainingAmount)} style={[s.pay, { backgroundColor: colors.primary }, payBlocked && { opacity: .5 }]}>
              <Text style={s.payText}>Registrar</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
      <Text style={[s.section, { color: colors.text }]}>Pagamentos</Text>
      {payments.length ? payments.map(payment => (
        <View key={payment.id} style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View>
            <Text style={[s.name, { color: colors.text }]}>{money(payment.amount)}</Text>
            <Text style={[s.muted, { color: colors.textMuted }]}>{new Date(`${payment.paymentDate}T12:00:00`).toLocaleDateString('pt-BR')} · {payment.status}</Text>
          </View>
        </View>
      )) : <Text style={[s.muted, { color: colors.textMuted }]}>Ainda não há pagamentos registrados.</Text>}
      <NoticeDialog notice={notice} onClose={closeNotice} />
    </Screen>
  );
}
const s = StyleSheet.create({ back: { fontFamily: 'Inter_700Bold' }, title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, muted: { fontFamily: 'Inter_400Regular', fontSize: 13 }, total: { borderRadius: radius.card, padding: 20, gap: 7 }, totalLabel: { color: '#fff', fontFamily: 'Inter_500Medium', fontSize: 13 }, totalValue: { color: '#fff', fontFamily: 'Inter_800ExtraBold', fontSize: 30 }, section: { fontFamily: 'Inter_700Bold', fontSize: 19, marginTop: 4 }, card: { borderWidth: 1, borderRadius: radius.component, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 10 }, name: { fontFamily: 'Inter_700Bold', fontSize: 15 }, pay: { paddingVertical: 9, paddingHorizontal: 12, borderRadius: radius.control }, payText: { fontFamily: 'Inter_700Bold', color: '#fff', fontSize: 12 } });
