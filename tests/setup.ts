// The InferenceLab model catalog gate is on by default and would fetch the
// catalog over the network. Unit tests run with it off; the gate's own tests
// (tests/unit/utils/modelCatalog.test.ts) turn it on per test with a mocked
// axios.
process.env.MODEL_CATALOG_URL = 'off';

// Global test setup
beforeEach(() => {
  // Reset modules between tests to ensure clean state
  jest.resetModules();
});

afterEach(() => {
  // Clear all mocks after each test
  jest.clearAllMocks();

  // Restore console methods if they were mocked
  if ((console.log as any).mockRestore) {
    (console.log as any).mockRestore();
  }
  if ((console.warn as any).mockRestore) {
    (console.warn as any).mockRestore();
  }
  if ((console.error as any).mockRestore) {
    (console.error as any).mockRestore();
  }
});
