import type { OfflineItem } from './types';

/**
 * UX-006 — quando o cartão "Pendências" aparece na tela de Finanças.
 *
 * LIMITE DECLARADO: um envio online que está a correr bem (item `pending`/`sending`, sem erro,
 * sem espera agendada) só aparece no cartão se demorar mais do que `PENDING_CARD_DELAY_MS`.
 * Justificação do número: o p95 das chamadas ao BFF nas provas anteriores ficou bem abaixo de
 * 1,2 s; 1,5 s dá margem para a chamada normal terminar sem o cartão piscar, e ainda assim
 * explica ao utilizador em menos de 2 s quando algo está lento.
 *
 * Falha (recusa, conflito, erro, espera de nova tentativa) e falta de conexão (`online` falso)
 * mostram o cartão na hora, como sempre foi.
 */
export const PENDING_CARD_DELAY_MS = 1500;

/**
 * Permanência mínima do cartão depois de aparecer só por demora. Trata o caso traiçoeiro do
 * envio que leva, por exemplo, 1,6 s e confirma: o cartão nasce aos 1,5 s e, em vez de sumir
 * 100 ms depois, fica até 1 s contado de quando apareceu. Passado esse tempo, some de uma vez,
 * sem animação, sem selo de erro e sem resto. Item que apareceu por falha ou offline não tem
 * permanência: ao sair da fila (confirmado ou descartado) some na hora.
 */
export const PENDING_CARD_MIN_VISIBLE_MS = 1000;

type PendingCardEntry = {
  /** Último estado conhecido do item (é o que o cartão desenha). */
  item: OfflineItem;
  /** Está no cartão agora. */
  visible: boolean;
  /** Quando apareceu no cartão (null enquanto oculto). */
  shownAt: number | null;
  /** Quando começou a contar o limite (item saudável online ainda oculto). */
  hiddenSince: number | null;
  /** Apareceu só por demora: ao sair da fila ainda cumpre a permanência mínima. */
  revealedByDelay: boolean;
};

export type PendingCardState = Record<string, PendingCardEntry>;

export type PendingCardEvaluation = {
  state: PendingCardState;
  /** Itens que o cartão desenha, na ordem da fila (e, no fim, os que estão em permanência). */
  visible: OfflineItem[];
  /** Próximo instante (epoch ms) em que o resultado muda sozinho, ou null se nada está a contar. */
  nextDeadline: number | null;
};

/** Item que está a ser enviado online sem nenhum problema visível: some do cartão enquanto corre bem. */
export function isHealthyPending(item: OfflineItem): boolean {
  return (item.status === 'pending' || item.status === 'sending') && !item.error && !item.errorKind && !item.nextAttemptAt;
}

/** Desfecho da verificação de rede. `'checking'` = ainda não se sabe (o arranque começa assim). */
export type ConnectionState = 'online' | 'offline' | 'checking';

/**
 * Traduz o retrato da fila no estado de ligação que o cartão usa:
 * - já houve verificação e o servidor não respondeu ⇒ `'offline'` (motivo real para mostrar na hora);
 * - já houve verificação e o servidor respondeu ⇒ `'online'`;
 * - ainda não houve verificação (arranque, com itens lidos do disco) ⇒ `'checking'`: não é offline.
 *   No arranque a fila ainda não sabe da rede; tratá-la como "sem conexão" fazia o cartão piscar em
 *   toda a abertura com itens guardados. Em `'checking'` o cartão segue a regra normal (envio
 *   saudável oculto, falha na hora) e, se a verificação demorar mais do que o limite, aparece por
 *   demora como qualquer envio lento.
 */
export function connectionState(online: boolean, offline: boolean): ConnectionState {
  if (offline) return 'offline';
  return online ? 'online' : 'checking';
}

/**
 * Avalia o cartão de Pendências num instante `now` (epoch ms). Função pura: o estado anterior
 * entra e o novo sai; chamada duas vezes com os mesmos argumentos dá o mesmo resultado.
 *
 * Regras:
 * - já visível e ainda na fila: continua visível (sem piscar) com o estado mais recente;
 * - offline real ou item que não está saudável (falhou, em conflito, esperando nova tentativa):
 *   visível na hora;
 * - saudável com a rede verificada ou por verificar: oculto; conta `PENDING_CARD_DELAY_MS` a
 *   partir de quando foi visto na fila e só então aparece;
 * - saiu da fila: some na hora, exceto se tinha aparecido só por demora e ainda não cumpriu a
 *   permanência mínima (fica com o último estado conhecido até o prazo). Isso vale também para a
 *   criação/edição que a tela mantém na lista até a releitura (UX-002): ela já estava nos dois
 *   lugares enquanto o envio corria, e cortar o cartão no mesmo instante em que confirma daria um
 *   cartão de 100 ms — pior do que não aparecer.
 */
export function evaluatePendingCard(previous: PendingCardState, items: OfflineItem[], connection: ConnectionState, now: number): PendingCardEvaluation {
  const next: PendingCardState = {};
  const active = new Set<string>();
  for (const item of items) {
    active.add(item.id);
    const before = previous[item.id];
    const healthy = isHealthyPending(item);
    if (before?.visible) {
      // Já estava no cartão: segue até sair da fila. Se deixou de estar saudável (falhou, entrou em
      // conflito, vai esperar nova tentativa) ou ficou sem rede (o cartão passa a ter um motivo
      // próprio, não "demora") deixa de ser "só demora" e perde a permanência.
      next[item.id] = healthy && connection !== 'offline' ? { ...before, item } : { ...before, item, revealedByDelay: false };
      continue;
    }
    if (connection === 'offline' || !healthy) {
      next[item.id] = { item, visible: true, shownAt: now, hiddenSince: null, revealedByDelay: false };
      continue;
    }
    const hiddenSince = before?.hiddenSince ?? now;
    if (now - hiddenSince >= PENDING_CARD_DELAY_MS) {
      next[item.id] = { item, visible: true, shownAt: now, hiddenSince: null, revealedByDelay: true };
    } else {
      next[item.id] = { item, visible: false, shownAt: null, hiddenSince, revealedByDelay: false };
    }
  }
  // Itens que saíram da fila: só seguem no cartão se precisam cumprir a permanência mínima.
  for (const [id, before] of Object.entries(previous)) {
    if (active.has(id)) continue;
    if (before.visible && before.revealedByDelay && before.shownAt !== null && now < before.shownAt + PENDING_CARD_MIN_VISIBLE_MS) {
      next[id] = before;
    }
  }
  let nextDeadline: number | null = null;
  const consider = (at: number) => {
    if (nextDeadline === null || at < nextDeadline) nextDeadline = at;
  };
  for (const [id, entry] of Object.entries(next)) {
    if (!entry.visible && entry.hiddenSince !== null) consider(entry.hiddenSince + PENDING_CARD_DELAY_MS);
    if (!active.has(id) && entry.visible && entry.shownAt !== null) consider(entry.shownAt + PENDING_CARD_MIN_VISIBLE_MS);
  }
  const visible: OfflineItem[] = [];
  for (const item of items) {
    const entry = next[item.id];
    if (entry?.visible) visible.push(entry.item);
  }
  for (const [id, entry] of Object.entries(next)) {
    if (!active.has(id) && entry.visible) visible.push(entry.item);
  }
  return { state: next, visible, nextDeadline };
}
