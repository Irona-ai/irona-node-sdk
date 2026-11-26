export const DEFAULT_BASE_URL = 'https://irona-ai--model-select.modal.run';
export const SUPPORTED_MODELS_DEFAULT_URL =
  'https://raw.githubusercontent.com/Irona-ai/llm-pricing-info/refs/heads/main/model_pricing.json';
export const REASONING_CONFIG_DEFAULT_URL =
  'https://raw.githubusercontent.com/Irona-ai/llm-pricing-info/refs/heads/development/reasoning_config.json';
export const INFERENCELAB_API_KEY_PREFIX = 'sk_';
/** @deprecated Use INFERENCELAB_API_KEY_PREFIX */
export const IRONLABS_AI_API_KEY_PREFIX = INFERENCELAB_API_KEY_PREFIX;
/** @deprecated Use INFERENCELAB_API_KEY_PREFIX */
export const IRONAAI_API_KEY_PREFIX = INFERENCELAB_API_KEY_PREFIX;

// InferenceLab model catalog (Studio's gated list: OpenRouter's weekly top
// ~30 text models plus curated and image models). See src/model_catalog.ts.
export const MODEL_CATALOG_PROD_URL =
  'https://studio.inferencelab.co/api/v1/models';
export const MODEL_CATALOG_STAGING_URL =
  'https://stg-studio.inferencelab.co/api/v1/models';
export const MODEL_CATALOG_DEFAULT_TTL_SECONDS = 3600;

// Default base URLs for each supported OpenAI-compatible gateway. Used both
// as the auto-resolved fallback when only an API key is set and as the
// source-of-truth for hostname detection in `gatewayType.ts`.
export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
export const LLM_GATEWAY_DEFAULT_BASE_URL = 'https://api.llmgateway.io/v1';
