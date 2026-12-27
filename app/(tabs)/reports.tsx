import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, Share, StyleSheet, Text, View } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { Brand } from '@/components/Brand';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { OfflineNotice, useOfflineGate } from '@/components/OfflineNotice';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { downloadReportCsv, getReportOverview, type ReportOverview } from '@/core/api/finance-api';
import { useAuth } from '@/core/auth/auth-context';
import { formatMonth, formatMonthLabel, localMonth, shiftMonth } from '@/core/finance/month';
import { money } from '@/core/finance/money';
import { formatReportOutcome } from '@/core/finance/report-summary';
import { useOffline } from '@/core/offline/context';
import { needsNetworkNotice, useLocalData } from '@/core/offline/local-data-context';
import { createReportCache, type CachedReport } from '@/core/offline/report-cache';
import { useScreenRefresh } from '@/core/refresh/refresh-context';
import { palette, radius } from '@/constants/Colors';

const WINDOW_MONTHS = 6;
// B2: na sessão local (aberta sem internet) exportar CSV e trocar o período precisam da rede.
export const READ_ONLY_REPORTS_TEXT = 'Sem internet: exportar o relatório em CSV precisa da rede para isto.';
export const READ_ONLY_REPORTS_PERIOD_TEXT = 'Sem internet: trocar o período precisa da rede para isto. Este é o relatório guardado neste aparelho.';
const percent = (value: number | string) => `${Math.round(Number(value))}%`;
const savedAtLabel = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function Reports() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { authorizedRequest, user } = useAuth();
  const offline = useOffline();
  const isOffline = offline.offline;
  const offlineRef = useRef(offline.offline);
  offlineRef.current = offline.offline;
  // B2: sessão local = dados guardados; o relatório do período guardado vem da cache de leitura.
  const localData = useLocalData();
  const localOnly = localData.stale;
  const localOnlyRef = useRef(localData.stale);
  localOnlyRef.current = localData.stale;
  const lastSyncedAtRef = useRef(localData.lastSyncedAt);
  lastSyncedAtRef.current = localData.lastSyncedAt;
  const userId = user?.id ?? null;
  const cacheRef = useRef<ReturnType<typeof createReportCache> | null>(null);
  const [to, setTo] = useState(() => localMonth());
  const [from, setFrom] = useState(() => shiftMonth(localMonth(), -(WINDOW_MONTHS - 1)));
  const [report, setReport] = useState<ReportOverview | null>(null);
  const [reportRange, setReportRange] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [failedRefresh, setFailedRefresh] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, showNotice, closeNotice] = useNoticeDialog();
  // Exportar offline cai no mesmo cartão de aviso (OfflineNotice) com a ação pedida, sem pop-up.
  const [offlineAction, blockOffline] = useOfflineGate(offline.offline);
  const rangeKey = `${from}:${to}`;
  const mounted = useRef(true);
  const loadRequestId = useRef(0);
  const loadedRangeRef = useRef<string | null>(null);
  const wasOffline = useRef(offline.offline);

  const getCache = () => {
    if (!cacheRef.current) cacheRef.current = createReportCache();
    return cacheRef.current;
  };

  // Último relatório salvo desta conta: aparece na hora quando a tela abre sem conexão.
  const showCached = useCallback((entry: CachedReport) => {
    loadedRangeRef.current = `${entry.from}:${entry.to}`;
    setReport(entry.report);
    setReportRange(`${entry.from}:${entry.to}`);
    setSavedAt(entry.savedAt);
  }, []);

  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current;
    setFailed(false);
    if (offlineRef.current && !localOnlyRef.current) {
      // Sem servidor: não chama a API; o último relatório salvo aparece com a marca de desatualizado.
      // Na sessão local (item 14) o relatório guardado deste período vem da cache de leitura.
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
      return;
    }
    try {
      const nextReport = await authorizedRequest(token => getReportOverview(token, from, to));
      if (!mounted.current || requestId !== loadRequestId.current) return;
      loadedRangeRef.current = rangeKey;
      // Na sessão local a resposta é a cópia guardada: a hora é a da última sincronização, não agora.
      const saved = localOnlyRef.current ? lastSyncedAtRef.current : new Date().toISOString();
      setReport(nextReport);
      setReportRange(rangeKey);
      setSavedAt(saved);
      setFailedRefresh(false);
      if (userId && !localOnlyRef.current && saved) void getCache().save(userId, { from, to, savedAt: saved, report: nextReport });
    } catch {
      if (!mounted.current || requestId !== loadRequestId.current) return;
      if (loadedRangeRef.current !== rangeKey) {
        loadedRangeRef.current = null;
        setReport(null);
        setReportRange(null);
        if (!offlineRef.current) setFailed(true);
      } else {
        // O período já carregado continua visível, porém marcado como desatualizado.
        setFailedRefresh(true);
      }
    } finally {
      if (mounted.current && requestId === loadRequestId.current) setLoading(false);
    }
  }, [authorizedRequest, from, rangeKey, to, userId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Ao abrir sem conexão (ou enquanto offline sem nada carregado), tenta o último relatório salvo da conta.
  useEffect(() => {
    if (!userId || !isOffline || report) return;
    let cancelled = false;
    void getCache().load(userId).then(entry => {
      if (cancelled || !entry || !mounted.current) return;
      showCached(entry);
    });
    return () => {
      cancelled = true;
    };
    // A busca só interessa quando a conexão cai ou a conta muda, não a cada relatório carregado.
  }, [isOffline, userId, showCached]);

  // A conexão voltou (ex.: depois de "Verificar conexão" ou da rede): busca a versão atual.
  useEffect(() => {
    const returned = wasOffline.current && !offline.offline;
    wasOffline.current = offline.offline;
    if (returned) {
      setLoading(true);
      void load();
    }
  }, [offline.offline, load]);

  useScreenRefresh(load, rangeKey);

  const canMoveForward = to < localMonth();
  function slide(delta: number) {
    if (isOffline || localOnly || (delta > 0 && !canMoveForward)) return;
    setFrom(current => shiftMonth(current, delta));
    setTo(current => shiftMonth(current, delta));
  }

  async function exportCsv() {
    if (localOnly) {
      // B2: a sessão local não tem servidor; avisar que precisa da rede, sem culpar o servidor.
      showNotice('Sem internet', needsNetworkNotice('exportar o relatório em CSV'), 'info');
      return;
    }
    if (isOffline) {
      blockOffline('exportar o relatório em CSV');
      return;
    }
    setExporting(true);
    try {
      const csv = await authorizedRequest(token => downloadReportCsv(token, from, to));
      const file = new File(Paths.cache, `finance-control-${from}-${to}.csv`);
      file.write(csv);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, {
          mimeType: 'text/csv',
          dialogTitle: 'Compartilhar relatório Finance Control',
        });
      } else {
        await Share.share({ message: csv, title: 'Relatório Finance Control' });
      }
    } catch {
      showNotice('Não foi possível exportar', 'Verifique sua conexão e tente novamente.');
    } finally {
      setExporting(false);
    }
  }

  // Offline mostra o último estado (mesmo que de outro período); online só o do período selecionado.
  const shown = report && (isOffline || reportRange === rangeKey) ? report : null;
  const stale = shown !== null && (isOffline || localOnly || failedRefresh);
  // O período exibido é o do relatório mostrado (os dados carregados podem não ter fromMonth/toMonth em respostas antigas de teste).
  const periodFrom = stale && shown!.fromMonth ? shown!.fromMonth : from;
  const periodTo = stale && shown!.toMonth ? shown!.toMonth : to;
  const savedLabel = savedAt ? savedAtLabel(savedAt) : null;
  const moveEnabled = !isOffline && !localOnly && canMoveForward;
  const exportBlocked = exporting || isOffline || localOnly;

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={loading}
          onRefresh={() => { setLoading(true); void load(); }}
          tintColor={colors.primary}
        />
      }
    >
      <Brand />
      <Text style={[s.title, { color: colors.text }]}>Relatórios</Text>
      <Text style={[s.muted, { color: colors.textMuted }]}>
        Entenda sua evolução financeira e suas dívidas.
      </Text>

      <View style={[s.period, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Pressable accessibilityLabel="Período anterior" accessibilityState={{ disabled: isOffline || localOnly }} disabled={isOffline || localOnly} onPress={() => slide(-1)}>
          <Text style={[s.arrow, { color: isOffline || localOnly ? colors.border : colors.primary }]}>‹</Text>
        </Pressable>
        <View style={s.periodCenter}>
          <Text style={[s.periodLabel, { color: colors.textMuted }]}>Período</Text>
          <Text style={[s.periodValue, { color: colors.text }]}>
            {formatMonth(periodFrom)} — {formatMonth(periodTo)}
          </Text>
        </View>
        <Pressable
          accessibilityLabel="Próximo período"
          accessibilityState={{ disabled: !moveEnabled }}
          disabled={!moveEnabled}
          onPress={() => slide(1)}
        >
          <Text style={[s.arrow, { color: moveEnabled ? colors.primary : colors.border }]}>›</Text>
        </Pressable>
      </View>

      {stale ? (
        <View accessibilityRole="alert" style={[s.staleBanner, { backgroundColor: colors.surfaceMuted, borderColor: colors.warning }]}>
          <Text style={[s.staleBadge, { color: colors.warning }]}>Desatualizado</Text>
          <Text style={[s.muted, { color: colors.textMuted }]}>
            {isOffline || localOnly
              ? `Sem conexão com o servidor. Este é o último relatório carregado${savedLabel ? ` em ${savedLabel}` : ''} e pode estar desatualizado.`
              : 'Não foi possível atualizar agora. Este é o último relatório carregado e pode estar desatualizado.'}
          </Text>
        </View>
      ) : null}

      {localOnly && !shown && !loading ? (
        <Text style={[s.muted, { color: colors.textMuted }]}>{READ_ONLY_REPORTS_PERIOD_TEXT}</Text>
      ) : null}

      {isOffline && !shown && !localOnly ? (
        <OfflineNotice message={offlineAction ?? 'carregar relatórios'} onRetry={async () => { await offline.refreshOnline().catch(() => false); }} />
      ) : null}

      {!isOffline && loading && !shown ? <ActivityIndicator color={colors.primary} /> : null}

      {!isOffline && !loading && failed && !shown ? (
        <View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={[s.summary, { color: colors.text }]}>Não foi possível carregar o relatório</Text>
          <Text style={[s.muted, { color: colors.textMuted }]}>
            {localOnly
              ? 'Sem internet: este relatório não está guardado neste aparelho. Conecte-se e tente novamente.'
              : 'Verifique sua conexão e tente novamente.'}
          </Text>
          <Pressable onPress={() => { setLoading(true); void load(); }} style={[s.retry, { borderColor: colors.primary }]}>
            <Text style={[s.retryText, { color: colors.primary }]}>Tentar novamente</Text>
          </Pressable>
        </View>
      ) : null}

      {shown ? (
        <>
          <View style={s.cards}>
            <Metric label="Receitas" value={money(shown.finance.totalIncome)} color={colors.positive} colors={colors} />
            <Metric label="Despesas" value={money(shown.finance.totalExpenses)} color={colors.danger} colors={colors} />
          </View>

          <View style={[s.hero, { backgroundColor: colors.primary }]}>
            <Text style={[s.heroLabel, { color: colors.onPrimary }]}>Saldo do período</Text>
            <Text style={[s.heroValue, { color: colors.onPrimary }]}>{money(shown.finance.balance)}</Text>
            <Text style={[s.heroLabel, { color: colors.onPrimary }]}>
              {formatReportOutcome(
                shown.finance.balance,
                shown.finance.savingsRatePercentage,
                shown.monthCount,
              )}
            </Text>
          </View>

          <Text style={[s.section, { color: colors.text }]}>Destaques</Text>
          <View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Info label="Média de receitas" value={money(shown.highlights.averageMonthlyIncome)} c={colors} />
            <Info label="Média de despesas" value={money(shown.highlights.averageMonthlyExpenses)} c={colors} />
            <Info label="Maior categoria" value={shown.highlights.highestExpenseCategory ?? '—'} c={colors} />
            <Info label="Melhor mês" value={formatMonthLabel(shown.highlights.bestBalanceMonth)} c={colors} />
          </View>

          <Text style={[s.section, { color: colors.text }]}>Despesas por categoria</Text>
          <View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {shown.finance.expenseCategories.length ? (
              shown.finance.expenseCategories.map(item => (
                <Info
                  key={item.category}
                  label={item.name}
                  value={`${money(item.amount)} · ${percent(item.percentage)}`}
                  c={colors}
                />
              ))
            ) : (
              <Text style={[s.muted, { color: colors.textMuted }]}>Sem despesas no período.</Text>
            )}
          </View>

          <Text style={[s.section, { color: colors.text }]}>Dívidas</Text>
          <View style={[s.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Info label="Volume total" value={money(shown.debts.totalVolume)} c={colors} />
            <Info label="Você deve" value={money(shown.debts.totalOwed)} c={colors} />
            <Info label="A receber" value={money(shown.debts.totalToReceive)} c={colors} />
            <Info label="Em aberto" value={`${shown.debts.openDebtsCount} de ${Number(shown.debts.openDebtsCount) + Number(shown.debts.paidDebtsCount)} dívidas`} c={colors} />
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Exportar CSV"
            accessibilityState={{ disabled: exportBlocked }}
            disabled={exportBlocked}
            onPress={() => void exportCsv()}
            style={[s.export, { backgroundColor: colors.primary }, exportBlocked && s.disabled]}
          >
            {exporting ? <ActivityIndicator color="#fff" /> : <Text style={s.exportText}>Exportar CSV</Text>}
          </Pressable>
          {localOnly ? (
            <Text style={[s.muted, { color: colors.textMuted }]}>{`${READ_ONLY_REPORTS_TEXT} ${needsNetworkNotice('exportar o relatório em CSV')}`}</Text>
          ) : isOffline ? (
            <Text style={[s.muted, { color: colors.textMuted }]}>
              Exportar CSV precisa de internet. Os números acima continuam disponíveis para consulta.
            </Text>
          ) : null}
          {isOffline && offlineAction ? <OfflineNotice message={offlineAction} /> : null}
        </>
      ) : null}
      <NoticeDialog notice={notice} onClose={closeNotice} />
    </Screen>
  );
}

function Metric({ label, value, color, colors }: { label: string; value: string; color: string; colors: typeof palette.light }) {
  return (
    <View style={[s.metric, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text style={[s.muted, { color: colors.textMuted }]}>{label}</Text>
      <Text style={[s.metricValue, { color }]}>{value}</Text>
    </View>
  );
}

function Info({ label, value, c }: { label: string; value: string; c: typeof palette.light }) {
  return (
    <View style={s.info}>
      <Text style={[s.muted, { color: c.textMuted }]}>{label}</Text>
      <Text style={[s.infoValue, { color: c.text }]}>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -.8 },
  muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  period: { borderWidth: 1, borderRadius: radius.component, padding: 12, flexDirection: 'row', alignItems: 'center' },
  periodCenter: { flex: 1, alignItems: 'center' },
  arrow: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, paddingHorizontal: 10 },
  periodLabel: { fontFamily: 'Inter_400Regular', fontSize: 11 },
  periodValue: { fontFamily: 'Inter_700Bold', fontSize: 13 },
  staleBanner: { borderWidth: 1, borderRadius: radius.component, padding: 12, gap: 4 },
  staleBadge: { fontFamily: 'Inter_800ExtraBold', fontSize: 12, textTransform: 'uppercase', letterSpacing: .4 },
  cards: { flexDirection: 'row', gap: 10 },
  metric: { flex: 1, borderWidth: 1, borderRadius: radius.component, padding: 14, gap: 8 },
  metricValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 18 },
  hero: { borderRadius: radius.card, padding: 20, gap: 8 },
  heroLabel: { fontFamily: 'Inter_500Medium', fontSize: 13 },
  heroValue: { fontFamily: 'Inter_800ExtraBold', fontSize: 30 },
  section: { fontFamily: 'Inter_700Bold', fontSize: 19, marginTop: 4 },
  card: { borderWidth: 1, borderRadius: radius.component, padding: 16, gap: 14 },
  summary: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  info: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  infoValue: { fontFamily: 'Inter_700Bold', fontSize: 14, textAlign: 'right', flexShrink: 1 },
  retry: { minHeight: 44, borderWidth: 1, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  retryText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  export: { minHeight: 52, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  exportText: { color: '#fff', fontFamily: 'Inter_700Bold', fontSize: 16 },
  disabled: { opacity: .6 },
});
