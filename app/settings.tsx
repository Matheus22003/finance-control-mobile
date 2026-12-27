import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { Brand } from '@/components/Brand';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { NoticeDialog, useNoticeDialog } from '@/components/NoticeDialog';
import { Screen } from '@/components/Screen';
import { useColorScheme } from '@/components/useColorScheme';
import { useAuth } from '@/core/auth/auth-context';
import { formatSyncedAt, OPEN_OFFLINE_NO_DATA_MESSAGE } from '@/core/offline/local-data-context';
import { palette, radius } from '@/constants/Colors';

/** Texto do risco visível na própria opção (O3): diz o que acontece, não uma advertência genérica. */
export const OFFLINE_OPTION_LABEL = 'Abrir o app sem internet';
export const OFFLINE_RISK_TEXT =
  'Com a opção ligada, quem tiver este aparelho desbloqueado vê os dados locais guardados pelo app (saldo, lançamentos, relatórios, dívidas e amigos), mesmo sem saber a sua senha.';
export const OFFLINE_GAIN_TEXT =
  'Com a opção ligada, ao abrir o app sem internet você entra com os últimos dados guardados neste aparelho, com o selo «Desatualizado desde …» até a internet voltar. Quando a internet volta, o app sincroniza e atualiza os dados.';
export const OFFLINE_CLEANUP_TEXT =
  'Desligar esta opção, ou sair da conta, apaga os dados locais de leitura guardados neste aparelho. Os lançamentos ainda não enviados continuam guardados e são enviados quando você entrar de novo nesta conta com internet.';
export const OFFLINE_ON_STATUS = 'Ligada: sem internet, o app abre com os dados locais e o selo de desatualizado.';
export const OFFLINE_OFF_STATUS = 'Desligada: sem internet, o app pede login como hoje.';
export const OFFLINE_CONFIRM_TITLE = 'Ligar «abrir sem internet»?';
export const OFFLINE_CONFIRM_MESSAGE =
  'Com a opção ligada, quem tiver este aparelho desbloqueado vê os dados locais do app, mesmo sem saber a sua senha. Você pode desligar quando quiser; desligar apaga esses dados do aparelho.';
/** B1: ligar guarda os dados desta conta neste aparelho antes de a opção valer. */
export const OFFLINE_SAVING_TEXT = 'Guardando os dados desta conta neste aparelho…';
/** B3: saída garantida do ecrã de Configurações quando não há histórico para voltar. */
export const SETTINGS_HOME_LABEL = 'Ir para o início';

/**
 * Item 14 — configurações da conta (atrás do guard de autenticação: sem sessão não abre).
 * A opção «abrir o app sem internet» nasce desligada e só existe depois de logado.
 */
export default function Settings() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { accessToken, isRestoring, isLocalOnly, openOfflineEnabled, lastSyncedAt, setOpenOffline, renewSession, user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notice, showNotice, closeNotice] = useNoticeDialog();

  if (isRestoring) return null;
  if (!accessToken || !user) return <Redirect href="/login" />;

  async function onToggle(next: boolean) {
    if (busy) return;
    if (next) {
      setConfirmEnable(true);
      return;
    }
    setBusy(true);
    try {
      await setOpenOffline(false);
    } finally {
      setBusy(false);
    }
  }

  async function confirmEnableOption() {
    setConfirmEnable(false);
    setBusy(true);
    try {
      const enabled = await setOpenOffline(true);
      // B1: sem dados guardados a opção não liga; o aviso diz a verdade (não finge que guardou).
      if (enabled === false) showNotice('Não deu para ligar agora', OPEN_OFFLINE_NO_DATA_MESSAGE);
    } catch {
      showNotice('Não deu para ligar agora', OPEN_OFFLINE_NO_DATA_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  /**
   * B3: na sessão local não há garantia de histórico (o app pode ter reaberto neste ecrã): só
   * volta se houver para onde voltar; o botão «Ir para o início» abaixo é a saída sempre disponível.
   */
  function leave() {
    if (typeof router.canGoBack === 'function' && router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/');
  }

  async function checkNow() {
    if (checking) return;
    setChecking(true);
    try {
      await renewSession();
    } finally {
      setChecking(false);
    }
  }

  const syncedLabel = formatSyncedAt(lastSyncedAt);

  return (
    <Screen>
      <Brand />
      <Pressable accessibilityRole="button" accessibilityLabel="Voltar" onPress={leave} style={styles.back}>
        <Text style={[styles.backText, { color: colors.primary }]}>‹ Voltar</Text>
      </Pressable>
      <View>
        <Text style={[styles.title, { color: colors.text }]}>Configurações</Text>
        <Text style={[styles.muted, { color: colors.textMuted }]}>Preferências desta conta neste aparelho.</Text>
      </View>

      {isLocalOnly ? (
        // B3: saída garantida na sessão local (aberta sem internet), mesmo sem histórico para voltar.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={SETTINGS_HOME_LABEL}
          onPress={() => router.replace('/')}
          style={[styles.button, { borderColor: colors.primary, backgroundColor: colors.primary }]}
        >
          <Text style={[styles.primaryButtonText, { color: colors.onPrimary }]}>{SETTINGS_HOME_LABEL}</Text>
        </Pressable>
      ) : null}

      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Text style={[styles.section, { color: colors.text }]}>Sem internet</Text>
        <View style={styles.row}>
          <Text style={[styles.optionLabel, { color: colors.text }]}>{OFFLINE_OPTION_LABEL}</Text>
          <Switch
            accessibilityLabel={OFFLINE_OPTION_LABEL}
            value={openOfflineEnabled}
            disabled={busy}
            onValueChange={value => void onToggle(value)}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
            thumbColor={colors.surface}
          />
        </View>
        <Text style={[styles.state, { color: openOfflineEnabled ? colors.primary : colors.textMuted }]}>
          {openOfflineEnabled ? OFFLINE_ON_STATUS : OFFLINE_OFF_STATUS}
        </Text>
        {busy && !openOfflineEnabled ? (
          <Text accessibilityLiveRegion="polite" style={[styles.muted, { color: colors.textMuted }]}>{OFFLINE_SAVING_TEXT}</Text>
        ) : null}
        {openOfflineEnabled && syncedLabel ? (
          <Text style={[styles.muted, { color: colors.textMuted }]}>{`Última sincronização: ${syncedLabel}`}</Text>
        ) : null}
        <Text style={[styles.muted, { color: colors.textMuted }]}>{OFFLINE_GAIN_TEXT}</Text>
        <View style={[styles.risk, { backgroundColor: colors.surfaceMuted, borderColor: colors.warning }]}>
          <Text style={[styles.riskTitle, { color: colors.warning }]}>O que você precisa saber</Text>
          <Text style={[styles.riskText, { color: colors.text }]}>{OFFLINE_RISK_TEXT}</Text>
          <Text style={[styles.muted, { color: colors.textMuted }]}>{OFFLINE_CLEANUP_TEXT}</Text>
        </View>
        {isLocalOnly ? (
          <>
            <Text style={[styles.muted, { color: colors.textMuted }]}>
              Você abriu o app sem internet com os dados locais. Ligue a internet e verifique para sincronizar.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Tentar atualizar agora"
              disabled={checking}
              accessibilityState={{ disabled: checking }}
              onPress={() => void checkNow()}
              style={[styles.button, { borderColor: colors.borderStrong, backgroundColor: colors.surface }, checking && styles.disabled]}
            >
              {checking ? <ActivityIndicator color={colors.primary} /> : <Text style={[styles.buttonText, { color: colors.primary }]}>Tentar atualizar agora</Text>}
            </Pressable>
          </>
        ) : null}
      </View>

      <NoticeDialog notice={notice} onClose={closeNotice} />
      <ConfirmDialog
        visible={confirmEnable}
        title={OFFLINE_CONFIRM_TITLE}
        message={OFFLINE_CONFIRM_MESSAGE}
        confirmLabel="Ligar"
        cancelLabel="Cancelar"
        onConfirm={() => void confirmEnableOption()}
        onCancel={() => setConfirmEnable(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  back: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  backText: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  title: { fontFamily: 'Inter_800ExtraBold', fontSize: 28, letterSpacing: -0.8 },
  muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  card: { borderWidth: 1, borderRadius: radius.component, padding: 16, gap: 12 },
  section: { fontFamily: 'Inter_700Bold', fontSize: 18 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44 },
  optionLabel: { fontFamily: 'Inter_700Bold', fontSize: 15, flexShrink: 1 },
  state: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 },
  risk: { borderWidth: 1, borderRadius: radius.component, padding: 12, gap: 6 },
  riskTitle: { fontFamily: 'Inter_800ExtraBold', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.4 },
  riskText: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 },
  button: { minHeight: 44, borderWidth: 1, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  primaryButtonText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  disabled: { opacity: 0.6 },
});
