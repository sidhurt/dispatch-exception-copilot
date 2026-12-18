import { defineConfig } from 'vitest/config';

// Starting the in-process databases is slow on a busy machine.
export default defineConfig({ test: { hookTimeout: 60_000, testTimeout: 20_000 } });
