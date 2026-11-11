import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const sciBundle = fileURLToPath(new URL('./src/vendor/sci/sci.bundle.js', import.meta.url));

export default defineConfig({
  plugins: [
    {
      name: 'protocol-markdown',
      load(id) {
        return id.endsWith('/src/vendor/protocol/README.md') || /\/src\/journal\/[^/]+\.md$/.test(id)
          ? `export default ${JSON.stringify(readFileSync(id, 'utf8'))};`
          : null;
      },
    },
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
