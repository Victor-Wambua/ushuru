// Loaded before every test file (`node --import ./tests/netGuard.ts`). A test that tries to reach the
// network, and so a live gateway, fails loudly. Tests that need HTTP pass their own fake `fetch`.
globalThis.fetch = (() => {
  throw new Error('The network is blocked in tests: pass a fake fetch or use the simulator.');
}) as typeof fetch;
