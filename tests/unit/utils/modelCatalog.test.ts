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

import { ModelCatalogError } from '../../../src/errors';
import {
  ensureModelCatalog,
  getActiveModelCatalog,
  parseModelCatalog,
  resetModelCatalogCache,
  resolveModelCatalogSource,
  resolveModelCatalogTtlMs,
} from '../../../src/model_catalog';
import {
  isSupportedModel,
  updateProvidersFromGist,
} from '../../../src/supported_models';
import {
  MODEL_CATALOG_PROD_URL,
  MODEL_CATALOG_STAGING_URL,
} from '../../../src/utils/constants';
import { validateAndGetProviderAndModel } from '../../../src/utils/providerAndModelUtils';

const mockedGet = axios.get as jest.Mock;

// llm-pricing-info's model_pricing.json shape: legacy ids the gate doesn't
// carry, and one model mapped to an OpenRouter id that it does.
const pricingList = {
  openai: {
    icon: '',
    api_key: 'OPENAI_API_KEY',
    models: ['gpt-3.5-turbo', 'gpt-4o-mini'],
    price: {},
    availableForChatApp: {},
    descriptions: {},
  },
  anthropic: {
    icon: '',
    api_key: 'ANTHROPIC_API_KEY',
    models: ['claude-opus-4-8'],
    openrouter_identifier: { 'claude-opus-4-8': 'anthropic/claude-opus-4.8' },
    price: {},
    availableForChatApp: {},
    descriptions: {},
  },
};

// Studio's GET /api/v1/models body: one row per provider endpoint, so ids
// repeat; rows carry many more fields than the gate needs.
const studioCatalog = {
  success: true,
  message: 'ok',
  statusCode: 200,
  data: [
    {
      id: '1',
      apiString: 'anthropic/claude-opus-4.8',
      canonicalName: 'anthropic/claude-opus-4.8',
      providerSlug: 'anthropic',
      gateway: 'OpenRouter',
      description: 'long text',
    },
    {
      id: '2',
      apiString: 'anthropic/claude-opus-4.8',
      canonicalName: 'anthropic/claude-opus-4.8',
      providerSlug: 'google-vertex/global',
      gateway: 'OpenRouter',
    },
    { id: '3', canonicalName: 'OpenAI/GPT-5.6-Sol', apiString: null },
    { id: '4', canonicalName: null },
  ],
};

const ok = (data: unknown) => ({ status: 200, data });
const status = (code: number) => ({
  status: code,
  data: { success: false, message: 'Unauthenticated!', data: null },
});

const savedUrl = process.env.MODEL_CATALOG_URL;
const savedTtl = process.env.MODEL_CATALOG_TTL_SECONDS;

beforeAll(async () => {
  mockedGet.mockResolvedValueOnce({ data: pricingList });
  await updateProvidersFromGist('https://pricing.test/model_pricing.json');
});

beforeEach(() => {
  delete process.env.MODEL_CATALOG_URL; // default: gate on
  delete process.env.MODEL_CATALOG_TTL_SECONDS;
  resetModelCatalogCache();
  mockedGet.mockReset();
});

afterAll(() => {
  process.env.MODEL_CATALOG_URL = savedUrl;
  if (savedTtl === undefined) delete process.env.MODEL_CATALOG_TTL_SECONDS;
  else process.env.MODEL_CATALOG_TTL_SECONDS = savedTtl;
  jest.useRealTimers();
});

describe('resolveModelCatalogSource', () => {
  it('is on by default: prod first, staging fallback', () => {
    expect(resolveModelCatalogSource({})).toEqual({
      mode: 'default',
      urls: [MODEL_CATALOG_PROD_URL, MODEL_CATALOG_STAGING_URL],
    });
    expect(resolveModelCatalogSource({ MODEL_CATALOG_URL: '  ' }).mode).toBe(
      'default'
    );
  });

  it.each(['off', 'OFF', 'false', '0', 'none'])('%s disables the gate', v => {
    expect(resolveModelCatalogSource({ MODEL_CATALOG_URL: v })).toEqual({
      mode: 'off',
    });
  });

  it('an explicit URL is used alone', () => {
    expect(
      resolveModelCatalogSource({ MODEL_CATALOG_URL: 'https://x.test/m' })
    ).toEqual({ mode: 'explicit', urls: ['https://x.test/m'] });
  });

  it('TTL defaults to 3600 s and ignores invalid values', () => {
    expect(resolveModelCatalogTtlMs({})).toBe(3_600_000);
    expect(resolveModelCatalogTtlMs({ MODEL_CATALOG_TTL_SECONDS: '60' })).toBe(
      60_000
    );
    expect(resolveModelCatalogTtlMs({ MODEL_CATALOG_TTL_SECONDS: '-1' })).toBe(
      3_600_000
    );
    expect(resolveModelCatalogTtlMs({ MODEL_CATALOG_TTL_SECONDS: 'x' })).toBe(
      3_600_000
    );
  });
});

describe('parseModelCatalog', () => {
  it('keeps only canonicalName/apiString ids, deduplicated and lowercased', () => {
    expect([...parseModelCatalog(studioCatalog)].sort()).toEqual([
      'anthropic/claude-opus-4.8',
      'openai/gpt-5.6-sol',
    ]);
  });

  it('accepts a plain array of ids', () => {
    expect([...parseModelCatalog(['Z-AI/GLM-5.3', ''])]).toEqual([
      'z-ai/glm-5.3',
    ]);
  });

  it('returns an empty set for unknown shapes', () => {
    expect(parseModelCatalog({ nope: true }).size).toBe(0);
    expect(parseModelCatalog(null).size).toBe(0);
  });
});

describe('model catalog gate', () => {
  it('default-on: loads prod and gates models', async () => {
    mockedGet.mockResolvedValueOnce(ok(studioCatalog));
    await ensureModelCatalog();
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet.mock.calls[0][0]).toBe(MODEL_CATALOG_PROD_URL);
    // Legacy ids outside the gate are refused.
    expect(isSupportedModel('openai', 'gpt-3.5-turbo')).toBe(false);
    // Gated by OpenRouter identifier.
    expect(isSupportedModel('anthropic', 'claude-opus-4-8')).toBe(true);
    // Gated by its own id, even though llm-pricing-info doesn't list it.
    expect(isSupportedModel('openai', 'gpt-5.6-sol')).toBe(true);
    // openrouter/<vendor>/<model> matches by the OpenRouter id.
    expect(isSupportedModel('openrouter', 'anthropic/claude-opus-4.8')).toBe(
      true
    );
  });

  it('prod non-200 (401) falls back to staging', async () => {
    mockedGet
      .mockResolvedValueOnce(status(401))
      .mockResolvedValueOnce(ok(studioCatalog));
    const ids = await ensureModelCatalog();
    expect(mockedGet.mock.calls.map(c => c[0])).toEqual([
      MODEL_CATALOG_PROD_URL,
      MODEL_CATALOG_STAGING_URL,
    ]);
    expect(ids?.has('openai/gpt-5.6-sol')).toBe(true);
  });

  it('prod network error also falls back to staging', async () => {
    mockedGet
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(ok(studioCatalog));
    await expect(ensureModelCatalog()).resolves.not.toBeNull();
  });

  it('an explicit URL is used alone, with no fallback', async () => {
    process.env.MODEL_CATALOG_URL = 'https://catalog.test/models';
    mockedGet.mockResolvedValueOnce(status(401));
    await expect(ensureModelCatalog()).rejects.toBeInstanceOf(
      ModelCatalogError
    );
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet.mock.calls[0][0]).toBe('https://catalog.test/models');
  });

  it('off: no fetch, the llm-pricing-info list decides', async () => {
    process.env.MODEL_CATALOG_URL = 'off';
    await expect(ensureModelCatalog()).resolves.toBeNull();
    expect(mockedGet).not.toHaveBeenCalled();
    expect(isSupportedModel('openai', 'gpt-3.5-turbo')).toBe(true);
    expect(isSupportedModel('openai', 'gpt-5.6-sol')).toBe(false);
  });

  it('fails closed with an error naming MODEL_CATALOG_URL and the opt-out', async () => {
    mockedGet
      .mockResolvedValueOnce(status(401))
      .mockResolvedValueOnce(status(503));
    const err = (await ensureModelCatalog().catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(ModelCatalogError);
    expect(err.message).toContain(
      `${MODEL_CATALOG_PROD_URL} answered HTTP 401`
    );
    expect(err.message).toContain(
      `${MODEL_CATALOG_STAGING_URL} answered HTTP 503`
    );
    expect(err.message).toContain('MODEL_CATALOG_URL=off');
    expect(err.message).toContain('Set MODEL_CATALOG_URL');
    // Never an open list: model checks refuse to run ungated.
    expect(() => isSupportedModel('openai', 'gpt-3.5-turbo')).toThrow(
      ModelCatalogError
    );
  });

  it('an empty catalog counts as a failure', async () => {
    process.env.MODEL_CATALOG_URL = 'https://catalog.test/models';
    mockedGet.mockResolvedValueOnce(ok({ data: [] }));
    await expect(ensureModelCatalog()).rejects.toThrow('empty catalog');
  });

  it('caches for the TTL and refetches after it', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-26T00:00:00Z') });
    try {
      process.env.MODEL_CATALOG_TTL_SECONDS = '600';
      mockedGet.mockResolvedValue(ok(studioCatalog));
      await ensureModelCatalog();
      await ensureModelCatalog();
      jest.setSystemTime(new Date('2026-11-26T00:09:59Z'));
      await ensureModelCatalog();
      expect(mockedGet).toHaveBeenCalledTimes(1);
      jest.setSystemTime(new Date('2026-11-26T00:10:01Z'));
      await ensureModelCatalog();
      expect(mockedGet).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('concurrent callers share one in-flight fetch', async () => {
    let resolve: (v: unknown) => void = () => undefined;
    mockedGet.mockReturnValueOnce(new Promise(r => (resolve = r)));
    const calls = [ensureModelCatalog(), ensureModelCatalog()];
    calls.push(ensureModelCatalog());
    resolve(ok(studioCatalog));
    const results = await Promise.all(calls);
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(results[0]).toBe(results[1]);
    expect(results[1]).toBe(results[2]);
  });

  it('a failed refresh keeps the previous catalog', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-26T00:00:00Z') });
    try {
      process.env.MODEL_CATALOG_URL = 'https://catalog.test/models';
      process.env.MODEL_CATALOG_TTL_SECONDS = '10';
      mockedGet.mockResolvedValueOnce(ok(studioCatalog));
      await ensureModelCatalog();
      jest.setSystemTime(new Date('2026-11-26T00:00:11Z'));
      mockedGet.mockResolvedValueOnce(status(500));
      const ids = await ensureModelCatalog();
      expect(ids?.has('openai/gpt-5.6-sol')).toBe(true);
      expect(getActiveModelCatalog()).toBe(ids);
    } finally {
      jest.useRealTimers();
    }
  });

  it('UnsupportedModelError names the catalog when the gate refuses a model', async () => {
    mockedGet.mockResolvedValueOnce(ok(studioCatalog));
    await ensureModelCatalog();
    expect(() =>
      validateAndGetProviderAndModel('openai/gpt-3.5-turbo')
    ).toThrow('not in the InferenceLab model catalog');
  });
});
