import { Redirect, Tabs } from 'expo-router';
import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';

import { MobileTabBar } from '@/components/MobileTabBar';
import { useAuth } from '@/core/auth/auth-context';
import { tabTransitionOptions } from '@/core/ui/tab-transition';
import { useReducedMotion } from '@/core/ui/use-reduced-motion';

export default function TabsLayout() {
  const { accessToken, isRestoring } = useAuth();
  // UX-010: troca de aba com transição curta (TAB_TRANSITION_MS, declarado em core/ui/tab-transition)
  // e instantânea com o movimento reduzido do sistema ligado. A barra de abas continua a própria.
  const reduceMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const screenOptions = useMemo(
    () => ({ headerShown: false, ...tabTransitionOptions(reduceMotion, width) }),
    [reduceMotion, width],
  );
  if (isRestoring) return null;
  if (!accessToken) return <Redirect href="/login" />;

  return (
    <Tabs tabBar={(props) => <MobileTabBar {...props} />} screenOptions={screenOptions}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="finances" />
      <Tabs.Screen name="reports" />
      <Tabs.Screen name="debts" />
      <Tabs.Screen name="friends" />
    </Tabs>
  );
}
