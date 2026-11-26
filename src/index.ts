import { MissingApiKeyError } from './errors';
import { InferenceLabChatClient } from './inferencelab-chat-client/InferenceLabChatClient';
import type { CompletionsResponse } from './inferencelab-chat-client/InferenceLabChatClient';
import type { ModelSelectResponse } from './inferencelab-router-client/InferenceLabRouterClient';
import { ensureModelCatalog } from './model_catalog';
import { createRouter } from './router/factory';
import type { Router } from './router/types';
import type { CompletionsPayload } from './schemas/completions.schema';
import type { ModelSelectPayload } from './schemas/modelSelect.schema';
import { updateProvidersFromGist } from './supported_models';
import type { Config, GatewayConfig } from './types';
import { missingApiKeyMessage, resolveApiKey } from './utils/apiKey';
import {
  INFERENCELAB_API_KEY_PREFIX,
  DEFAULT_BASE_URL,
  LLM_GATEWAY_DEFAULT_BASE_URL,
  OPENROUTER_DEFAULT_BASE_URL,
  REASONING_CONFIG_DEFAULT_URL,
  SUPPORTED_MODELS_DEFAULT_URL,
} from './utils/constants';
import { updateGatewayReasoningConfig } from './utils/gatewayReasoning';
import { detectGatewayTypeFromUrl } from './utils/gatewayType';
import { logger } from './utils/logger';
require('dotenv').config();

export class InferenceLab {
  private static providersLoadedPromise: Promise<void> | null = null;
  private router: Router;
  private llmChatService: InferenceLabChatClient;
  private constructor(config: Config = {}) {
    // config.apiKey, then INFERENCELAB_KEY and its fallbacks (see
    // utils/apiKey.ts). Legacy IRONLABS_* / IRONAAI_* names log a one-time
    // deprecation warning.
    const { apiKey } = resolveApiKey(config.apiKey);
    if (apiKey === '') {
      throw new MissingApiKeyError(missingApiKeyMessage());
    }
    if (!apiKey.startsWith(INFERENCELAB_API_KEY_PREFIX)) {
      throw new MissingApiKeyError(
        "The provided API key is invalid. Please generate a new key at 'https://app.ironlabs.ai/dashboard/api-keys'."
      );
    }

    const normalizedConfig: Config = {
      ...config,
      apiKey,
      baseUrl: config?.baseUrl ?? DEFAULT_BASE_URL,
      gateway: this.resolveGatewayConfig(config.gateway),
    };

    this.router = createRouter(normalizedConfig);
    this.llmChatService = new InferenceLabChatClient(
      normalizedConfig,
      this.router
    );
  }

  // Static factory method to handle async initialization
  public static async createInstance(
    config: Config = {}
  ): Promise<InferenceLab> {
    InferenceLab.providersLoadedPromise ??= this.ensureProvidersLoaded();
    await InferenceLab.providersLoadedPromise;
    // Model catalog gate (on by default; MODEL_CATALOG_URL=off disables it).
    // Fails closed: throws ModelCatalogError if the catalog can't be loaded.
    await ensureModelCatalog();
    return new InferenceLab(config);
  }

  private static async ensureProvidersLoaded(
    retries = 3,
    delay = 1000
  ): Promise<void> {
    const SUPPORTED_MODELS_GIST_URL =
      process.env.SUPPORTED_MODELS_URL ?? SUPPORTED_MODELS_DEFAULT_URL;
    const REASONING_CONFIG_URL =
      process.env.REASONING_CONFIG_URL ?? REASONING_CONFIG_DEFAULT_URL;

    let reasoningConfigLoaded = false;

    for (let attempt = 1; attempt <= retries; attempt++) {
      const [modelsResult, reasoningResult] = await Promise.allSettled([
        updateProvidersFromGist(SUPPORTED_MODELS_GIST_URL),
        reasoningConfigLoaded
          ? Promise.resolve()
          : updateGatewayReasoningConfig(REASONING_CONFIG_URL),
      ]);

      if (reasoningResult.status === 'fulfilled') {
        reasoningConfigLoaded = true;
      } else {
        logger.warn(
          `Attempt ${attempt} to load gateway reasoning config failed. ${
            attempt < retries
              ? 'Retrying...'
              : 'Provider-specific reasoning will use generic defaults.'
          } ${reasoningResult.reason}`
        );
      }

      if (modelsResult.status === 'fulfilled') {
        return;
      }
      logger.warn(
        `Attempt ${attempt} to load Supported Models details failed. Retrying... ${modelsResult.reason}`
      );
      if (attempt < retries) {
        await new Promise(res => setTimeout(res, delay));
      }
    }

    throw new Error(
      'Cannot instantiate InferenceLab as it failed to load Supported Models details from Gist after multiple attempts. Please provide correct value of environment key SUPPORTED_MODELS_URL or leave it undefined.'
    );
  }

  private resolveGatewayConfig(
    configuredGateway?: GatewayConfig
  ): GatewayConfig | undefined {
    // Canonical URL env var is `GATEWAY_BASE_URL` — works for ANY
    // OpenAI-compatible gateway. The SDK detects which flavour (OpenRouter vs
    // LLM Gateway vs other) from the hostname and picks the right API key
    // from the existing `OPENROUTER_API_KEY` / `LLM_GATEWAY_API_KEY` vars.
    //
    // Legacy `LLM_GATEWAY_BASE_URL` / `OPENROUTER_BASE_URL` are kept as
    // fallbacks. If no URL is set at all, OpenRouter is the default when
    // OPENROUTER_API_KEY is present.
    const llmGatewayApiKey = process.env.LLM_GATEWAY_API_KEY;
    const openRouterApiKey = process.env.OPENROUTER_API_KEY;
    const commonGatewayApiKey = process.env.GATEWAY_API_KEY;
    const defaultLLMGatewayBaseUrl =
      llmGatewayApiKey !== undefined && llmGatewayApiKey !== ''
        ? LLM_GATEWAY_DEFAULT_BASE_URL
        : undefined;
    const defaultOpenRouterBaseUrl =
      openRouterApiKey !== undefined && openRouterApiKey !== ''
        ? OPENROUTER_DEFAULT_BASE_URL
        : undefined;
    const gatewayBaseUrl =
      configuredGateway?.baseUrl ??
      process.env.GATEWAY_BASE_URL ??
      process.env.LLM_GATEWAY_BASE_URL ??
      process.env.OPENROUTER_BASE_URL ??
      defaultOpenRouterBaseUrl ??
      defaultLLMGatewayBaseUrl;
    // Pair the API key with whichever base URL won above, so a user with both
    // OPENROUTER_API_KEY and LLM_GATEWAY_API_KEY set doesn't end up sending an
    // OpenRouter key to LLM Gateway (or vice versa). `detectGatewayTypeFromUrl`
    // is the single source of truth for which gateway a base URL points at —
    // used here AND in InferenceLabChatClient.
    const gatewayType = detectGatewayTypeFromUrl(gatewayBaseUrl);
    const gatewayApiKey =
      configuredGateway?.apiKey ??
      (gatewayType === 'llmgateway'
        ? llmGatewayApiKey
        : gatewayType === 'openrouter'
          ? openRouterApiKey
          : commonGatewayApiKey) ??
      commonGatewayApiKey;

    if (
      gatewayBaseUrl !== undefined &&
      gatewayBaseUrl !== '' &&
      (gatewayApiKey === undefined || gatewayApiKey === '')
    ) {
      const specificKeyHint =
        gatewayType === 'llmgateway'
          ? '`LLM_GATEWAY_API_KEY`'
          : gatewayType === 'openrouter'
            ? '`OPENROUTER_API_KEY`'
            : '`GATEWAY_API_KEY`';
      throw new MissingApiKeyError(
        `Gateway base URL is configured (detected gateway: ${gatewayType}) but no API key is set. ` +
          `Provide \`config.gateway.apiKey\`, ${specificKeyHint}, or \`GATEWAY_API_KEY\` (common).`
      );
    }

    if (
      (gatewayBaseUrl === undefined || gatewayBaseUrl === '') &&
      gatewayApiKey !== undefined &&
      gatewayApiKey !== ''
    ) {
      throw new MissingApiKeyError(
        'Gateway API key is configured but no gateway base URL is set. Provide `config.gateway.baseUrl` or set `GATEWAY_BASE_URL` (or the legacy `LLM_GATEWAY_BASE_URL` / `OPENROUTER_BASE_URL`).'
      );
    }

    if (
      gatewayBaseUrl === undefined ||
      gatewayBaseUrl === '' ||
      gatewayApiKey === undefined ||
      gatewayApiKey === ''
    ) {
      return undefined;
    }

    // Validate gateway URL is HTTPS to prevent SSRF
    try {
      const parsedUrl = new URL(gatewayBaseUrl);
      if (parsedUrl.protocol !== 'https:') {
        throw new MissingApiKeyError(
          `Gateway base URL must use HTTPS. Got: ${parsedUrl.protocol}`
        );
      }
    } catch (error) {
      if (error instanceof MissingApiKeyError) throw error;
      throw new MissingApiKeyError(
        `Invalid gateway base URL: ${gatewayBaseUrl}`
      );
    }

    const gatewayHeaders: Record<string, string> = {
      ...(configuredGateway?.headers ?? {}),
    };

    if (gatewayType === 'openrouter') {
      if (
        gatewayHeaders['HTTP-Referer'] === undefined &&
        process.env.OPENROUTER_HTTP_REFERER !== undefined &&
        process.env.OPENROUTER_HTTP_REFERER !== ''
      ) {
        gatewayHeaders['HTTP-Referer'] = process.env.OPENROUTER_HTTP_REFERER;
      }
      if (
        gatewayHeaders['X-Title'] === undefined &&
        process.env.OPENROUTER_X_TITLE !== undefined &&
        process.env.OPENROUTER_X_TITLE !== ''
      ) {
        gatewayHeaders['X-Title'] = process.env.OPENROUTER_X_TITLE;
      }
    }

    const providerName =
      configuredGateway?.providerName ?? process.env.LLM_GATEWAY_PROVIDER_NAME;
    const includeProviderInModelNameEnv =
      process.env.LLM_GATEWAY_INCLUDE_PROVIDER_IN_MODEL_NAME;
    const includeProviderInModelName =
      configuredGateway?.includeProviderInModelName ??
      (typeof includeProviderInModelNameEnv === 'string'
        ? includeProviderInModelNameEnv.toLowerCase() !== 'false'
        : undefined);

    return {
      ...configuredGateway,
      baseUrl: gatewayBaseUrl,
      apiKey: gatewayApiKey,
      headers:
        Object.keys(gatewayHeaders).length > 0 ? gatewayHeaders : undefined,
      providerName,
      includeProviderInModelName,
    };
  }

  public async modelSelect(
    body: ModelSelectPayload
  ): Promise<ModelSelectResponse> {
    // Refreshes the model catalog only when its TTL has expired.
    await ensureModelCatalog();
    return this.router.modelSelect(body);
  }

  public completions = {
    create: async (body: CompletionsPayload): Promise<CompletionsResponse> => {
      await ensureModelCatalog();
      return this.llmChatService.completions(body);
    },
  };
}

export default InferenceLab;

export { ModelCatalogError } from './errors';
export {
  MissingApiKeyError,
  BadRequestError,
  UnsupportedModelError,
} from './errors';
export type { Config, GatewayConfig } from './types';
export type { CompletionsPayload } from './schemas/completions.schema';
export type { ModelSelectPayload } from './schemas/modelSelect.schema';
export type { CompletionsResponse, ModelSelectResponse };

/**
 * @deprecated Use `InferenceLab` instead. `IronLabs` was the canonical export
 * of the `ironlabs` package (2.x) and will be removed in a future major.
 */
export { InferenceLab as IronLabs };

/**
 * @deprecated Use `InferenceLab` instead. Kept for code written against the
 * `ironlabsai` package and will be removed in a future major.
 */
export { InferenceLab as IronlabsAI };

/**
 * @deprecated Use `InferenceLab` instead. Kept for code written against the
 * original `ironaai` package and will be removed in a future major.
 */
export { InferenceLab as IronaAI };
