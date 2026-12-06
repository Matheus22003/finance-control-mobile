const money = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);

const percent = (value: number | string) => `${Math.round(Number(value))}%`;

export function formatReportOutcome(
  balance: number | string,
  savingsRatePercentage: number | string,
  monthCount: number | string,
): string {
  const periodBalance = Number(balance);

  if (periodBalance < 0) {
    return `Déficit de ${money(Math.abs(periodBalance))} no período`;
  }

  return `Economia de ${percent(savingsRatePercentage)} em ${monthCount} meses`;
}
