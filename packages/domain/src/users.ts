// Usuários e acesso: administrador e dono, login por nome e PIN de 4 dígitos.

export const USER_ROLES = ['admin', 'owner'] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const USER_ROLE_LABELS: Readonly<Record<UserRole, string>> = {
  admin: 'Administrador',
  owner: 'Dono',
};

export const PIN_LENGTH = 4;
const PIN = /^\d{4}$/;
export const USER_NAME_MAX_LENGTH = 40;

export function isValidPin(pin: string): boolean {
  return PIN.test(pin);
}

/** Nome sem espaços nas pontas e sem espaços repetidos; `null` se inválido. */
export function normalizeUserName(name: string): string | null {
  const normalized = name.trim().replace(/\s+/g, ' ');
  if (normalized.length === 0 || normalized.length > USER_NAME_MAX_LENGTH) return null;
  return normalized;
}
