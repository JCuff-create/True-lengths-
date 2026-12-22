import { applicationDefault } from 'firebase-admin/app';

const SECRET_RESOURCE = /^projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+(?:\/versions\/(?:latest|\d+))?$/;

export function normalizeSecretResource(resource: string) {
  const trimmed = resource.trim();
  if (!SECRET_RESOURCE.test(trimmed)) throw new Error('Invalid Secret Manager resource name');
  return trimmed.includes('/versions/') ? trimmed : `${trimmed}/versions/latest`;
}

export async function accessSecretVersion(resource: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const name = normalizeSecretResource(resource);
  const credential = applicationDefault();
  const token = await credential.getAccessToken();
  if (!token.access_token) throw new Error('Secret Manager credentials are unavailable');
  const response = await fetchImpl(`https://secretmanager.googleapis.com/v1/${name}:access`, {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  if (!response.ok) throw new Error('Secret Manager could not read the configured secret');
  const body = await response.json() as { payload?: { data?: string } };
  const encoded = body.payload?.data;
  if (!encoded) throw new Error('Secret Manager returned an empty secret');
  return Buffer.from(encoded, 'base64').toString('utf8').trim();
}

export async function resolveConfiguredSecret(options: {
  envValue?: string;
  secretResource?: string;
  fetchImpl?: typeof fetch;
}): Promise<string | undefined> {
  if (options.envValue) return options.envValue;
  if (!options.secretResource) return undefined;
  const value = await accessSecretVersion(options.secretResource, options.fetchImpl);
  return value || undefined;
}
