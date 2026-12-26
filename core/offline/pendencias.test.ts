import { describe, expect, it } from 'vitest';

import { connectionState, evaluatePendingCard, isHealthyPending, PENDING_CARD_DELAY_MS, PENDING_CARD_MIN_VISIBLE_MS, type ConnectionState, type PendingCardState } from './pendencias';
import type { OfflineItem } from './types';

const T0 = Date.parse('2026-12-26T12:00:00Z');

function create(overrides: Partial<Extract<OfflineItem, { op: 'create' }>> = {}): OfflineItem {
  return {
    op: 'create',
    id: 'local:1',
    resource: 'expense',
    payload: { description: 'Padaria ficticia', amount: 25, transactionDate: '2026-12-24', category: 'FOOD' },
    idempotencyKey: 'chave-1',
    status: 'pending',
    attempts: 0,
    createdAt: '2026-12-24T10:00:00Z',
    ...overrides,
  };
}

function deletion(overrides: Partial<Extract<OfflineItem, { op: 'delete' }>> = {}): OfflineItem {
  return {
    op: 'delete',
    id: 'delete:1',
    resource: 'expense',
    serverId: 'expense-1',
    expectedUpdatedAt: '2026-12-24T10:00:00Z',
    summary: { description: 'Mercado ficticio', amount: 123.45, transactionDate: '2026-12-24' },
    status: 'pending',
    attempts: 0,
    createdAt: '2026-12-24T11:00:00Z',
    ...overrides,
  };
}

/** Roda a avaliação em sequência, guardando o estado como a tela faz. */
function machine() {
  let state: PendingCardState = {};
  return {
    at(items: OfflineItem[], connection: ConnectionState, now: number) {
      const result = evaluatePendingCard(state, items, connection, now);
      state = result.state;
      return result;
    },
  };
}

describe('pending card visibility (UX-006)', () => {
  it('declares the limit and the minimum permanence as fixed numbers', () => {
    expect(PENDING_CARD_DELAY_MS).toBe(1500);
    expect(PENDING_CARD_MIN_VISIBLE_MS).toBe(1000);
    expect(PENDING_CARD_DELAY_MS).toBeGreaterThan(1200);
  });

  it('treats only pending/sending without error or scheduled retry as a healthy online send', () => {
    expect(isHealthyPending(create())).toBe(true);
    expect(isHealthyPending(create({ status: 'sending' }))).toBe(true);
    expect(isHealthyPending(create({ status: 'failed', error: 'x', errorKind: 'terminal' }))).toBe(false);
    expect(isHealthyPending(create({ error: 'rede', errorKind: 'retryable' }))).toBe(false);
    expect(isHealthyPending(create({ nextAttemptAt: new Date(T0 + 1000).toISOString() }))).toBe(false);
    expect(isHealthyPending(deletion({ status: 'sending' }))).toBe(true);
    expect(isHealthyPending(deletion({ status: 'failed', errorKind: 'conflict', conflict: { itemId: 'delete:1', local: { description: '', amount: 0, transactionDate: '' }, server: { description: '', amount: 0, transactionDate: '' } } }))).toBe(false);
  });

  it('keeps a fast healthy online send completely hidden: the card never appears', () => {
    const run = machine();
    const item = create({ id: 'local:fast', status: 'sending' });
    const first = run.at([item], 'online', T0);
    expect(first.visible).toEqual([]);
    expect(first.nextDeadline).toBe(T0 + PENDING_CARD_DELAY_MS);
    // Confirma em 300 ms: sai da fila sem nunca ter aparecido.
    const gone = run.at([], 'online', T0 + 300);
    expect(gone.visible).toEqual([]);
    expect(gone.nextDeadline).toBeNull();
    expect(Object.keys(gone.state)).toEqual([]);
  });

  it('shows the card exactly at the declared limit when the send is still running, and hides it at once when it confirms after the minimum', () => {
    const run = machine();
    const item = deletion({ status: 'sending' });
    expect(run.at([item], 'online', T0).visible).toEqual([]);
    // 1499 ms: ainda oculto.
    const almost = run.at([item], 'online', T0 + PENDING_CARD_DELAY_MS - 1);
    expect(almost.visible).toEqual([]);
    expect(almost.nextDeadline).toBe(T0 + PENDING_CARD_DELAY_MS);
    // 1500 ms: aparece.
    const shown = run.at([item], 'online', T0 + PENDING_CARD_DELAY_MS);
    expect(shown.visible.map(entry => entry.id)).toEqual(['delete:1']);
    expect(shown.nextDeadline).toBeNull();
    // Confirma em 2,6 s (mais de 1 s depois de aparecer): some na hora.
    const gone = run.at([], 'online', T0 + 2600);
    expect(gone.visible).toEqual([]);
    expect(gone.nextDeadline).toBeNull();
    expect(gone.state).toEqual({});
  });

  it('handles the 1.6 s send that confirms: the card appears at 1.5 s and stays for the minimum 1 s instead of blinking for 100 ms', () => {
    const run = machine();
    const item = create({ id: 'local:slow', status: 'sending' });
    run.at([item], 'online', T0);
    const shown = run.at([item], 'online', T0 + 1500);
    expect(shown.visible.map(entry => entry.id)).toEqual(['local:slow']);
    // Confirma aos 1,6 s: a fila já não tem o item, mas o cartão ainda cumpre a permanência.
    const lingering = run.at([], 'online', T0 + 1600);
    expect(lingering.visible.map(entry => entry.id)).toEqual(['local:slow']);
    expect(lingering.nextDeadline).toBe(T0 + 1500 + PENDING_CARD_MIN_VISIBLE_MS);
    // Ainda visível em 2,4 s; some aos 2,5 s.
    expect(run.at([], 'online', T0 + 2400).visible.map(entry => entry.id)).toEqual(['local:slow']);
    const gone = run.at([], 'online', T0 + 2500);
    expect(gone.visible).toEqual([]);
    expect(gone.nextDeadline).toBeNull();
    expect(gone.state).toEqual({});
  });

  it('shows a failed online send immediately, with no delay and no permanence linger when discarded', () => {
    const run = machine();
    const failed = create({ id: 'local:fail', status: 'failed', attempts: 1, error: 'Servidor recusou.', errorKind: 'terminal' });
    const seen = run.at([failed], 'online', T0);
    expect(seen.visible.map(entry => entry.id)).toEqual(['local:fail']);
    expect(seen.visible[0]).toBe(failed);
    expect(seen.nextDeadline).toBeNull();
    // Descartado logo em seguida (200 ms): some na hora, sem permanência.
    expect(run.at([], 'online', T0 + 200).visible).toEqual([]);
  });

  it('shows a failure that happens while the item was hidden by the healthy delay at once and keeps it until the queue changes', () => {
    const run = machine();
    const healthy = create({ id: 'local:1', status: 'sending' });
    expect(run.at([healthy], 'online', T0).visible).toEqual([]);
    const failed = create({ id: 'local:1', status: 'failed', attempts: 1, error: 'Sem resposta.', errorKind: 'retryable' });
    const seen = run.at([failed], 'online', T0 + 400);
    expect(seen.visible.map(entry => entry.id)).toEqual(['local:1']);
    expect(seen.nextDeadline).toBeNull();
    // Continua visível em avaliações seguintes enquanto estiver na fila.
    const later = run.at([failed], 'online', T0 + 9000);
    expect(later.visible.map(entry => entry.id)).toEqual(['local:1']);
  });

  it('shows an item waiting for the next retry at once (it is not going well)', () => {
    const run = machine();
    const waiting = create({ id: 'local:1', attempts: 1, error: 'Rede instável.', errorKind: 'retryable', nextAttemptAt: new Date(T0 + 2000).toISOString() });
    expect(run.at([waiting], 'online', T0).visible.map(entry => entry.id)).toEqual(['local:1']);
  });

  it('keeps the offline behaviour: every queued item is shown at once and stays while draining online until confirmed', () => {
    const run = machine();
    const first = create({ id: 'local:a', status: 'pending' });
    const second = deletion({ id: 'delete:b', status: 'pending' });
    const offline = run.at([first, second], 'offline', T0);
    expect(offline.visible.map(entry => entry.id)).toEqual(['local:a', 'delete:b']);
    expect(offline.nextDeadline).toBeNull();
    // Rede voltou e o envio começou bem: o cartão não pisca, segue com o estado novo.
    const sending = run.at([{ ...first, status: 'sending' } as OfflineItem, second], 'online', T0 + 100);
    expect(sending.visible.map(entry => entry.id)).toEqual(['local:a', 'delete:b']);
    // O primeiro confirma em 400 ms: sai do cartão na hora (não tinha aparecido por demora).
    const partial = run.at([second], 'online', T0 + 500);
    expect(partial.visible.map(entry => entry.id)).toEqual(['delete:b']);
    expect(partial.nextDeadline).toBeNull();
    expect(run.at([], 'online', T0 + 900).visible).toEqual([]);
  });

  it('reveals a pending item that arrived while online only after the limit, even if the queue status moves from pending to sending meanwhile', () => {
    const run = machine();
    const pending = create({ id: 'local:1', status: 'pending' });
    expect(run.at([pending], 'online', T0).visible).toEqual([]);
    expect(run.at([{ ...pending, status: 'sending' } as OfflineItem], 'online', T0 + 1000).visible).toEqual([]);
    expect(run.at([{ ...pending, status: 'sending' } as OfflineItem], 'online', T0 + 1500).visible.map(entry => entry.id)).toEqual(['local:1']);
  });

  it('counts the limit per item seen in the queue and lists exactly the visible ones, like the Pendências (n) counter', () => {
    const run = machine();
    const old = create({ id: 'local:old', status: 'sending' });
    run.at([old], 'online', T0);
    // Um item novo entra aos 1000 ms: o limite dele conta de 1000 ms, não do item antigo.
    const fresh = create({ id: 'local:fresh', status: 'pending' });
    const arrived = run.at([old, fresh], 'online', T0 + 1000);
    expect(arrived.visible).toEqual([]);
    expect(arrived.nextDeadline).toBe(T0 + PENDING_CARD_DELAY_MS);
    // Aos 1500 ms só o antigo aparece; o novo ainda espera até 1000 + 1500.
    const at1500 = run.at([old, fresh], 'online', T0 + 1500);
    expect(at1500.visible.map(entry => entry.id)).toEqual(['local:old']);
    expect(at1500.nextDeadline).toBe(T0 + 1000 + PENDING_CARD_DELAY_MS);
    const atLimit = run.at([old, fresh], 'online', T0 + 2500);
    expect(atLimit.visible.map(entry => entry.id)).toEqual(['local:old', 'local:fresh']);
    expect(atLimit.nextDeadline).toBeNull();
  });


  it('treats the start-up window as "checking", not as offline: a healthy send does not flash the card before the server is asked', () => {
    // Arranque: a fila tem um item pendente lido do disco e online.offline ainda não foi verificado.
    expect(connectionState(false, false)).toBe('checking');
    expect(connectionState(true, false)).toBe('online');
    expect(connectionState(false, true)).toBe('offline');
    // Com a rede por verificar, um item saudável fica oculto (nada de cartão antes de perguntar).
    expect(evaluatePendingCard({}, [create({ status: 'pending' })], 'checking', T0).visible).toEqual([]);
    // Rede real cai: a verificação falha e o cartão aparece na hora, como sempre foi.
    expect(evaluatePendingCard({}, [create({ status: 'pending' })], 'offline', T0).visible.map(e => e.id)).toEqual(['local:1']);
    // Uma falha não espera pela verificação: mostra na hora mesmo em "checking".
    const failed = create({ status: 'failed', attempts: 1, error: 'Servidor recusou.', errorKind: 'terminal' });
    expect(evaluatePendingCard({}, [failed], 'checking', T0).visible.map(e => e.id)).toEqual(['local:1']);
  });

  it('a healthy send seen from the very first render never shows the card, whatever the connection check says afterwards', () => {
    const run = machine();
    const item = create({ status: 'sending' });
    // Arranque (rede por verificar): oculto, a contar o limite.
    const start = run.at([item], 'checking', T0);
    expect(start.visible).toEqual([]);
    expect(start.nextDeadline).toBe(T0 + PENDING_CARD_DELAY_MS);
    // O servidor responde "tem rede": continua oculto e o limite mantém-se contado do início.
    const online = run.at([item], 'online', T0 + 100);
    expect(online.visible).toEqual([]);
    expect(online.nextDeadline).toBe(T0 + PENDING_CARD_DELAY_MS);
    // A verificação falha (sem rede): aparece na hora, com o motivo próprio.
    expect(run.at([item], 'offline', T0 + 200).visible.map(e => e.id)).toEqual(['local:1']);
  });

  it('is deterministic for the same inputs and never changes the item objects it receives', () => {
    const item = deletion({ status: 'sending' });
    const snapshot = JSON.stringify(item);
    const first = evaluatePendingCard({}, [item], 'online', T0);
    const second = evaluatePendingCard({}, [item], 'online', T0);
    expect(second).toEqual(first);
    expect(JSON.stringify(item)).toBe(snapshot);
    expect(first.visible).toEqual([]);
  });
});
