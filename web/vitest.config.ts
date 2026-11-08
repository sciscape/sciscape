import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const sciBundle = fileURLToPath(new URL('./src/vendor/sci/sci.bundle.js', import.meta.url));

export default defineConfig({
  plugins: [
    {
      // The vendored bundle references a source map that is not vendored; drop the comment.
      name: 'strip-vendored-sourcemap-comment',
      enforce: 'pre',
      load(id) {
        return id === sciBundle ? readFileSync(id, 'utf8').replace(/^\/\/# sourceMappingURL=.*$/m, '') : null;
      },
    },
  ],
  resolve: {
    alias: { '@sci/core': sciBundle },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
  },
});
