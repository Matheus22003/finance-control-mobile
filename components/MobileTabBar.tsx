import { router } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { palette } from '@/constants/Colors';
import { useColorScheme } from '@/components/useColorScheme';

const labels: Record<string, string> = { index: 'Início', finances: 'Finanças', reports: 'Relatórios', debts: 'Dívidas', friends: 'Amigos' };
const iconSize = 20;
const createOverhang = 25;
const barHeight = 78 + createOverhang;
const barBottomSpacing = 10;
const icons: Record<string, SymbolViewProps['name']> = {
  index: { ios: 'house', android: 'home', web: 'home' },
  finances: { ios: 'wallet.bifold', android: 'account_balance_wallet', web: 'account_balance_wallet' },
  reports: { ios: 'chart.bar', android: 'bar_chart', web: 'bar_chart' },
  debts: { ios: 'creditcard', android: 'credit_card', web: 'credit_card' },
  friends: { ios: 'person.2', android: 'group', web: 'group' },
};

export function MobileTabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const c = palette[useColorScheme() ?? 'light'];
  return (
    <View style={[styles.bar, {
      backgroundColor: c.canvas,
      height: barHeight + insets.bottom,
      paddingBottom: barBottomSpacing + insets.bottom,
    }]}>
      <View pointerEvents="none" style={[styles.barSurface, { backgroundColor: c.surface, borderTopColor: c.border }]} />
      {state.routes.map((route, index) => {
        const focused = state.index === index;
        const options = descriptors[route.key].options;
        const handlePress = () => {
          const event = emitter.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });

          if (!focused && !event.defaultPrevented) {
            navigateToTab(route.key);
          }
        };

        return (
          <Pressable
            key={route.key}
            accessibilityRole="button"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={options.tabBarAccessibilityLabel ?? labels[route.name]}
            onPress={handlePress}
            style={styles.item}
          >
            <SymbolView name={icons[route.name]} size={iconSize}
              tintColor={focused ? c.primary : c.textMuted} accessible={false} />
            <Text style={[styles.label, { color: focused ? c.primary : c.textMuted }]}>
              {labels[route.name]}
            </Text>
          </Pressable>
        );
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Adicionar lançamento"
        onPress={() => router.push('/create')}
        style={[styles.create, { backgroundColor: c.primary, borderColor: c.canvas }]}
      >
        <View style={styles.plusMark} pointerEvents="none">
          <View style={styles.plusVertical} />
          <View style={styles.plusHorizontal} />
        </View>
      </Pressable>
    </View>
  );
}
const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-around', paddingHorizontal: 3, position: 'relative' },
  barSurface: { position: 'absolute', top: createOverhang, bottom: 0, left: 0, right: 0, borderTopWidth: 1 },
  item: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', gap: 2 },
  label: { fontFamily: 'Inter_700Bold', fontSize: 10 },
  create: { position: 'absolute', left: '50%', top: 0, marginLeft: -27, height: 54, width: 54, borderRadius: 27, borderWidth: 5, alignItems: 'center', justifyContent: 'center', elevation: 3 },
  plusMark: { position: 'relative', width: iconSize, height: iconSize },
  plusVertical: { position: 'absolute', top: 0, left: 8.5, width: 3, height: iconSize, borderRadius: 2, backgroundColor: '#fff' },
  plusHorizontal: { position: 'absolute', top: 8.5, left: 0, width: iconSize, height: 3, borderRadius: 2, backgroundColor: '#fff' },
});
