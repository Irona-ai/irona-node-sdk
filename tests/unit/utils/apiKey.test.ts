jest.mock('axios');
jest.mock('../../../src/supported_models', () => ({
  updateProvidersFromGist: jest.fn().mockResolvedValue(undefined),
  isSupportedModel: jest.fn().mockReturnValue(true),
  doesModelSupportMediaTypes: jest.fn().mockReturnValue(true),
  doesModelSupportWebSearch: jest.fn().mockReturnValue(false),
  doesModelSupportReasoning: jest.fn().mockReturnValue(false),
  getOpenRouterIdentifier: jest.fn().mockReturnValue(null),
  getModelPrefix: jest.fn().mockReturnValue(null),
  providerApiKeyName: jest.fn().mockReturnValue('API_KEY'),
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

import { MissingApiKeyError, ModelCatalogError } from '../../../src/errors';
import DefaultExport, {
  InferenceLab,
  IronaAI,
  IronLabs,
  IronlabsAI,
} from '../../../src/index';
import { resetModelCatalogCache } from '../../../src/model_catalog';
import type { ModelSelectPayload } from '../../../src/schemas/modelSelect.schema';
import { InferenceLabRouterClient } from '../../../src/inferencelab-router-client/InferenceLabRouterClient';
import {
  API_KEY_ENV_VARS,
  resetApiKeyDeprecationWarning,
  resolveApiKey,
  resolveApiKeyFromEnv,
} from '../../../src/utils/apiKey';
import { logger } from '../../../src/utils/logger';

const mockedRequest = axios.request as jest.Mock;

const twoModels: ModelSelectPayload = {
  messages: [{ role: 'user', content: 'hi' }],
  models: ['openai/gpt-4o-mini', 'anthropic/claude-opus-4-8'],
};

describe('InferenceLab API key resolution', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const name of API_KEY_ENV_VARS) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    resetApiKeyDeprecationWarning();
    (logger.warn as jest.Mock).mockClear();
    mockedRequest.mockReset();
  });

  afterEach(() => {
    for (const name of API_KEY_ENV_VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('looks up env vars in the documented order', () => {
    expect([...API_KEY_ENV_VARS]).toEqual([
      'INFERENCELAB_KEY',
      'INFERENCELAB_API_KEY',
      'IRONLABS_API_KEY',
      'IRONLABS_AI_API_KEY',
      'IRONAAI_API_KEY',
    ]);
    expect(
      resolveApiKeyFromEnv({
        IRONAAI_API_KEY: 'sk_d',
        IRONLABS_API_KEY: 'sk_c',
        INFERENCELAB_API_KEY: 'sk_b',
      })
    ).toEqual({ apiKey: 'sk_b', source: 'INFERENCELAB_API_KEY' });
    expect(resolveApiKeyFromEnv({ INFERENCELAB_KEY: '' })).toEqual({
      apiKey: '',
    });
  });

  it('config.apiKey wins over every env var', () => {
    expect(resolveApiKey('sk_cfg', { INFERENCELAB_KEY: 'sk_env' })).toEqual({
      apiKey: 'sk_cfg',
      source: 'config',
    });
    expect(resolveApiKey('', { INFERENCELAB_KEY: 'sk_env' }).source).toBe(
      'INFERENCELAB_KEY'
    );
  });

  it('INFERENCELAB_KEY and INFERENCELAB_API_KEY do not warn', () => {
    resolveApiKey(undefined, { INFERENCELAB_KEY: 'sk_a' });
    resolveApiKey(undefined, { INFERENCELAB_API_KEY: 'sk_a' });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('a legacy var warns once per process', () => {
    resolveApiKey(undefined, { IRONLABS_API_KEY: 'sk_a' });
    resolveApiKey(undefined, { IRONAAI_API_KEY: 'sk_a' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('IRONLABS_API_KEY is deprecated')
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('INFERENCELAB_KEY')
    );
  });

  it.each(['IRONLABS_API_KEY', 'IRONLABS_AI_API_KEY', 'IRONAAI_API_KEY'])(
    'createInstance still works with only %s',
    async name => {
      process.env[name] = 'sk_legacy_key';
      await expect(InferenceLab.createInstance()).resolves.toBeDefined();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(name));
    }
  );

  it('createInstance: INFERENCELAB_KEY wins over legacy names', async () => {
    process.env.INFERENCELAB_KEY = 'sk_new_key';
    // A legacy value without the sk_ prefix would throw if it were picked.
    process.env.IRONLABS_API_KEY = 'bad_legacy';
    await expect(InferenceLab.createInstance()).resolves.toBeDefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('the missing-key error names INFERENCELAB_KEY only', async () => {
    const err = await InferenceLab.createInstance().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MissingApiKeyError);
    expect((err as Error).message).toContain('INFERENCELAB_KEY');
    expect((err as Error).message).not.toContain('IRONLABS');
  });

  it('modelSelect sends config.apiKey with no env var set (bug fix)', async () => {
    mockedRequest.mockResolvedValueOnce({
      data: { providers: [], error: null },
    });
    const client = await InferenceLab.createInstance({ apiKey: 'sk_cfg' });
    await client.modelSelect(twoModels);
    expect(mockedRequest).toHaveBeenCalledTimes(1);
    expect(mockedRequest.mock.calls[0][0].headers.Authorization).toBe(
      'Bearer sk_cfg'
    );
  });

  it('modelSelect falls back to INFERENCELAB_KEY', async () => {
    process.env.INFERENCELAB_KEY = 'sk_env';
    mockedRequest.mockResolvedValueOnce({
      data: { providers: [], error: null },
    });
    const client = await InferenceLab.createInstance();
    await client.modelSelect(twoModels);
    expect(mockedRequest.mock.calls[0][0].headers.Authorization).toBe(
      'Bearer sk_env'
    );
  });

  it('router client without any key throws a MissingApiKeyError', async () => {
    const router = new InferenceLabRouterClient({ baseUrl: 'https://r.test' });
    await expect(router.modelSelect(twoModels)).rejects.toThrow(
      'INFERENCELAB_KEY'
    );
    expect(mockedRequest).not.toHaveBeenCalled();
  });
});

describe('exports', () => {
  it('default and deprecated named exports are the same class', () => {
    expect(DefaultExport).toBe(InferenceLab);
    expect(IronLabs).toBe(InferenceLab);
    expect(IronlabsAI).toBe(InferenceLab);
    expect(IronaAI).toBe(InferenceLab);
  });
});

describe('createInstance and the model catalog gate', () => {
  const mockedGet = axios.get as jest.Mock;
  const savedUrl = process.env.MODEL_CATALOG_URL;

  beforeEach(() => {
    delete process.env.MODEL_CATALOG_URL; // default: gate on
    resetModelCatalogCache();
    mockedGet.mockReset();
  });

  afterAll(() => {
    process.env.MODEL_CATALOG_URL = savedUrl;
  });

  it('loads the catalog once and reuses it across instances', async () => {
    mockedGet.mockResolvedValue({
      status: 200,
      data: { data: [{ canonicalName: 'openai/gpt-4o-mini' }] },
    });
    await InferenceLab.createInstance({ apiKey: 'sk_cfg' });
    await InferenceLab.createInstance({ apiKey: 'sk_cfg' });
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });

  it('fails closed when no catalog can be loaded', async () => {
    mockedGet.mockResolvedValue({ status: 401, data: null });
    await expect(
      InferenceLab.createInstance({ apiKey: 'sk_cfg' })
    ).rejects.toThrow(ModelCatalogError);
    expect(mockedGet).toHaveBeenCalledTimes(2); // prod, then staging
  });
});
