import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router, Redirect } from 'expo-router';

import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { OfflineNotice, useOfflineGate } from '@/components/OfflineNotice';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { getSettlement, recordSettlementTransfer, type Settlement, type SimplifiedTransfer } from '@/core/api/debts-api';
import { useAuth } from '@/core/auth/auth-context';
import { money } from '@/core/finance/money';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

// B2: na sessão local (aberta sem internet) registrar transferência precisa da rede; fica desligado com aviso honesto.
export const READ_ONLY_SETTLEMENT_TEXT = 'Sem internet: registrar a transferência precisa da rede para isto.';

export default function SettlementScreen() {
  const c = palette[useColorScheme() ?? 'light'];
  const { accessToken, isRestoring, authorizedRequest } = useAuth();
  const offline = useOffline();
  const offlineRef = useRef(offline.offline);
  offlineRef.current = offline.offline;
  // B2: sessão local = dados guardados; registrar transferência fica desligado.
  const localOnly = useLocalData().stale;
  const localOnlyRef = useRef(localOnly);
  localOnlyRef.current = localOnly;
  const [plan, setPlan] = useState<Settlement | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  const [offlineAction, blockOffline] = useOfflineGate(offline.offline);
  const mounted = useRef(true);
  const loadRequestId = useRef(0);
  const load = useCallback(async (force = false) => {
    const requestId = ++loadRequestId.current;
    if (!force && offlineRef.current && !localOnlyRef.current) {
      // Na sessão local (item 14), mesmo sem rede, o plano guardado aparece: vem da cache de leitura.
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
      return;
    }
    try {
      const nextPlan = await authorizedRequest(getSettlement);
      if (!mounted.current || requestId !== loadRequestId.current) return;
      setPlan(nextPlan);
    } catch {
      if (!mounted.current || requestId !== loadRequestId.current) return;
      if (!offlineRef.current) {
        if (localOnlyRef.current) showNotice('Sem internet', 'Sem internet: calcular a liquidação precisa da rede para isto. Conecte-se e tente novamente.', 'info');
        else showNotice('Não foi possível calcular', 'Tente novamente.');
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

  async function record(transfer: SimplifiedTransfer) {
    if (localOnly) {
      // B2: a sessão local não tem servidor; avisar que precisa da rede, sem culpar o servidor.
      showNotice('Sem internet', needsNetworkNotice('registrar a transferência'), 'info');
      return;
    }
    if (offline.offline) {
      blockOffline('registrar a transferência');
      return;
    }
    try {
      await authorizedRequest(token => recordSettlementTransfer(token, { fromPersonId: transfer.fromIdentityId, toPersonId: transfer.toIdentityId, amount: transfer.amount }));
      void load();
    } catch { showNotice('Não foi possível registrar a transferência', 'Tente novamente.'); }
  }

  if (isRestoring) return null;
  if (!accessToken) return <Redirect href="/login" />;
  // Sem servidor de verdade (offline): só o cartão de verificação. Na sessão local, o plano guardado aparece para consulta.
  const blocked = offline.offline && !localOnly;
  return (
    <Screen refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={c.primary} />}>
      <Pressable onPress={() => router.back()}><Text style={[s.back, { color: c.primary }]}>‹ Voltar</Text></Pressable>
      <Text style={[s.title, { color: c.text }]}>Liquidação simplificada</Text>
      <Text style={[s.muted, { color: c.textMuted }]}>O Finance Control calcula o menor conjunto de transferências para fechar as dívidas abertas.</Text>
      {blocked ? <OfflineNotice message={offlineAction ?? 'calcular a liquidação e registrar transferências'} onRetry={retry} /> : null}
      {localOnly ? <Text style={[s.muted, { color: c.warning }]}>{`${READ_ONLY_SETTLEMENT_TEXT} ${needsNetworkNotice('registrar a transferência')}`}</Text> : null}
      {!blocked && loading && !plan ? <ActivityIndicator color={c.primary} /> : !blocked && plan ? (
        <>
          <View style={[s.summary, { backgroundColor: c.primary }]}>
            <Text style={s.label}>Total em aberto</Text>
            <Text style={s.value}>{money(plan.totalOpenAmount)}</Text>
            <Text style={s.label}>{plan.originalTransferCount} transferências viram {plan.simplifiedTransferCount}</Text>
          </View>
          <Text style={[s.section, { color: c.text }]}>Transferências sugeridas</Text>
          {plan.transfers.length ? plan.transfers.map((transfer, index) => (
            <View key={`${transfer.fromPerson.id}-${transfer.toPerson.id}-${index}`} style={[s.transfer, { backgroundColor: c.surface, borderColor: c.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[s.name, { color: c.text }]}>{transfer.fromPerson.name} → {transfer.toPerson.name}</Text>
                <Text style={[s.muted, { color: c.textMuted }]}>Pagamento sugerido</Text>
              </View>
              <Text style={[s.amount, { color: c.primary }]}>{money(transfer.amount)}</Text>
              {transfer.fromPerson.isCurrentUser ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`Registrar transferência para ${transfer.toPerson.name}`} accessibilityState={{ disabled: localOnly }} disabled={localOnly} style={localOnly ? { opacity: .5 } : undefined} onPress={() => void record(transfer)}>
                  <Text style={[s.record, { color: c.primary }]}>Registrar</Text>
                </Pressable>
              ) : null}
            </View>
          )) : <Text style={[s.muted, { color: c.textMuted }]}>Não há transferências pendentes para simplificar.</Text>}
        </>
      ) : null}
      <NoticeDialog notice={notice} onClose={closeNotice} />
    </Screen>
  );
}
const s = StyleSheet.create({ back: { fontFamily: 'Inter_700Bold' }, title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, muted: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 }, summary: { borderRadius: radius.card, padding: 20, gap: 8 }, label: { color: '#fff', fontFamily: 'Inter_500Medium', fontSize: 13 }, value: { color: '#fff', fontFamily: 'Inter_800ExtraBold', fontSize: 30 }, section: { fontFamily: 'Inter_700Bold', fontSize: 19 }, transfer: { borderWidth: 1, borderRadius: radius.component, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }, name: { fontFamily: 'Inter_700Bold', fontSize: 15 }, amount: { fontFamily: 'Inter_800ExtraBold', fontSize: 15 }, record: { fontFamily: 'Inter_700Bold', fontSize: 12 } });
