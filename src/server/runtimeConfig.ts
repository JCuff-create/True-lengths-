const EMULATOR_ENV_KEYS = [
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
] as const;

export function emulatorConfigurationPresent(env: Record<string, string | undefined> = process.env): boolean {
  return EMULATOR_ENV_KEYS.some((key) => Boolean(env[key]));
}

export function assertProductionRuntime(env: Record<string, string | undefined> = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  if (emulatorConfigurationPresent(env)) {
    throw new Error('Emulator configuration is not allowed when NODE_ENV is production.');
  }
}

export function loopbackEmulatorHost(host: string | undefined): boolean {
  return /^(127\.0\.0\.1|localhost):\d+$/.test(host || '');
}

export function giftCardEmulatorPayEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== 'production'
    && env.ALLOW_EMULATOR_GIFT_CARD_PAY === '1'
    && loopbackEmulatorHost(env.FIRESTORE_EMULATOR_HOST);
}
