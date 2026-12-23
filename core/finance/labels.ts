/**
 * Human labels for the codes the API stores.
 *
 * The app used to show raw codes (`FOOD`, `CONFIRMED`) on chips, lists and
 * payment rows, which reads as untranslated English next to the rest of the
 * Portuguese screens. The codes stay the same on the wire; only what the person
 * sees changes.
 */
const CATEGORY_LABELS: Record<string, string> = {
  FOOD: 'Alimentação',
  RENT: 'Moradia',
  TRANSPORT: 'Transporte',
  LEISURE: 'Lazer',
  HEALTH: 'Saúde',
  EDUCATION: 'Educação',
  TRAVEL: 'Viagem',
  LOAN: 'Empréstimo',
  OTHER: 'Outros',
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Aguardando confirmação',
  CONFIRMED: 'Confirmado',
  REJECTED: 'Recusado',
};

/** Returns the readable category label, falling back to the raw code. */
export function categoryLabel(code: string | null | undefined): string {
  if (!code) return 'Outros';
  return CATEGORY_LABELS[code] ?? code;
}

/** Returns the readable payment status, falling back to the raw code. */
export function paymentStatusLabel(status: string | null | undefined): string {
  if (!status) return '';
  return PAYMENT_STATUS_LABELS[status] ?? status;
}
