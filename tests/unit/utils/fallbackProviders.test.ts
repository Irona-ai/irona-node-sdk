jest.mock('axios');
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import axios from 'axios';

import { UnsupportedModelError } from '../../../src/errors';
import { InferenceLabRouterClient } from '../../../src/inferencelab-router-client/InferenceLabRouterClient';
import {
  ensureModelCatalog,
  resetModelCatalogCache,
} from '../../../src/model_catalog';
import { APIRouter } from '../../../src/router/api-router';
import { LocalRouter } from '../../../src/router/local';
import type { ModelSelectPayload } from '../../../src/schemas/modelSelect.schema';
import { updateProvidersFromGist } from '../../../src/supported_models';
import {
  getSupportedProviderAndModelArray,
  LEGACY_DEFAULT_FALLBACK_PROVIDERS,
  resolveFallbackProviders,
} from '../../../src/utils/providerAndModelUtils';

const mockedGet = axios.get as jest.Mock;
const mockedRequest = axios.request as jest.Mock;

const provider = (models: string[]) => ({
  icon: '',
  api_key: 'KEY',
  models,
  capabilities: Object.fromEntries(models.map(m => [m, ['text']])),
  price: {},
  availableForChatApp: {},
  descriptions: {},
});

// llm-pricing-info: knows the legacy fallback pair and some newer models.
const pricingList = {
  openai: provider(['gpt-4o-mini', 'gpt-5.6-sol', 'gpt-6-astra']),
  anthropic: provider(['claude-3-5-haiku-20241022', 'claude-opus-4-8']),
  deepseek: provider(['deepseek-v4.1-flash']),
};

// Gated catalog: none of the legacy pair.
const catalog = {
  data: [
    { canonicalName: 'openai/gpt-5.6-sol' },
    { canonicalName: 'openai/gpt-6-astra' },
    { canonicalName: 'deepseek/deepseek-v4.1-flash' },
  ],
};

const body = (models: string[], fallbackModels?: string[]) =>
  ({
    messages: [{ role: 'user', content: 'hi' }],
    models,
    ...(fallbackModels ? { fallbackModels } : {}),
  }) as unknown as ModelSelectPayload;

const savedUrl = process.env.MODEL_CATALOG_URL;

beforeAll(async () => {
  mockedGet.mockResolvedValueOnce({ data: pricingList });
  await updateProvidersFromGist('https://pricing.test/model_pricing.json');
});

afterAll(() => {
  process.env.MODEL_CATALOG_URL = savedUrl;
});

describe('resolveFallbackProviders, gate off', () => {
  beforeEach(() => {
    process.env.MODEL_CATALOG_URL = 'off';
  });

  it('returns the legacy default pair (unchanged 2.x behaviour)', () => {
    expect(resolveFallbackProviders(body(['openai/gpt-5.6-sol']))).toEqual(
      LEGACY_DEFAULT_FALLBACK_PROVIDERS
    );
  });

  it('uses fallbackModels from the request as given', () => {
    expect(
      resolveFallbackProviders(
        body(['openai/gpt-5.6-sol'], ['anthropic/claude-3-haiku-20240307'])
      )
    ).toEqual([{ provider: 'anthropic', model: 'claude-3-haiku-20240307' }]);
  });
});

describe('resolveFallbackProviders, gate on', () => {
  beforeEach(async () => {
    process.env.MODEL_CATALOG_URL = 'https://catalog.test/models';
    resetModelCatalogCache();
    mockedGet.mockReset();
    mockedGet.mockResolvedValueOnce({ status: 200, data: catalog });
    await ensureModelCatalog();
  });

  it('drops the legacy pair and uses the first 2 gated request models', () => {
    expect(
      resolveFallbackProviders(
        body([
          'anthropic/claude-opus-4-8', // not in the catalog
          'openai/gpt-6-astra',
          'openai/gpt-6-astra', // duplicate
          'deepseek/deepseek-v4.1-flash',
          'openai/gpt-5.6-sol',
        ])
      )
    ).toEqual([
      { provider: 'openai', model: 'gpt-6-astra' },
      { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    ]);
  });

  it('keeps a legacy default when it is in the catalog', async () => {
    resetModelCatalogCache();
    mockedGet.mockResolvedValueOnce({
      status: 200,
      data: {
        data: [...catalog.data, { canonicalName: 'openai/gpt-4o-mini' }],
      },
    });
    await ensureModelCatalog();
    expect(
      resolveFallbackProviders(
        body(['openai/gpt-5.6-sol', 'openai/gpt-6-astra'])
      )
    ).toEqual([
      { provider: 'openai', model: 'gpt-4o-mini' },
      { provider: 'openai', model: 'gpt-5.6-sol' },
    ]);
  });

  it('returns no fallbacks rather than ungated ones', () => {
    expect(resolveFallbackProviders(body(['openai/gpt-4o-mini']))).toEqual([]);
  });

  it('request fallbackModels still win', () => {
    expect(
      resolveFallbackProviders(
        body(['openai/gpt-5.6-sol'], ['openai/gpt-6-astra'])
      )
    ).toEqual([{ provider: 'openai', model: 'gpt-6-astra' }]);
  });

  it('all three routers return gated default fallbacks', async () => {
    const models = ['openai/gpt-6-astra', 'openai/gpt-5.6-sol'];
    const expected = [
      { provider: 'openai', model: 'gpt-6-astra' },
      { provider: 'openai', model: 'gpt-5.6-sol' },
    ];
    // Single-model shortcut exercises getFallbackProviders without the network.
    const single = body(['openai/gpt-6-astra']);
    const singleExpected = [{ provider: 'openai', model: 'gpt-6-astra' }];

    const routerClient = new InferenceLabRouterClient({
      baseUrl: 'https://r.test',
      apiKey: 'sk_x',
    });
    expect((await routerClient.modelSelect(single)).fallbackProviders).toEqual(
      singleExpected
    );

    const apiRouter = new APIRouter({
      type: 'api',
      baseUrl: 'https://r.test',
      apiKey: 'k',
    });
    expect((await apiRouter.modelSelect(single)).fallbackProviders).toEqual(
      singleExpected
    );

    // Router API error path attaches fallbacks too.
    mockedRequest.mockResolvedValueOnce({
      data: { providers: [], error: 'boom' },
    });
    expect(
      (await routerClient.modelSelect(body(models))).fallbackProviders
    ).toEqual(expected);

    const local = new LocalRouter();
    expect((await local.modelSelect(body(models))).fallbackProviders).toEqual(
      expected
    );
  });

  it('a request with only non-catalog models gets a clear error', async () => {
    expect(() =>
      getSupportedProviderAndModelArray([
        'openai/gpt-4o-mini',
        'anthropic/claude-opus-4-8',
      ])
    ).toThrow(UnsupportedModelError);
    const router = new InferenceLabRouterClient({
      baseUrl: 'https://r.test',
      apiKey: 'sk_x',
    });
    await expect(
      router.modelSelect(body(['openai/gpt-4o-mini']))
    ).rejects.toThrow(
      /not in the InferenceLab model catalog: openai\/gpt-4o-mini\. .*MODEL_CATALOG_URL=off/
    );
  });

  it('mixed requests still skip just the refused models', () => {
    expect(
      getSupportedProviderAndModelArray([
        'openai/gpt-4o-mini',
        'openai/gpt-6-astra',
      ])
    ).toEqual([{ provider: 'openai', model: 'gpt-6-astra' }]);
  });
});
