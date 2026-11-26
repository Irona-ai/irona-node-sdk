import { UnsupportedModelError } from '../errors';
import { isModelCatalogActive } from '../model_catalog';
import type { ModelInfo } from '../responseTypes';
import type { MessagePayload, ModelPayload } from '../schemas/common.schema';
import { isSupportedModel } from '../supported_models';

import { logger } from './logger';

/**
 * Validates a model string in provider/model format and splits it into provider and model parts
 * @param modelPayload - The model string in format "provider/model"
 * @returns Object containing separated provider and model strings
 * @throws {UnsupportedModelError} If the provider/model combination is not supported
 */
export function validateAndGetProviderAndModel(modelPayload: ModelPayload) {
  const [provider, ...modelParts] = modelPayload.split('/');
  const model = modelParts.join('/');
  if (!isSupportedModel(provider, model)) {
    throw new UnsupportedModelError(
      isModelCatalogActive()
        ? `${provider}/${model} is not supported: it is not in the InferenceLab model catalog (set MODEL_CATALOG_URL=off to disable the catalog gate).`
        : `${provider}/${model} is not supported.`
    );
  }
  return { provider, model };
}

export function extractMediaTypeArrayFromMessages(
  messages: MessagePayload[]
): string[] {
  const mediaTypes: Set<string> = new Set();

  for (const message of messages) {
    if (Array.isArray(message.content)) {
      for (const item of message.content) {
        if (item.type === 'image' || item.type === 'image_url') {
          mediaTypes.add('image');
        }
        if (item.type === 'file' || item.type === 'document') {
          mediaTypes.add('pdf');
        }
        if (item.type === 'video_url') {
          mediaTypes.add('video');
        }
      }
    }
  }

  return Array.from(mediaTypes);
}

/**
 * Splits and validates the requested models, skipping (and logging) the ones
 * that are not supported. If the catalog gate is on and it refused every
 * requested model, throws an UnsupportedModelError naming them, so the caller
 * sees why instead of a generic "no valid providers" error.
 */
export function getSupportedProviderAndModelArray(
  models: ModelPayload[]
): { provider: string; model: string }[] {
  const supported: { provider: string; model: string }[] = [];
  const refused: Error[] = [];
  for (const model of models) {
    try {
      supported.push(validateAndGetProviderAndModel(model));
    } catch (error) {
      // If validation fails for some models, still continue with valid ones
      logger.error(
        `Error validating model ${model}: ${(error as Error).message}`
      );
      refused.push(error as Error);
    }
  }
  if (
    supported.length === 0 &&
    refused.length > 0 &&
    refused.every(e => e instanceof UnsupportedModelError) &&
    isModelCatalogActive()
  ) {
    throw new UnsupportedModelError(
      `Requested models are not in the InferenceLab model catalog: ${models.join(
        ', '
      )}. Use models from the catalog, or set MODEL_CATALOG_URL=off to opt out of the catalog gate.`
    );
  }
  return supported;
}

/** Default fallbacks used when a request has no `fallbackModels`. */
export const LEGACY_DEFAULT_FALLBACK_PROVIDERS: readonly ModelInfo[] = [
  { provider: 'openai', model: 'gpt-4o-mini' },
  { provider: 'anthropic', model: 'claude-3-5-haiku-20241022' },
];

const DEFAULT_FALLBACK_COUNT = 2;

function passesGate({ provider, model }: ModelInfo): boolean {
  try {
    return isSupportedModel(provider, model);
  } catch {
    // Catalog not loaded: fail closed.
    return false;
  }
}

function splitModel(modelPayload: string): ModelInfo {
  const [provider, ...modelParts] = modelPayload.split('/');
  return { provider, model: modelParts.join('/') };
}

/**
 * Fallback providers for a model-select response, shared by every router.
 *
 * - `fallbackModels` in the request: used as given (unchanged behaviour).
 * - Gate off: the legacy default pair (unchanged behaviour).
 * - Gate on: the legacy pair entries that pass the catalog, then the
 *   request's own models that pass it (the caller already chose and
 *   configured them), deduplicated, up to 2. The legacy pair is not in the
 *   catalog today, so without this the fallback path would be dead.
 */
export function resolveFallbackProviders(body: {
  models: ModelPayload[];
  fallbackModels?: ModelPayload[];
}): ModelInfo[] {
  if (body.fallbackModels && body.fallbackModels.length > 0) {
    return body.fallbackModels.map(splitModel);
  }
  if (!isModelCatalogActive()) {
    return LEGACY_DEFAULT_FALLBACK_PROVIDERS.map(p => ({ ...p }));
  }
  const result: ModelInfo[] = [];
  const seen = new Set<string>();
  const candidates = [
    ...LEGACY_DEFAULT_FALLBACK_PROVIDERS,
    ...body.models.map(splitModel),
  ];
  for (const candidate of candidates) {
    const key = `${candidate.provider}/${candidate.model}`.toLowerCase();
    if (seen.has(key) || !passesGate(candidate)) {
      continue;
    }
    seen.add(key);
    result.push({ ...candidate });
    if (result.length === DEFAULT_FALLBACK_COUNT) {
      break;
    }
  }
  return result;
}
