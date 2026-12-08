import { describe, expect, it } from 'vitest';

import { buildTransactionConversionRequest, parseTransactionAmount } from './transaction-edit';

describe('parseTransactionAmount', () => {
  it('preserves decimal values returned by the API', () => {
    expect(parseTransactionAmount('1250.5')).toBe(1250.5);
  });

  it('parses Brazilian decimal and grouping separators', () => {
    expect(parseTransactionAmount('1.250,50')).toBe(1250.5);
  });

  it('returns null for empty or invalid input', () => {
    expect(parseTransactionAmount('')).toBeNull();
    expect(parseTransactionAmount('1,2,3')).toBeNull();
  });
});

describe('buildTransactionConversionRequest', () => {
  const values = {
    description: '  Mercado  ',
    amount: 48.75,
    transactionDate: '2026-12-08',
    category: 'FOOD',
  };

  it('converts an income to an expense with its selected category', () => {
    expect(buildTransactionConversionRequest('income', 'expense', values)).toEqual({
      sourceType: 'INCOME',
      targetType: 'EXPENSE',
      description: 'Mercado',
      amount: 48.75,
      transactionDate: '2026-12-08',
      category: 'FOOD',
    });
  });

  it('sends a null category when converting an expense to income', () => {
    expect(buildTransactionConversionRequest('expense', 'income', values)).toEqual({
      sourceType: 'EXPENSE',
      targetType: 'INCOME',
      description: 'Mercado',
      amount: 48.75,
      transactionDate: '2026-12-08',
      category: null,
    });
  });
});
