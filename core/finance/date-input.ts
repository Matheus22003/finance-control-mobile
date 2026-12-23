const DIGITS = /\D/g;

/** Formats digits as a progressive `dd/mm/aaaa` mask while the user types. */
export function maskDateInput(value: string): string {
  const digits = value.replace(DIGITS, '').slice(0, 8);
  const day = digits.slice(0, 2);
  const month = digits.slice(2, 4);
  const year = digits.slice(4, 8);
  if (digits.length <= 2) return day;
  if (digits.length <= 4) return `${day}/${month}`;
  return `${day}/${month}/${year}`;
}

/** Converts `dd/mm/aaaa` to `aaaa-mm-dd`, or null when it is not a real date. */
export function brDateToIso(value: string): string | null {
  const digits = value.replace(DIGITS, '');
  if (digits.length !== 8) return null;
  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const year = Number(digits.slice(4, 8));
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return `${digits.slice(4, 8)}-${digits.slice(2, 4)}-${digits.slice(0, 2)}`;
}

/** Converts `aaaa-mm-dd` (API shape) to `dd/mm/aaaa` for display. */
export function isoDateToBr(value: string | null | undefined): string {
  if (!value) return '';
  const [year, month, day] = value.slice(0, 10).split('-');
  if (!year || !month || !day) return value;
  return `${day}/${month}/${year}`;
}

/** Today in `dd/mm/aaaa`, from the device calendar, never from UTC. */
export function todayBr(reference: Date = new Date()): string {
  const day = String(reference.getDate()).padStart(2, '0');
  const month = String(reference.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${reference.getFullYear()}`;
}
