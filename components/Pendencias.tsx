import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useColorScheme } from '@/components/useColorScheme';
import { money } from '@/core/finance/money';
import type { OfflineConflict, OfflineItem } from '@/core/offline/types';
import { isConflictItem, offlineStatusLabel, pendingCardSubtitle, pendingSubtitle, pendingTitle } from '@/core/offline/view';
import { palette, radius } from '@/constants/Colors';

export type PendenciasConflictTarget = { itemId: string; operation: 'edit' | 'remove'; conflict: OfflineConflict };

/** Altura/largura do botão-ícone: a mesma do símbolo do Brand (36 dp), para a linha do cabeçalho não ganhar altura quando o ícone aparece. */
const ICON_SIZE = 36;

/** Símbolo do ícone de Pendências: o mesmo conjunto de ícones do app (barra de abas e Início). */
const pendenciaSymbol: SymbolViewProps['name'] = { ios: 'checklist', android: 'pending_actions', web: 'pending_actions' };

/**
 * Ícone discreto de Pendências, no canto superior direito da tela de Finanças, na mesma linha do
 * Brand. Só existe quando há pendência visível (`count > 0`): sem pendência não ocupa espaço nem
 * aparece. O contador (badge) mostra a mesma contagem que a lista entrega ao toque. O ícone vive
 * na linha fixa do cabeçalho, fora do fluxo dos lançamentos: quando entra ou sai, nada abaixo se
 * move. O rótulo acessível diz o que faz e quantos: «Pendências (n)».
 */
export function PendenciasIcone({ count, expanded, onPress }: { count: number; expanded?: boolean; onPress: () => void }) {
  const colors = palette[useColorScheme() ?? 'light'];
  if (count <= 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Pendências (${count})`}
      accessibilityHint="Abre a lista de pendências."
      accessibilityState={{ expanded: expanded === true }}
      hitSlop={8}
      onPress={onPress}
      testID="pendencias-icone"
      style={[s.iconButton, { borderColor: colors.border }]}
    >
      <SymbolView name={pendenciaSymbol} size={19} tintColor={colors.primary} accessible={false} />
      <View pointerEvents="none" style={[s.iconBadge, { backgroundColor: colors.primary, borderColor: colors.canvas }]}>
        <Text style={[s.iconBadgeText, { color: colors.onPrimary }]}>{count}</Text>
      </View>
    </Pressable>
  );
}

type PendenciasListaProps = {
  visible: boolean;
  /** Itens que a lista desenha, com o estado atual de cada um (o mesmo conjunto do contador). */
  items: OfflineItem[];
  /** A última verificação de rede falhou (modo offline real). */
  offline: boolean;
  onClose: () => void;
  onRetry: (id: string) => void;
  onDiscard: (item: OfflineItem) => void;
  onResolveConflict: (target: PendenciasConflictTarget) => void;
};

/**
 * Lista de Pendências que abre ao tocar no ícone. É uma camada sobreposta ANCORADA (posição
 * absoluta, fora do fluxo e fora do ScrollView): abrir ou fechar não mexe em nada do que está por
 * baixo e a lista não rola com a página. Não é um Modal: o resto da app continua a responder a
 * toques (o hospedeiro é `box-none`; só o cartão da lista recebe toques). Mostra tudo o que o
 * contador conta, com o estado atual de cada lançamento (aguardando sincronizar, enviando, não
 * sincronizou, conflito), a mensagem de erro quando falhou e as mesmas ações que já existiam
 * (Tentar de novo, Descartar, Resolver conflito). A lista acompanha a fila ao vivo: quando um item
 * sai (confirmado ou descartado), some daqui; quando não resta nenhum, diz que não há pendência no
 * momento. Fecha pelo botão visível «Fechar».
 */
export function PendenciasLista({ visible, items, offline, onClose, onRetry, onDiscard, onResolveConflict }: PendenciasListaProps) {
  const colors = palette[useColorScheme() ?? 'light'];
  if (!visible) return null;
  return (
    <View pointerEvents="box-none" style={s.host}>
      <View
        testID="pendencias-lista"
        accessibilityViewIsModal={false}
        importantForAccessibility="yes"
        style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}
      >
        <View style={s.sheetHead}>
          <Text accessibilityRole="header" style={[s.heading, { color: colors.text }]}>{items.length > 0 ? `Pendências (${items.length})` : 'Pendências'}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Fechar pendências"
            onPress={onClose}
            hitSlop={8}
            style={[s.closeButton, { borderColor: colors.borderStrong, backgroundColor: colors.surface }]}
          >
            <Text style={[s.closeText, { color: colors.text }]}>Fechar</Text>
          </Pressable>
        </View>
        {items.length === 0 ? (
          <Text style={[s.muted, { color: colors.textMuted }]}>Nenhuma pendência no momento.</Text>
        ) : (
          <>
            <Text style={[s.muted, { color: colors.textMuted }]}>{pendingCardSubtitle(items, offline)}</Text>
            <ScrollView style={s.list} contentContainerStyle={s.listContent} keyboardShouldPersistTaps="handled">
              {items.map(item => {
                const failed = item.status === 'failed';
                const conflicted = isConflictItem(item);
                return (
                  <View key={item.id} style={[s.item, { borderTopColor: colors.border }]}>
                    <View style={s.itemTop}>
                      <View style={{ flex: 1 }}>
                        <Text style={[s.name, { color: colors.text }]}>{pendingTitle(item)}</Text>
                        <Text style={[s.muted, { color: colors.textMuted }]}>{pendingSubtitle(item, money)}</Text>
                      </View>
                      <View style={[s.badge, { borderColor: failed ? colors.danger : colors.border, backgroundColor: failed ? colors.surfaceMuted : colors.primarySoft }]}>
                        <Text style={[s.badgeText, { color: failed ? colors.danger : colors.primary }]}>{conflicted ? 'conflito' : offlineStatusLabel[item.status]}</Text>
                      </View>
                    </View>
                    {failed && item.error ? <Text style={[s.itemError, { color: colors.danger }]}>{item.error}</Text> : null}
                    {conflicted ? (
                      <View style={s.actions}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Resolver conflito: ${pendingTitle(item)}`}
                          onPress={() => onResolveConflict({ itemId: item.id, operation: item.op === 'delete' ? 'remove' : 'edit', conflict: item.conflict! })}
                          style={[s.action, { backgroundColor: colors.primary }]}
                        >
                          <Text style={[s.actionText, { color: colors.onPrimary }]}>Resolver conflito</Text>
                        </Pressable>
                      </View>
                    ) : failed ? (
                      <View style={s.actions}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Tentar de novo: ${pendingTitle(item)}`}
                          onPress={() => onRetry(item.id)}
                          style={[s.action, { backgroundColor: colors.primary }]}
                        >
                          <Text style={[s.actionText, { color: colors.onPrimary }]}>Tentar de novo</Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Descartar: ${pendingTitle(item)}`}
                          onPress={() => onDiscard(item)}
                          style={[s.action, { borderColor: colors.borderStrong, backgroundColor: colors.surface }]}
                        >
                          <Text style={[s.actionText, { color: colors.text }]}>Descartar</Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
          </>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  iconButton: { height: ICON_SIZE, width: ICON_SIZE, borderRadius: ICON_SIZE / 2, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  iconBadge: { position: 'absolute', top: -4, right: -4, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: radius.pill, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  iconBadgeText: { fontFamily: 'Inter_800ExtraBold', fontSize: 10, lineHeight: 13 },
  // Hospedeiro da camada: cobre a área do ecrã só para ancorar o cartão no canto superior direito.
  // `box-none` deixa todos os toques fora do cartão passarem para o conteúdo por baixo.
  host: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'flex-end', paddingTop: 62, paddingRight: 16, paddingLeft: 24 },
  sheet: { width: '100%', maxWidth: 340, maxHeight: '72%', borderWidth: 1, borderRadius: radius.component, padding: 16, gap: 12, elevation: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.18, shadowRadius: 18 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  heading: { fontFamily: 'Inter_700Bold', fontSize: 16, flexShrink: 1 },
  closeButton: { minHeight: 38, borderWidth: 1, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  closeText: { fontFamily: 'Inter_700Bold', fontSize: 13 },
  list: { flexGrow: 0 },
  listContent: { paddingBottom: 2 },
  muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19 },
  name: { fontFamily: 'Inter_700Bold', fontSize: 14 },
  item: { borderTopWidth: 1, paddingTop: 12, paddingBottom: 12, gap: 8 },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  itemError: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 },
  badge: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4 },
  badgeText: { fontFamily: 'Inter_700Bold', fontSize: 11 },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1, minHeight: 42, borderRadius: radius.control, borderWidth: 1, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  actionText: { fontFamily: 'Inter_700Bold', fontSize: 13 },
});
