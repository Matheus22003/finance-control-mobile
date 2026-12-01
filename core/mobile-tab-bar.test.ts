import { Children, isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { MobileTabBar } from '../components/MobileTabBar';

vi.mock('expo-router', () => ({
  router: { push: vi.fn() },
}));

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles },
  Text: 'Text',
  View: 'View',
}));

vi.mock('@/components/useColorScheme', () => ({
  useColorScheme: () => 'light',
}));

type TabButtonProps = {
  accessibilityLabel?: string;
  onPress?: () => void;
};

function createTabBarProps(defaultPrevented = false) {
  const emit = vi.fn(() => ({ defaultPrevented }));
  const navigateToTab = vi.fn();
  const props = {
    state: {
      index: 0,
      routes: [
        { key: 'home-key', name: 'index' },
        { key: 'finances-key', name: 'finances' },
      ],
    },
    descriptors: {
      'home-key': { options: {} },
      'finances-key': { options: {} },
    },
    emitter: { emit },
    navigateToTab,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as BottomTabBarProps;

  return { props, emit, navigateToTab };
}

function findTabButton(tabBar: ReturnType<typeof MobileTabBar>, label: string) {
  const button = Children.toArray(tabBar.props.children).find(
    child =>
      isValidElement<TabButtonProps>(child) &&
      child.type === 'Pressable' &&
      child.props.accessibilityLabel === label,
  );

  if (!isValidElement<TabButtonProps>(button)) {
    throw new Error(`Could not find tab button "${label}".`);
  }

  return button;
}

describe('MobileTabBar', () => {
  it('emits tabPress and navigates using the SDK route key', () => {
    const { props, emit, navigateToTab } = createTabBarProps();
    const financesButton = findTabButton(MobileTabBar(props), 'Finanças');

    financesButton.props.onPress?.();

    expect(emit).toHaveBeenCalledWith({
      type: 'tabPress',
      target: 'finances-key',
      canPreventDefault: true,
    });
    expect(navigateToTab).toHaveBeenCalledWith('finances-key');
  });

  it('does not navigate when the tabPress event is prevented', () => {
    const { props, emit, navigateToTab } = createTabBarProps(true);
    const financesButton = findTabButton(MobileTabBar(props), 'Finanças');

    financesButton.props.onPress?.();

    expect(emit).toHaveBeenCalledOnce();
    expect(navigateToTab).not.toHaveBeenCalled();
  });
});
