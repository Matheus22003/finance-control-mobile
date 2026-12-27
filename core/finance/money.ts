const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/**
 * Formata um valor em reais, com uma só grafia para negativos (UX-008).
 *
 * O Intl escreve negativos como «-R$ 45,67» (hífen colado ao R$), e a lista do mês desenhava
 * «− R$ 45,67» (menos tipográfico com espaço) por conta própria. Aqui fica a grafia única do app:
 * positivo `R$ 45,67`, negativo `− R$ 45,67` (U+2212 + espaço), e zero nunca leva sinal, nem `-0`.
 */
export function money(value: number | string): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return brl.format(amount);
  if (amount < 0) return `\u2212 ${brl.format(Math.abs(amount))}`;
  return brl.format(amount === 0 ? 0 : amount);
}
