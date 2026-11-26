import { logger } from './logger';

/**
 * InferenceLab API key resolution. Single source of truth for every code path
 * that needs the user's InferenceLab key (client construction, the default
 * model-select router, ...).
 *
 * Order: `config.apiKey`, then the env vars below, first non-empty wins.
 * `INFERENCELAB_KEY` is the documented name. `INFERENCELAB_API_KEY` is accepted
 * silently (it shipped on an unmerged branch). The IRONLABS_* / IRONAAI_* names
 * are legacy: they still work but log a one-time deprecation warning.
 */
export const API_KEY_ENV_VAR = 'INFERENCELAB_KEY';

export const LEGACY_API_KEY_ENV_VARS = [
  'IRONLABS_API_KEY',
  'IRONLABS_AI_API_KEY',
  'IRONAAI_API_KEY',
] as const;

export const API_KEY_ENV_VARS = [
  API_KEY_ENV_VAR,
  'INFERENCELAB_API_KEY',
  ...LEGACY_API_KEY_ENV_VARS,
] as const;

export type ApiKeySource = 'config' | (typeof API_KEY_ENV_VARS)[number];

export interface ResolvedApiKey {
  /** The key, or '' when neither config nor any env var provides one. */
  apiKey: string;
  /** Where the key came from, if anywhere. */
  source?: ApiKeySource;
}

let legacyWarningLogged = false;

function isLegacyEnvVar(name: string): boolean {
  return (LEGACY_API_KEY_ENV_VARS as readonly string[]).includes(name);
}

/** First non-empty value among the API key env vars, in lookup order. */
export function resolveApiKeyFromEnv(
  env: NodeJS.ProcessEnv = process.env
): ResolvedApiKey {
  for (const name of API_KEY_ENV_VARS) {
    const value = env[name];
    if (value !== undefined && value !== '') {
      return { apiKey: value, source: name };
    }
  }
  return { apiKey: '' };
}

/**
 * Resolve the InferenceLab API key: `configApiKey` first, then the env vars.
 * Logs a deprecation warning (once per process) when the key comes from a
 * legacy IRONLABS_* / IRONAAI_* variable.
 */
export function resolveApiKey(
  configApiKey?: string,
  env: NodeJS.ProcessEnv = process.env
): ResolvedApiKey {
  if (configApiKey !== undefined && configApiKey !== '') {
    return { apiKey: configApiKey, source: 'config' };
  }
  const resolved = resolveApiKeyFromEnv(env);
  if (
    resolved.source !== undefined &&
    isLegacyEnvVar(resolved.source) &&
    !legacyWarningLogged
  ) {
    legacyWarningLogged = true;
    logger.warn(
      `${resolved.source} is deprecated and will stop working in a future major version. Set ${API_KEY_ENV_VAR} instead.`
    );
  }
  return resolved;
}

/** Message for a missing InferenceLab API key. */
export function missingApiKeyMessage(): string {
  return `The InferenceLab API key is missing. Set the ${API_KEY_ENV_VAR} environment variable or pass 'config.apiKey'.`;
}

/** Test hook: let the one-time deprecation warning fire again. */
export function resetApiKeyDeprecationWarning(): void {
  legacyWarningLogged = false;
}
