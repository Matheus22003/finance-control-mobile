import { Children, isValidElement } from 'react';
import { router } from 'expo-router';
import { describe, expect, it, vi } from 'vitest';

import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { MobileTabBar } from '../components/MobileTabBar';

vi.mock('expo-router', () => ({
  router: { push: vi.fn() },
}));

vi.mock('expo-symbols', () => ({ SymbolView: 'SymbolView' }));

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
  accessibilityState?: { selected: boolean };
  children?: React.ReactNode;
  style?: { minHeight: number; gap: number } | [{ top: number; height: number }, object];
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
  it.each([0, 16, 24, 48, 56])('reserves the reported bottom inset (%i dp) exactly once', bottom => {
    const { props } = createTabBarProps();
    const tabBar = MobileTabBar({ ...props, insets: { ...props.insets, bottom } });
    const [, layout] = tabBar.props.style;
    expect(layout).toMatchObject({ height: 103 + bottom, paddingBottom: 10 + bottom });

    const create = findTabButton(tabBar, 'Adicionar lançamento');
    expect(create.props.style).toEqual([expect.objectContaining({ top: 0, height: 54 }), expect.anything()]);

    const tab = findTabButton(tabBar, 'Finanças');
    const [, label] = Children.toArray(tab.props.children);
    expect(isValidElement<{ allowFontScaling?: boolean }>(label) && label.props.allowFontScaling).not.toBe(false);
    expect(tab.props.style).toMatchObject({ minHeight: 48, gap: 2 });
  });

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

  it('uses equally sized decorative icons and preserves the add action', () => {
    const { props, navigateToTab } = createTabBarProps();
    const tabBar = MobileTabBar(props);
    for (const label of ['Início', 'Finanças']) {
      const tab = findTabButton(tabBar, label);
      const [icon] = Children.toArray(tab.props.children);
      expect(isValidElement(icon) && icon.props).toMatchObject({ size: 20, accessible: false });
    }
    expect(findTabButton(tabBar, 'Início').props.accessibilityState).toEqual({ selected: true });
    findTabButton(tabBar, 'Adicionar lançamento').props.onPress?.();
    expect(router.push).toHaveBeenCalledWith('/create');
    expect(navigateToTab).not.toHaveBeenCalled();
  });
  it('does not navigate when the tabPress event is prevented', () => {
    const { props, emit, navigateToTab } = createTabBarProps(true);
    const financesButton = findTabButton(MobileTabBar(props), 'Finanças');

    financesButton.props.onPress?.();

    expect(emit).toHaveBeenCalledOnce();
    expect(navigateToTab).not.toHaveBeenCalled();
  });
});
