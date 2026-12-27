import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useDiscreetNotice } from '@/components/DiscreetNotice';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { IntelligentAnalysis } from '@/components/IntelligentAnalysis';
import { Brand } from '@/components/Brand';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { getDashboard, type Dashboard } from '@/core/api/finance-api';
import { money } from '@/core/finance/money';
import { sendMobilePushTest } from '@/core/api/mobile-device-api';
import { useAuth } from '@/core/auth/auth-context';
import { isPushTestEnabled } from '@/core/notifications/push-test-availability';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

const actionSymbols = {
  add: { ios: 'plus.circle.fill', android: 'add_circle', web: 'add_circle' },
  finances: { ios: 'chart.bar.fill', android: 'account_balance_wallet', web: 'account_balance_wallet' },
  signOut: {
    ios: 'rectangle.portrait.and.arrow.right',
    android: 'logout',
    web: 'logout',
  },
  settings: {
    ios: 'gearshape',
    android: 'settings',
    web: 'settings',
  },
} satisfies Record<'add' | 'finances' | 'signOut' | 'settings', SymbolViewProps['name']>;

export default function Home() {
  const { user } = useAuth();
  return user ? <AccountHome key={user.id} /> : null;
}

function AccountHome() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest, user, signOut } = useAuth();
  const offline = useOffline();
  // B2 (item 14): na sessão local a notificação de teste (a pedido do servidor) precisa da rede; fica desligada com aviso honesto.
  const localOnly = useLocalData().stale;
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [sendingPush, setSendingPush] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  const discreetNotice = useDiscreetNotice();
  const pushTestEnabled = isPushTestEnabled(__DEV__);
  const mounted = useRef(true);
  const loadRequestId = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current;
    setLoadError(false);
    try {
      const nextDashboard = await authorizedRequest(getDashboard);
      if (!mounted.current || requestId !== loadRequestId.current) return;
      setDashboard(nextDashboard);
    } catch {
      if (!mounted.current || requestId !== loadRequestId.current) return;
      setLoadError(true);
    } finally {
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
    }
  }, [authorizedRequest]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useScreenRefresh(load);
  const testPush = useCallback(async () => {
    if (!pushTestEnabled) return;
    if (localOnly) {
      // B2: a sessão local não tem servidor; avisar que precisa da rede, sem culpar o servidor.
      showNotice('Sem internet', needsNetworkNotice('enviar a notificação de teste'), 'info');
      return;
    }

    setSendingPush(true);
    try {
      const result = await authorizedRequest(token => sendMobilePushTest(token, {
        title: 'Finance Control',
        body: 'Notificação de teste recebida com sucesso.',
        route: '/(tabs)',
      }));
      discreetNotice.show('Push enviado', `${result.acceptedCount} dispositivo(s) aceito(s) pelo Expo.`);
    } catch {
      showNotice('Push não enviado', 'O sender não está disponível no staging ou não há dispositivo registrado.');
    } finally {
      setSendingPush(false);
    }
  }, [authorizedRequest, discreetNotice, localOnly, pushTestEnabled, showNotice]);

  return <Screen avoidKeyboard keyboardShouldPersistTaps="always" refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { setLoading(true); void load(); }} tintColor={colors.primary} />}>
    <View style={styles.header}>
      <Brand />
      <View style={styles.headerActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Configurações"
          accessibilityHint="Preferências da conta neste aparelho."
          onPress={() => router.push('/settings')}
          style={[styles.signOutButton, { borderColor: colors.border }]}
        >
          <SymbolView name={actionSymbols.settings} size={20} tintColor={colors.primary} accessible={false} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sair"
          accessibilityHint="Encerra sua sessão."
          onPress={() => { if (offline.items.length > 0) setConfirmSignOut(true); else void signOut(); }}
          style={[styles.signOutButton, { borderColor: colors.border }]}
        >
          <SymbolView name={actionSymbols.signOut} size={20} tintColor={colors.primary} accessible={false} />
        </Pressable>
      </View>
    </View>
    <View><Text style={[styles.greeting, { color: colors.text }]}>Olá, {user?.displayName.split(' ')[0] ?? 'você'}</Text><Text style={[styles.muted, { color: colors.textMuted }]}>Aqui está o resumo da sua vida financeira.</Text></View>
    {dashboard ? <View style={[styles.balance, { backgroundColor: colors.primary }]}><Text style={[styles.balanceLabel, { color: colors.onPrimary }]}>Saldo disponível</Text><Text style={[styles.balanceValue, { color: colors.onPrimary }]}>{money(dashboard.balance)}</Text><View style={styles.summary}><Text style={[styles.balanceLabel, { color: colors.onPrimary }]}>↑ {money(dashboard.totalIncome)} receitas</Text><Text style={[styles.balanceLabel, { color: colors.onPrimary }]}>↓ {money(dashboard.totalExpenses)} despesas</Text></View></View> : loadError ? <View style={[styles.error, { backgroundColor: colors.surface, borderColor: colors.border }]}><Text style={[styles.errorText, { color: colors.text }]}>{localOnly ? 'Sem internet: o resumo não está guardado neste aparelho. Conecte-se para atualizar.' : 'Não foi possível carregar o dashboard.'}</Text><Pressable onPress={() => { setLoading(true); void load(); }}><Text style={[styles.retry, { color: colors.primary }]}>Tentar novamente</Text></Pressable></View> : <View style={[styles.loading, { backgroundColor: colors.surface, borderColor: colors.border }]}><ActivityIndicator color={colors.primary} /></View>}
    <Text style={[styles.section, { color: colors.text }]}>Ações rápidas</Text>
    <View style={styles.actions}>
      <Action label="Adicionar" symbol={actionSymbols.add} onPress={() => router.push('/create')} colors={colors} />
      <Action label="Finanças" symbol={actionSymbols.finances} onPress={() => router.push('/finances')} colors={colors} />
    </View>
    <IntelligentAnalysis />
    {pushTestEnabled ? (
      <Pressable disabled={sendingPush || localOnly} accessibilityState={{ disabled: sendingPush || localOnly }} onPress={() => void testPush()} style={[styles.pushTest, { borderColor: colors.border }, localOnly && { opacity: .5 }]}>
        <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold' }}>
          {sendingPush ? 'Enviando Push…' : 'Enviar notificação de teste'}
        </Text>
      </Pressable>
    ) : null}
    <ConfirmDialog
      visible={confirmSignOut}
      title="Sair com pendências?"
      message={`Há ${offline.items.length} ${offline.items.length === 1 ? 'lançamento aguardando sincronizar' : 'lançamentos aguardando sincronizar'} nesta conta. ${offline.items.length === 1 ? 'Ele continua' : 'Eles continuam'} guardado${offline.items.length === 1 ? '' : 's'} neste aparelho e ${offline.items.length === 1 ? 'será enviado' : 'serão enviados'} quando você entrar de novo nesta conta com internet.`}
      confirmLabel="Sair mesmo assim"
      cancelLabel="Continuar aqui"
      onConfirm={() => { setConfirmSignOut(false); void signOut(); }}
      onCancel={() => setConfirmSignOut(false)}
    />
    <NoticeDialog notice={notice} onClose={closeNotice} />
  </Screen>;
}
function Action({
  label,
  symbol,
  colors,
  onPress,
}: {
  label: string;
  symbol: SymbolViewProps['name'];
  colors: typeof palette.light;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[styles.action, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <SymbolView name={symbol} size={20} tintColor={colors.primary} accessible={false} />
      <Text style={[styles.actionLabel, { color: colors.text }]}>{label}</Text>
    </Pressable>
  );
}
const styles = StyleSheet.create({ header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, headerActions: { flexDirection: 'row', gap: 8 }, signOutButton: { height: 38, width: 38, borderRadius: 19, borderWidth: 1, alignItems: 'center', justifyContent: 'center' }, greeting: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 }, muted: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21 }, balance: { borderRadius: radius.card, padding: 20, gap: 8 }, balanceLabel: { fontFamily: 'Inter_500Medium', fontSize: 13 }, balanceValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 30, letterSpacing: -1 }, summary: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }, section: { fontFamily: 'Inter_700Bold', fontSize: 19, marginTop: 8 }, actions: { flexDirection: 'row', gap: 10 }, action: { flex: 1, minHeight: 74, borderWidth: 1, borderRadius: radius.component, padding: 12, gap: 7 }, actionLabel: { fontFamily: 'Inter_700Bold', fontSize: 12 }, pushTest: { minHeight: 48, borderWidth: 1, borderRadius: radius.component, alignItems: 'center', justifyContent: 'center', marginTop: 12 }, loading: { minHeight: 148, borderWidth: 1, borderRadius: radius.card, alignItems: 'center', justifyContent: 'center' }, error: { minHeight: 148, borderWidth: 1, borderRadius: radius.card, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 16 }, errorText: { fontFamily: 'Inter_500Medium', textAlign: 'center' }, retry: { fontFamily: 'Inter_700Bold' } });
