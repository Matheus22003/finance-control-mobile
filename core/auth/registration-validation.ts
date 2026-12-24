export type RegistrationField = 'displayName' | 'email' | 'password' | 'passwordConfirmation';
export type RegistrationFieldErrors = Partial<Record<RegistrationField, string>>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UPPERCASE_PATTERN = /\p{Lu}/u;
const LOWERCASE_PATTERN = /\p{Ll}/u;
const DIGIT_PATTERN = /\p{Nd}/u;
const SYMBOL_PATTERN = /[^\p{L}\p{Nd}]/u;

/** Mesma regra de e-mail usada no cadastro, reutilizada pela recuperação de senha. */
export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim().toLowerCase());
}

export function validateRegistration(input: {
  displayName: string;
  email: string;
  password: string;
  passwordConfirmation: string;
}): RegistrationFieldErrors {
  const errors: RegistrationFieldErrors = {};
  const normalizedName = input.displayName.trim();
  const normalizedEmail = input.email.trim().toLowerCase();

  if (!normalizedName) errors.displayName = 'Informe seu nome.';
  else if (normalizedName.length > 120) errors.displayName = 'O nome deve ter até 120 caracteres.';

  if (!EMAIL_PATTERN.test(normalizedEmail)) errors.email = 'Informe um e-mail válido.';

  if (input.password.length < 8) {
    errors.password = 'A senha deve ter pelo menos 8 caracteres.';
  } else if (!UPPERCASE_PATTERN.test(input.password)) {
    errors.password = 'Inclua pelo menos uma letra maiúscula.';
  } else if (!LOWERCASE_PATTERN.test(input.password)) {
    errors.password = 'Inclua pelo menos uma letra minúscula.';
  } else if (!DIGIT_PATTERN.test(input.password)) {
    errors.password = 'Inclua pelo menos um número.';
  } else if (!SYMBOL_PATTERN.test(input.password)) {
    errors.password = 'Inclua pelo menos um símbolo.';
  }

  if (input.password !== input.passwordConfirmation) {
    errors.passwordConfirmation = 'As senhas precisam ser iguais.';
  }

  return errors;
}
