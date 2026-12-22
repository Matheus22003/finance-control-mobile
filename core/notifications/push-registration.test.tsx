import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'test-renderer';

type AppStateStatus = 'active' | 'background' | 'inactive' | 'extension' | 'unknown';

const testState = vi.hoisted(() => ({
  accessToken: 'token-1' as string | null,
  isRestoring: false,
  user: { id: 'u1', displayName: 'QA2 Teste', email: 'qa2@example.invalid' },
  appState: 'active' as AppStateStatus,
  appStateListeners: new Set<(nextState: AppStateStatus) => void>(),
  focused: true,
  focusListeners: new Set<(focused: boolean) => void>(),
  routerPush: vi.fn(),
  getDashboard: vi.fn(),
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  getExpoPushTokenAsync: vi.fn(),
  getLastNotificationResponseAsync: vi.fn(),
  clearLastNotificationResponseAsync: vi.fn(),
  notificationResponseListener: vi.fn(),
  notificationReceivedListener: vi.fn(),
  removeResponseListener: vi.fn(),
  removeReceivedListener: vi.fn(),
  registerMobileDevice: vi.fn(),
  unregisterMobileDevice: vi.fn(),
  getInstallationId: vi.fn(),
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  const host = (name: string) => (props: { children?: ReactNode; [key: string]: unknown }) =>
    React.createElement(name, props, props.children);

  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: vi.fn() },
    AppState: {
      get currentState() {
        return testState.appState;
      },
      addEventListener: (event: string, listener: (state: AppStateStatus) => void) => {
        if (event === 'change') testState.appStateListeners.add(listener);
        return {
          remove: () => {
            testState.appStateListeners.delete(listener);
          },
        };
      },
    },
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    RefreshControl: host('RefreshControl'),
    StyleSheet: { create: (styles: Record<string, unknown>) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    router: { push: testState.routerPush },
    useRouter: () => ({ push: testState.routerPush }),
    useFocusEffect: (effect: () => undefined | void | (() => void)) => {
      const [focused, setFocused] = React.useState(testState.focused);
      React.useEffect(() => {
        const listener = (next: boolean) => setFocused(next);
        testState.focusListeners.add(listener);
        return () => {
          testState.focusListeners.delete(listener);
        };
      }, []);
      React.useEffect(() => {
        if (!focused) return;
        return effect();
      }, [effect, focused]);
    },
  };
});

vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-constants', () => ({
  default: {
    expoConfig: { version: '1.0.1', extra: { eas: { projectId: 'project-id' } } },
  },
}));
vi.mock('expo-notifications', () => ({
  getPermissionsAsync: testState.getPermissionsAsync,
  requestPermissionsAsync: testState.requestPermissionsAsync,
  getExpoPushTokenAsync: testState.getExpoPushTokenAsync,
  addNotificationResponseReceivedListener: testState.notificationResponseListener,
  addNotificationReceivedListener: testState.notificationReceivedListener,
  getLastNotificationResponseAsync: testState.getLastNotificationResponseAsync,
  clearLastNotificationResponseAsync: testState.clearLastNotificationResponseAsync,
}));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('@/components/Brand', () => ({ Brand: () => null }));
vi.mock('@/components/Screen', async () => {
  const React = await import('react');
  return {
    Screen: ({ children }: { children?: ReactNode }) => React.createElement('Screen', null, children),
  };
});
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/core/api/mobile-device-api', () => ({
  registerMobileDevice: testState.registerMobileDevice,
  unregisterMobileDevice: testState.unregisterMobileDevice,
  sendMobilePushTest: vi.fn(),
}));
vi.mock('@/core/notifications/push-test-availability', () => ({ isPushTestEnabled: () => false }));
vi.mock('@/core/api/finance-api', () => ({
  getDashboard: testState.getDashboard,
}));
vi.mock('@/core/auth/secure-session', () => ({
  getInstallationId: testState.getInstallationId,
}));
vi.mock('@/core/auth/auth-context', () => ({
  useAuth: () => ({
    accessToken: testState.accessToken,
    isRestoring: testState.isRestoring,
    user: testState.user,
    signOut: vi.fn(),
    authorizedRequest: async <T,>(op: (token: string) => Promise<T>) => {
      if (!testState.accessToken) throw new Error('No token');
      return op(testState.accessToken);
    },
  }),
}));

import Home from '@/app/(tabs)/index';
import { resetHandledNotificationResponsesForTests } from '@/core/notifications/push';
import { PushRegistration } from '@/core/notifications/push-registration';
import { RefreshProvider } from '@/core/refresh/refresh-context';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(globalThis, { __DEV__: false });

const roots: Root[] = [];

async function flushMicrotasks(ticks = 6) {
  for (let index = 0; index < ticks; index += 1) {
    await Promise.resolve();
  }
}

describe('PushRegistration integration with RefreshProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHandledNotificationResponsesForTests();
    testState.accessToken = 'token-1';
    testState.isRestoring = false;
    testState.appState = 'active';
    testState.focused = true;
    testState.appStateListeners.clear();
    testState.focusListeners.clear();
    testState.getDashboard.mockReset();
    testState.routerPush.mockReset();
    testState.getPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true });
    testState.requestPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true });
    testState.getExpoPushTokenAsync.mockResolvedValue({ data: 'ExponentPushToken[test]' });
    testState.getLastNotificationResponseAsync.mockResolvedValue(null);
    testState.clearLastNotificationResponseAsync.mockResolvedValue(undefined);
    testState.notificationResponseListener.mockReturnValue({ remove: testState.removeResponseListener });
    testState.notificationReceivedListener.mockReturnValue({ remove: testState.removeReceivedListener });
    testState.registerMobileDevice.mockResolvedValue(undefined);
    testState.unregisterMobileDevice.mockResolvedValue(undefined);
    testState.getInstallationId.mockResolvedValue('install-1');
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => {
        root.unmount();
        await flushMicrotasks();
      });
    }
  });

  it('wires push hints to dashboard refetch and avoids cold-start replay when token rotates', async () => {
    const coldStartResponse = {
      notification: {
        request: {
          identifier: 'notif-layout-1',
          content: { data: { route: '/finance' } },
        },
      },
    };
    testState.getLastNotificationResponseAsync.mockResolvedValue(coldStartResponse);
    testState.getDashboard
      .mockResolvedValueOnce({ balance: 10, totalIncome: 10, totalExpenses: 0 })
      .mockResolvedValueOnce({ balance: 20, totalIncome: 20, totalExpenses: 0 })
      .mockResolvedValueOnce({ balance: 30, totalIncome: 30, totalExpenses: 0 });

    const root = createRoot({ textComponentTypes: ['Text'], publicTextComponentTypes: ['Text'] });
    roots.push(root);

    await act(async () => {
      root.render(
        <RefreshProvider>
          <PushRegistration />
          <Home />
        </RefreshProvider>,
      );
      await flushMicrotasks();
    });

    expect(testState.registerMobileDevice).toHaveBeenCalledTimes(1);
    expect(testState.registerMobileDevice).toHaveBeenLastCalledWith('token-1', expect.objectContaining({
      installationId: 'install-1',
      platform: 'android',
      appVersion: '1.0.1',
    }));
    expect(testState.routerPush).toHaveBeenCalledTimes(1);
    expect(testState.routerPush).toHaveBeenCalledWith({ pathname: '/finances', params: undefined });
    expect(testState.clearLastNotificationResponseAsync).toHaveBeenCalledTimes(1);
    expect(testState.getDashboard).toHaveBeenCalledTimes(2);

    // Rotate token; old registration unregisters and new registration must not replay notif-layout-1.
    testState.accessToken = 'token-2';
    await act(async () => {
      root.render(
        <RefreshProvider>
          <PushRegistration />
          <Home />
        </RefreshProvider>,
      );
      await flushMicrotasks();
    });

    expect(testState.unregisterMobileDevice).toHaveBeenCalledTimes(1);
    expect(testState.unregisterMobileDevice).toHaveBeenCalledWith('token-1', { installationId: 'install-1' }, 'android');
    expect(testState.registerMobileDevice).toHaveBeenCalledTimes(2);
    expect(testState.registerMobileDevice).toHaveBeenLastCalledWith('token-2', expect.objectContaining({
      installationId: 'install-1',
    }));
    expect(testState.routerPush).toHaveBeenCalledTimes(1);
    expect(testState.getDashboard).toHaveBeenCalledTimes(2);

    // Receiving a foreground notification notifies RefreshProvider and refetches focused screens.
    const receivedHandler = testState.notificationReceivedListener.mock.calls.at(-1)?.[0];
    await act(async () => {
      receivedHandler?.({ request: { identifier: 'notif-fg-1', content: { data: {} } } });
      await flushMicrotasks();
    });

    expect(testState.getDashboard).toHaveBeenCalledTimes(3);
  });
});
