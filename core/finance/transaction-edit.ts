export type TransactionKind = 'income' | 'expense';

export type TransactionConversionRequest = {
  sourceType: 'INCOME' | 'EXPENSE';
  targetType: 'INCOME' | 'EXPENSE';
  description: string;
  amount: number;
  transactionDate: string;
  category: string | null;
};

export type TransactionEditValues = {
  description: string;
  amount: number;
  transactionDate: string;
  category: string;
};

export function parseTransactionAmount(value: string): number | null {
  const normalized = value.trim().replace(/\s/g, '');
  if (!normalized) return null;

  const decimalValue = normalized.includes(',')
    ? normalized.replace(/\./g, '').replace(',', '.')
    : normalized;
  const amount = Number(decimalValue);

  return Number.isFinite(amount) ? amount : null;
}

export function buildTransactionConversionRequest(
  sourceKind: TransactionKind,
  targetKind: TransactionKind,
  values: TransactionEditValues,
): TransactionConversionRequest {
  return {
    sourceType: sourceKind === 'income' ? 'INCOME' : 'EXPENSE',
    targetType: targetKind === 'income' ? 'INCOME' : 'EXPENSE',
    description: values.description.trim(),
    amount: values.amount,
    transactionDate: values.transactionDate,
    category: targetKind === 'expense' ? values.category : null,
  };
}
