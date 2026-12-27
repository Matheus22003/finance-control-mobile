import { Link, Stack } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { palette } from '@/constants/Colors';
import { useColorScheme } from '@/components/useColorScheme';

/**
 * Item 14 — decisão escrita sobre o +not-found (B3 do parecer da QA Release):
 *
 * - Este ecrã é a rota genérica de «endereço que não existe». Não mostra nenhum dado da conta
 *   (nem da cache local): não há saldo, lançamento, dívida nem relatório para ficar desatualizado.
 * - Por isso NÃO leva o selo «Desatualizado desde …». Um selo de dados desatualizados num ecrã que
 *   não mostra dados diria ao utilizador algo que não é verdade. O selo vive no `<Screen>`, e é
 *   aí que todas as telas de dados o mostram (inclusive na sessão local aberta sem internet).
 * - A saída existe sempre: o link para «/» leva às abas quando há sessão (inclusive a sessão
 *   local) ou ao login quando não há. Por isso este ecrã também não precisa do botão extra que
 *   Configurações ganhou na sessão local.
 * - Fica em português, como o resto do app; o texto e o destino do link são cobertos por teste.
 */
export const NOT_FOUND_TITLE = 'Tela não encontrada';
export const NOT_FOUND_MESSAGE = 'Esta tela não existe.';
export const NOT_FOUND_HOME_LABEL = 'Ir para o início';

export default function NotFoundScreen() {
  const colors = palette[useColorScheme() ?? 'light'];
  return (
    <>
      <Stack.Screen options={{ title: NOT_FOUND_TITLE }} />
      <View style={[styles.container, { backgroundColor: colors.canvas }]}>
        <Text style={[styles.title, { color: colors.text }]}>{NOT_FOUND_MESSAGE}</Text>

        <Link href="/" accessibilityRole="link" accessibilityLabel={NOT_FOUND_HOME_LABEL} style={styles.link}>
          <Text style={[styles.linkText, { color: colors.primary }]}>{NOT_FOUND_HOME_LABEL}</Text>
        </Link>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  title: {
    fontFamily: 'Inter_700Bold',
    fontSize: 20,
  },
  link: {
    marginTop: 15,
    paddingVertical: 15,
  },
  linkText: {
    fontFamily: 'Inter_700Bold',
    fontSize: 15,
  },
});
