import { Inter_400Regular, Inter_500Medium, Inter_700Bold, Inter_800ExtraBold, useFonts } from '@expo-google-fonts/inter';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import 'react-native-reanimated';

import { NoticeProvider } from '@/components/DiscreetNotice';
import { AuthProvider } from '@/core/auth/auth-context';
import { PushRegistration } from '@/core/notifications/push-registration';
import { OfflineProvider } from '@/core/offline/offline-context';
import { RefreshProvider } from '@/core/refresh/refresh-context';
import { SharedPdfProvider } from '@/core/share/shared-pdf-provider';

SplashScreen.preventAutoHideAsync();
export { ErrorBoundary } from 'expo-router';

export default function RootLayout() {
  const [loaded, error] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_700Bold, Inter_800ExtraBold });

  useEffect(() => {
    if (error) throw error;
  }, [error]);
  useEffect(() => {
    if (loaded) void SplashScreen.hideAsync();
  }, [loaded]);
  if (!loaded) return null;

  return (
    <AuthProvider>
      <RefreshProvider>
        <OfflineProvider>
          <PushRegistration />
          <SharedPdfProvider>
          <NoticeProvider>
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="login" />
              <Stack.Screen name="register" />
              <Stack.Screen name="forgot-password" />
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="create" options={{ presentation: 'modal' }} />
              <Stack.Screen name="debt-create" options={{ presentation: 'modal' }} />
              <Stack.Screen name="debt/[id]" />
              <Stack.Screen name="group/[id]" />
              <Stack.Screen name="settlement" />
              <Stack.Screen name="transaction-edit" />
              <Stack.Screen name="settings" />
            </Stack>
          </NoticeProvider>
          </SharedPdfProvider>
        </OfflineProvider>
      </RefreshProvider>
    </AuthProvider>
  );
}
