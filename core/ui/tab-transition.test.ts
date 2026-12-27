import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { TAB_TRANSITION_MS, tabTransitionOptions } from '@/core/ui/tab-transition';

/**
 * UX-010 — a troca de aba dura 150–200 ms, o valor está declarado num único lugar e o movimento
 * reduzido do sistema desliga a animação por completo. O renderizador de abas da versão instalada
 * (react-navigation dentro do expo-router) lê `transitionSpec` e `sceneStyleInterpolator` das
 * opções de tela; é isso que esta suíte confere, sem depender do aparelho.
 */
describe('tab transition options (UX-010)', () => {
  it('keeps the declared duration inside the approved 150–200 ms window', () => {
    expect(TAB_TRANSITION_MS).toBeGreaterThanOrEqual(150);
    expect(TAB_TRANSITION_MS).toBeLessThanOrEqual(200);
    expect(Number.isInteger(TAB_TRANSITION_MS)).toBe(true);
  });

  it('declares the duration in a single place in the app code', () => {
    const root = resolve(__dirname, '..', '..');
    const files = ['core/ui/tab-transition.ts', 'app/(tabs)/_layout.tsx', 'app/_layout.tsx'];
    for (const file of files) {
      const source = readFileSync(resolve(root, file), 'utf8');
      const hits = source.match(/TAB_TRANSITION_MS\s*=\s*\d+/g) ?? [];
      if (file === 'core/ui/tab-transition.ts') expect(hits).toHaveLength(1);
      else expect(hits).toHaveLength(0);
    }
    // Nenhum outro arquivo de produção redeclara o valor nem usa uma duração própria de animação de aba.
    const layout = readFileSync(resolve(root, 'app/(tabs)/_layout.tsx'), 'utf8');
    expect(layout).toContain('tabTransitionOptions');
    expect(layout).not.toMatch(/duration\s*:/);
  });

  it('animates with a finite timing spec of exactly the declared duration (no spring, no loop)', () => {
    const options = tabTransitionOptions(false, 411);
    expect(options.transitionSpec).toEqual({ animation: 'timing', config: { duration: TAB_TRANSITION_MS } });
    expect(options.animation).toBeUndefined();
  });

  it('slides the scenes side by side: progress -1 sits a screen to the left, 0 centered, 1 a screen to the right', () => {
    const options = tabTransitionOptions(false, 411);
    expect(options.sceneStyleInterpolator).toBeTypeOf('function');
    const interpolate = vi.fn((config: { inputRange: number[]; outputRange: number[] }) => ({ kind: 'interpolated', ...config }));
    const progress = { interpolate } as never;
    const { sceneStyle } = options.sceneStyleInterpolator!({ current: { progress } });
    expect(interpolate).toHaveBeenCalledTimes(1);
    const config = interpolate.mock.calls[0]![0];
    expect(config.inputRange).toEqual([-1, 0, 1]);
    expect(config.outputRange).toEqual([-411, 0, 411]);
    // Só transform: nada de opacidade (que deixaria a cena nova translúcida e o fundo à mostra)
    // nem de sobreposição desenhada por cima do conteúdo.
    expect(sceneStyle).toEqual({ transform: [{ translateX: { kind: 'interpolated', inputRange: [-1, 0, 1], outputRange: [-411, 0, 411] } }] });
  });

  it('with reduced motion the switch is instantaneous: no transition spec and no interpolator at all', () => {
    const options = tabTransitionOptions(true, 411);
    expect(options).toEqual({ animation: 'none' });
    expect(options.transitionSpec).toBeUndefined();
    expect(options.sceneStyleInterpolator).toBeUndefined();
  });
});
