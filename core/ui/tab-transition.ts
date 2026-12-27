import type { BottomTabNavigationOptions } from 'expo-router/js-tabs';

/**
 * UX-010 — tempo (ms) da transição ao trocar de aba.
 *
 * ÚNICO lugar onde o número é declarado no código. Faixa pedida pela matriz de aceitação:
 * 150–200 ms; 180 ms fica dentro da faixa e é curto o bastante para a troca parecer imediata.
 */
export const TAB_TRANSITION_MS = 180;

/**
 * Opções das abas (react-navigation bottom-tabs que o expo-router instala) para a troca de aba.
 *
 * Sem movimento reduzido: as duas cenas andam juntas na horizontal, na direção da posição das
 * abas (a que sai desliza para fora do lado que ela ocupa; a que entra vem do outro lado e para
 * alinhada). Como as duas andam com o mesmo progresso (`current.progress` vai de 0 a ±1 na que
 * sai e de ∓1 a 0 na que entra), elas ficam sempre lado a lado, sem se sobrepor: não há texto
 * dobrado (fantasma) nem clarão de fundo entre elas. O estilo animado é só `transform`, que o
 * driver nativo roda fora do fio de JavaScript: a cena nova já está montada e recebendo toques
 * desde o primeiro quadro, e a animação não segura toque nem rolagem. Nada é desenhado por cima
 * do conteúdo e nada fica animando depois que a transição termina (timing finito, sem laço).
 *
 * Com movimento reduzido do sistema ligado: `animation: 'none'`, a troca é instantânea, igual a
 * antes (nenhum valor é animado).
 */
export function tabTransitionOptions(reduceMotion: boolean, width: number): BottomTabNavigationOptions {
  if (reduceMotion) return { animation: 'none' };
  return {
    transitionSpec: { animation: 'timing', config: { duration: TAB_TRANSITION_MS } },
    sceneStyleInterpolator: ({ current }) => ({
      sceneStyle: {
        transform: [
          { translateX: current.progress.interpolate({ inputRange: [-1, 0, 1], outputRange: [-width, 0, width] }) },
        ],
      },
    }),
  };
}
