import { act, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'test-renderer';

import { useReducedMotion } from '@/core/ui/use-reduced-motion';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/**
 * UX-010 (critério que falha sozinho se faltar): o app respeita o movimento reduzido do sistema.
 * A preferência é lida ao montar e acompanha mudanças ao vivo; a inscrição é desfeita ao desmontar.
 */
const testState = vi.hoisted(() => ({
  initial: false as boolean,
  rejectInitial: false,
  listeners: [] as Array<(enabled: boolean) => void>,
  removeCalls: 0,
  addListenerCalls: 0,
  reads: 0,
}));

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => {
      testState.reads += 1;
      if (testState.rejectInitial) throw new Error('indisponível');
      return testState.initial;
    },
    addEventListener: (event: string, handler: (enabled: boolean) => void) => {
      if (event !== 'reduceMotionChanged') throw new Error(`evento inesperado: ${event}`);
      testState.addListenerCalls += 1;
      testState.listeners.push(handler);
      return { remove: () => { testState.removeCalls += 1; testState.listeners = testState.listeners.filter(item => item !== handler); } };
    },
  },
}));

function Probe({ onRender }: { onRender: (value: boolean) => void }) {
  onRender(useReducedMotion());
  return null;
}

const roots: Root[] = [];

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

async function render(element: ReactElement): Promise<Root> {
  const root = createRoot();
  await act(async () => {
    root.render(element);
    await flush();
  });
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount(); });
  }
  testState.initial = false;
  testState.rejectInitial = false;
  testState.listeners = [];
  testState.removeCalls = 0;
  testState.addListenerCalls = 0;
  testState.reads = 0;
});

describe('useReducedMotion (UX-010)', () => {
  it('starts without motion reduction and picks up the system preference when it arrives', async () => {
    testState.initial = true;
    const seen: boolean[] = [];
    await render(<Probe onRender={value => seen.push(value)} />);
    expect(testState.reads).toBe(1);
    // O primeiro render não espera a promessa; depois da leitura o valor do sistema manda.
    expect(seen[0]).toBe(false);
    expect(seen.at(-1)).toBe(true);
  });

  it('follows the setting while the app is open', async () => {
    testState.initial = false;
    const seen: boolean[] = [];
    await render(<Probe onRender={value => seen.push(value)} />);
    expect(seen.at(-1)).toBe(false);
    await act(async () => {
      for (const handler of [...testState.listeners]) handler(true);
      await flush();
    });
    expect(seen.at(-1)).toBe(true);
    await act(async () => {
      for (const handler of [...testState.listeners]) handler(false);
      await flush();
    });
    expect(seen.at(-1)).toBe(false);
  });

  it('keeps the switch instant when the system says reduced motion, and removes the subscription on unmount', async () => {
    testState.initial = true;
    const seen: boolean[] = [];
    const root = await render(<Probe onRender={value => seen.push(value)} />);
    expect(seen.at(-1)).toBe(true);
    expect(testState.addListenerCalls).toBe(1);
    expect(testState.removeCalls).toBe(0);
    await act(async () => { root.unmount(); });
    expect(testState.removeCalls).toBe(1);
    // Depois de desmontado, um evento atrasado do sistema não mexe em estado nenhum.
    const before = seen.length;
    for (const handler of [...testState.listeners]) handler(false);
    expect(seen.length).toBe(before);
  });

  it('stays usable when the platform cannot answer (no crash, no animation promise waiting)', async () => {
    testState.rejectInitial = true;
    const seen: boolean[] = [];
    await render(<Probe onRender={value => seen.push(value)} />);
    expect(seen.at(-1)).toBe(false);
  });
});
