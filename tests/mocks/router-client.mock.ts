jest.mock('../../src/inferencelab-router-client/InferenceLabRouterClient');

import type { InferenceLabRouterClient } from '../../src/inferencelab-router-client/InferenceLabRouterClient';

export const createMockRouterClient =
  (): jest.Mocked<InferenceLabRouterClient> => {
    return {
      modelSelect: jest.fn(),
    } as any;
  };

export const setupRouterSuccess = (
  mockRouter: jest.Mocked<InferenceLabRouterClient>,
  provider = 'openai',
  model = 'gpt-4o-mini'
) => {
  mockRouter.modelSelect.mockResolvedValue({
    providers: [{ provider, model }],
    fallbackProviders: [],
    error: null,
    success: true,
    message: 'OK',
    statusCode: 200,
  });
};

export const setupRouterError = (
  mockRouter: jest.Mocked<InferenceLabRouterClient>
) => {
  mockRouter.modelSelect.mockResolvedValue({
    providers: [],
    fallbackProviders: [],
    error: 'Router error',
    success: false,
    message: 'Router error',
    statusCode: 500,
  });
};

export const setupRouterNetworkError = (
  mockRouter: jest.Mocked<InferenceLabRouterClient>
) => {
  mockRouter.modelSelect.mockRejectedValue(new Error('Network error'));
};
