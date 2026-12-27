import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { Platform } from 'react-native';
import { useEffect, useRef } from 'react';

import { useAuth } from '@/core/auth/auth-context';
import { getInstallationId } from '@/core/auth/secure-session';
import { initializePushNotifications, type PushRegistration as PushRegistrationHandle } from '@/core/notifications/push';
import { useNotifyRefreshHint } from '@/core/refresh/refresh-context';

/**
 * Registers the authenticated device for Expo Push notifications and forwards
 * notification routes and foreground hints into the app navigation and refresh loop.
 */
export function PushRegistration() {
  const router = useRouter();
  const { accessToken, isRestoring, isLocalOnly } = useAuth();
  const notifyRefreshHint = useNotifyRefreshHint();
  const routerRef = useRef(router);
  const notifyRefreshHintRef = useRef(notifyRefreshHint);
  routerRef.current = router;
  notifyRefreshHintRef.current = notifyRefreshHint;
  const registrationRef = useRef<PushRegistrationHandle | null>(null);

  useEffect(() => {
    let active = true;
    const cleanup = () => {
      active = false;
      const registration = registrationRef.current;
      registrationRef.current = null;
      void registration?.unregister().catch(() => undefined);
    };

    // Item 14: na sessão local (aberta sem rede) não há token de verdade, logo não há registo de push.
    if (isRestoring || !accessToken || isLocalOnly) return cleanup;

    void (async () => {
      try {
        const registration = await initializePushNotifications({
          accessToken,
          installationId: await getInstallationId(),
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
          appVersion: Constants.expoConfig?.version ?? '1.0.0',
          onRoute: target => routerRef.current.push(target as never),
          onError: reason => console.warn(`[push] registration unavailable: ${reason}`),
          // Push is only a hint; bump the refresh revision so focused screens reread canonical BFF state.
          onHint: () => {
            notifyRefreshHintRef.current();
          },
        });

        if (!active) await registration?.unregister();
        else registrationRef.current = registration;
      } catch {
        // Push registration is optional and must not block authenticated app startup.
      }
    })();

    return cleanup;
  }, [accessToken, isLocalOnly, isRestoring]);

  return null;
}
