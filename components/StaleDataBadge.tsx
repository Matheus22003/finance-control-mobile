import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { useColorScheme } from '@/components/useColorScheme';
import { STALE_DETAIL, staleBadgeLabel, useLocalData } from '@/core/offline/local-data-context';
import { palette, radius } from '@/constants/Colors';

/**
 * Item 14 (C2) — selo de dados desatualizados. Aparece em todas as telas, sem tocar em nada, só
 * quando o app abriu sem rede com os dados locais guardados (opção ligada). Diz de quando são os
 * dados («Desatualizado desde 27/12/2026 às 09:12»), não apenas que a rede caiu. Quando a renovação
 * com o servidor dá certo, a sessão deixa de ser local e o selo sai (C5).
 */
export function StaleDataBadge() {
  const colors = palette[useColorScheme() ?? 'light'];
  const { stale, lastSyncedAt, retry } = useLocalData();
  const [checking, setChecking] = useState(false);
  if (!stale) return null;

  async function checkNow() {
    if (checking) return;
    setChecking(true);
    try {
      await retry();
    } finally {
      setChecking(false);
    }
  }

  return (
    <View accessibilityRole="alert" testID="selo-desatualizado" style={[styles.banner, { backgroundColor: colors.surfaceMuted, borderColor: colors.warning }]}>
      <Text style={[styles.badge, { color: colors.warning }]}>{staleBadgeLabel(lastSyncedAt)}</Text>
      <Text style={[styles.detail, { color: colors.textMuted }]}>{STALE_DETAIL}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Tentar atualizar agora"
        accessibilityState={{ disabled: checking }}
        disabled={checking}
        onPress={() => void checkNow()}
        style={[styles.button, { borderColor: colors.borderStrong, backgroundColor: colors.surface }, checking && styles.disabled]}
      >
        {checking ? <ActivityIndicator color={colors.primary} /> : <Text style={[styles.buttonText, { color: colors.primary }]}>Tentar atualizar agora</Text>}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { borderWidth: 1, borderRadius: radius.component, padding: 12, gap: 6 },
  badge: { fontFamily: 'Inter_800ExtraBold', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.4 },
  detail: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  button: { minHeight: 44, borderWidth: 1, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  disabled: { opacity: 0.6 },
});
