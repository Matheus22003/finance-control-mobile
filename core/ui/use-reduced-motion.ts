import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * Movimento reduzido do sistema (Android: "Remover animações" / escala de animação de transição em
 * zero; iOS: Reduzir movimento). Lê o estado ao montar e acompanha mudanças enquanto a tela existe.
 * Usado para que toda animação nova do app vire troca instantânea quando a pessoa pediu isso.
 */
export function useReducedMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => AccessibilityInfo.isReduceMotionEnabled())
      .then(enabled => {
        if (active) setReduceMotion(Boolean(enabled));
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener?.('reduceMotionChanged', enabled => {
      if (active) setReduceMotion(Boolean(enabled));
    });
    return () => {
      active = false;
      subscription?.remove?.();
    };
  }, []);
  return reduceMotion;
}
