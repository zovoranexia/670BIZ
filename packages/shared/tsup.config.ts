import { defineConfig } from 'tsup';

// Dual ESM + CJS build so the Next.js app, the CommonJS NestJS API and tsx scripts
// can all consume @670biz/shared. Type information keeps pointing at src/.
export default defineConfig({
  entry: { index: 'src/index.ts', rbac: 'src/rbac/index.ts' },
  format: ['esm', 'cjs'],
  outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.js' }),
  target: 'es2022',
  clean: true,
  sourcemap: true,
  splitting: false,
  dts: true,
});
