import axios from 'axios';

import { getActiveModelCatalog } from './model_catalog';
import { logger } from './utils/logger';

interface ProviderInfo {
  icon: string;
  models: string[];
  api_key: string;
  capabilities?: Record<string, string[]>; // New property that replaces support_media_inputs and support_web_search
  support_tools?: string[];
  support_response_model?: string[];
  openrouter_identifier?: Record<string, string>;
  price: Record<string, Record<string, number>>;
  name?: Record<string, string>;
  availableForChatApp: Record<string, string>;
  descriptions: Record<string, string>;
  model_prefix?: Record<string, string>;
  // Removed support_media_inputs and support_web_search properties
}

let PROVIDERS: Record<string, ProviderInfo> = {};

export async function updateProvidersFromGist(
  SUPPORTED_MODELS_GIST_URL: string
) {
  try {
    const response = await axios.get(SUPPORTED_MODELS_GIST_URL);
    const data = response.data;
    PROVIDERS = typeof data === 'string' ? JSON.parse(data) : data;
    logger.info('Supported Models details loaded from Gist.');
  } catch (error) {
    logger.error('Failed to load Supported Models details from Gist.');
    throw error;
  }
}

/**
 * Whether `provider/model` is in the given catalog ids: by its own
 * `provider/model` id, by its OpenRouter identifier (llm-pricing-info's
 * `openrouter_identifier`), or, for `openrouter/<vendor>/<model>`, by the
 * OpenRouter id itself.
 */
export function isInModelCatalog(
  provider: string,
  model: string,
  catalog: Set<string>
): boolean {
  const own = `${provider}/${model}`.toLowerCase();
  if (catalog.has(own)) {
    return true;
  }
  if (
    provider.toLowerCase() === 'openrouter' &&
    catalog.has(model.toLowerCase())
  ) {
    return true;
  }
  const openRouterId = getOpenRouterIdentifier(provider, model);
  return openRouterId !== null && catalog.has(openRouterId.toLowerCase());
}

/**
 * With the InferenceLab model catalog gate on (default), the catalog is the
 * allow-list. With MODEL_CATALOG_URL=off, the llm-pricing-info list decides.
 */
export function isSupportedModel(provider: string, model: string) {
  const catalog = getActiveModelCatalog();
  if (catalog !== null) {
    return isInModelCatalog(provider, model, catalog);
  }
  return PROVIDERS[provider]?.models.includes(model) ?? false;
}

export function doesModelSupportMediaTypes(
  provider: string,
  model: string,
  medias: string[]
) {
  const modelCapabilities = PROVIDERS[provider]?.capabilities?.[model];

  if (!Array.isArray(medias) || medias.length === 0) {
    const isImageGen = modelCapabilities?.includes('image-gen') === true;
    const hasRouting = modelCapabilities?.includes('routing') === true;
    if (isImageGen && !hasRouting) {
      return false;
    }
    return true;
  }

  if (!modelCapabilities) {
    return false;
  }

  // Only check for "image", "pdf", and "video" capabilities
  return medias.every(media => {
    if (media !== 'image' && media !== 'pdf' && media !== 'video') {
      return false;
    }
    return modelCapabilities.includes(media);
  });
}
export function doesModelSupportWebSearch(
  provider: string,
  model: string
): boolean {
  // Updated to use capabilities
  const modelCapabilities = PROVIDERS[provider]?.capabilities?.[model];
  if (!modelCapabilities) {
    return false;
  }
  return modelCapabilities.includes('search');
}
export function providerApiKeyName(provider: string) {
  return PROVIDERS[provider]?.api_key;
}

export function doesModelSupportReasoning(
  provider: string,
  model: string
): boolean {
  const modelCapabilities = PROVIDERS[provider]?.capabilities?.[model];
  if (!modelCapabilities) {
    return false;
  }
  return modelCapabilities.includes('reasoning');
}

export function getModelPrefix(provider: string, model: string): string | null {
  const modelPrefixes = PROVIDERS[provider]?.model_prefix;
  if (!modelPrefixes) {
    return null;
  }

  return modelPrefixes[model] || null;
}

export function getOpenRouterIdentifier(
  provider: string,
  model: string
): string | null {
  const openRouterIdentifiers = PROVIDERS[provider]?.openrouter_identifier;
  if (!openRouterIdentifiers) return null;

  return openRouterIdentifiers[model] || null;
}

export function getModelPrice(
  provider: string,
  model: string
): { input: number; output: number } | null {
  const price = PROVIDERS[provider]?.price?.[model];
  if (price == null) return null;
  return { input: price.input ?? 0, output: price.output ?? 0 };
}

export function getModelCapabilities(
  provider: string,
  model: string
): string[] | null {
  return PROVIDERS[provider]?.capabilities?.[model] ?? null;
}
