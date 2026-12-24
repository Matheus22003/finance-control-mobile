import { request } from '@/core/api/request';

import type { MobileSessionResponse } from './types';

export type RegisterMobileAccountInput = {
  displayName: string;
  email: string;
  password: string;
};

export type RegistrationResponse = {
  email: string;
  message: string;
};

export async function registerMobileAccount(
  input: RegisterMobileAccountInput,
): Promise<RegistrationResponse> {
  return request<RegistrationResponse>('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function resendMobileConfirmation(email: string): Promise<void> {
  return request<void>('/api/v1/auth/resend-confirmation', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

/**
 * Pede o link de redefinição de senha. O servidor responde 202 sempre que o pedido é aceito,
 * exista ou não a conta; o corpo enviado é só o e-mail, sem senha, token ou id de usuário.
 * A nova senha é definida na página do Web aberta pelo link do e-mail.
 */
export async function requestPasswordRecovery(email: string): Promise<void> {
  return request<void>('/api/v1/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export type MobileLoginInput = {
  email: string;
  password: string;
  deviceInstallationId: string;
  deviceName: string;
  platform: 'android' | 'ios';
  appVersion: string;
};

export async function mobileLogin(input: MobileLoginInput): Promise<MobileSessionResponse> {
  return request<MobileSessionResponse>('/api/v1/auth/mobile/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function mobileRefresh(
  refreshToken: string,
  deviceInstallationId: string,
): Promise<MobileSessionResponse> {
  return request<MobileSessionResponse>('/api/v1/auth/mobile/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken, deviceInstallationId }),
  });
}

export async function mobileLogout(refreshToken: string, deviceInstallationId: string): Promise<void> {
  return request<void>('/api/v1/auth/mobile/logout', {
    method: 'POST',
    body: JSON.stringify({ refreshToken, deviceInstallationId }),
  });
}
