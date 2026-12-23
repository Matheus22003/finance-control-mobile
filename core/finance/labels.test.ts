import { describe, expect, it } from 'vitest';

import { categoryLabel, paymentStatusLabel } from './labels';

describe('categoryLabel', () => {
  it('translates every code the app sends today', () => {
    expect(categoryLabel('FOOD')).toBe('Alimentação');
    expect(categoryLabel('RENT')).toBe('Moradia');
    expect(categoryLabel('TRANSPORT')).toBe('Transporte');
    expect(categoryLabel('LEISURE')).toBe('Lazer');
    expect(categoryLabel('HEALTH')).toBe('Saúde');
    expect(categoryLabel('TRAVEL')).toBe('Viagem');
    expect(categoryLabel('LOAN')).toBe('Empréstimo');
    expect(categoryLabel('OTHER')).toBe('Outros');
  });

  it('falls back to the raw code for a category the app does not know yet', () => {
    expect(categoryLabel('PET')).toBe('PET');
  });

  it('treats a missing category as Outros instead of showing null', () => {
    expect(categoryLabel(null)).toBe('Outros');
    expect(categoryLabel(undefined)).toBe('Outros');
    expect(categoryLabel('')).toBe('Outros');
  });
});

describe('paymentStatusLabel', () => {
  it('translates the statuses the debt API returns', () => {
    expect(paymentStatusLabel('PENDING')).toBe('Aguardando confirmação');
    expect(paymentStatusLabel('CONFIRMED')).toBe('Confirmado');
    expect(paymentStatusLabel('REJECTED')).toBe('Recusado');
  });

  it('never shows a raw code and never shows null', () => {
    expect(paymentStatusLabel('SOMETHING_NEW')).toBe('SOMETHING_NEW');
    expect(paymentStatusLabel(null)).toBe('');
  });
});
