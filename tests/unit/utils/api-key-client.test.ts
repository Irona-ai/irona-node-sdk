jest.mock('../../../src/supported_models', () => ({
  updateProvidersFromGist: jest.fn().mockResolvedValue(undefined),
  doesModelSupportMediaTypes: jest.fn().mockReturnValue(true),
  doesModelSupportWebSearch: jest.fn().mockReturnValue(false),
  getOpenRouterIdentifier: jest.fn(),
  providerApiKeyName: jest.fn().mockReturnValue('API_KEY'),
  isSupportedModel: jest.fn().mockReturnValue(true),
}));
jest.mock('axios', () => ({
  __esModule: true,
  default: { request: jest.fn() },
}));
jest.mock('../../../src/utils/gatewayReasoning', () => ({
  updateGatewayReasoningConfig: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import axios from 'axios';

import { MissingApiKeyError } from '../../../src/errors';
import { IronLabs } from '../../../src/index';
import { IronlabsRouterClient } from '../../../src/ironlabs-router-client/IronlabsRouterClient';
import type { ModelSelectPayload } from '../../../src/schemas/modelSelect.schema';
import { logger } from '../../../src/utils/logger';

// Every env var the constructor reads, so ambient router/gateway settings on a
// developer machine can't change what these tests exercise.
const KEY_VARS = [
  'INFERENCELAB_API_KEY',
  'IRONLABS_API_KEY',
  'IRONLABS_AI_API_KEY',
  'IRONAAI_API_KEY',
  'ROUTER_TYPE',
  'ROUTER_BASE_URL',
  'ROUTER_API_KEY',
  'ROUTER_ENDPOINT',
  'GATEWAY_BASE_URL',
  'GATEWAY_API_KEY',
  'LLM_GATEWAY_BASE_URL',
  'LLM_GATEWAY_API_KEY',
  'OPENROUTER_BASE_URL',
  'OPENROUTER_API_KEY',
];

const modelSelectBody = {
  messages: [{ role: 'user', content: 'hi' }],
  models: ['openai/gpt-4o-mini', 'anthropic/claude-3-5-haiku-20241022'],
} as ModelSelectPayload;

function sentAuthHeader(): unknown {
  const call = (axios.request as jest.Mock).mock.calls[0] as [
    { headers: Record<string, unknown> },
  ];
  return call[0].headers.Authorization;
}

describe('IronLabs API key environment variables', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const name of KEY_VARS) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    (logger.warn as jest.Mock).mockClear();
    (axios.request as jest.Mock).mockReset();
    (axios.request as jest.Mock).mockResolvedValue({
      data: { providers: [], error: null },
    });
  });

  afterEach(() => {
    for (const name of KEY_VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('accepts INFERENCELAB_API_KEY with no deprecation warning', async () => {
    process.env.INFERENCELAB_API_KEY = 'sk_new_key';
    await expect(IronLabs.createInstance()).resolves.toBeDefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('INFERENCELAB_API_KEY wins over every legacy name', async () => {
    process.env.INFERENCELAB_API_KEY = 'sk_new_key';
    // A legacy value without the sk_ prefix would throw if it were picked.
    process.env.IRONLABS_API_KEY = 'bad_legacy';
    process.env.IRONLABS_AI_API_KEY = 'bad_legacy';
    process.env.IRONAAI_API_KEY = 'bad_legacy';
    await expect(IronLabs.createInstance()).resolves.toBeDefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each(['IRONLABS_API_KEY', 'IRONLABS_AI_API_KEY', 'IRONAAI_API_KEY'])(
    'still works with only %s and warns to use INFERENCELAB_API_KEY',
    async name => {
      process.env[name] = 'sk_legacy_key';
      await expect(IronLabs.createInstance()).resolves.toBeDefined();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('INFERENCELAB_API_KEY')
      );
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(name));
    }
  );

  it('falls back to a legacy name when INFERENCELAB_API_KEY is empty', async () => {
    process.env.INFERENCELAB_API_KEY = '';
    process.env.IRONAAI_API_KEY = 'sk_legacy_key';
    await expect(IronLabs.createInstance()).resolves.toBeDefined();
  });

  it('config.apiKey works without any env var and does not warn', async () => {
    process.env.IRONAAI_API_KEY = 'sk_legacy_key';
    await expect(
      IronLabs.createInstance({ apiKey: 'sk_from_config' })
    ).resolves.toBeDefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('the missing-key error names INFERENCELAB_API_KEY', async () => {
    const err = await IronLabs.createInstance().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MissingApiKeyError);
    expect((err as Error).message).toContain('INFERENCELAB_API_KEY');
    expect((err as Error).message).not.toContain('IRONLABS_API_KEY');
  });

  it('treats an empty config.apiKey as unset and falls back to env', async () => {
    process.env.INFERENCELAB_API_KEY = 'sk_new_key';
    await expect(
      IronLabs.createInstance({ apiKey: '' })
    ).resolves.toBeDefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('router modelSelect sends config.apiKey, not a different env key', async () => {
    process.env.INFERENCELAB_API_KEY = 'sk_env_key';
    const router = new IronlabsRouterClient({
      apiKey: 'sk_config_key',
      baseUrl: 'http://router.test',
    });
    await router.modelSelect(modelSelectBody);
    expect(sentAuthHeader()).toBe('Bearer sk_config_key');
  });

  it('router modelSelect falls back to the env chain without config.apiKey', async () => {
    process.env.IRONAAI_API_KEY = 'sk_legacy_key';
    const router = new IronlabsRouterClient({ baseUrl: 'http://router.test' });
    await router.modelSelect(modelSelectBody);
    expect(sentAuthHeader()).toBe('Bearer sk_legacy_key');
  });
});
