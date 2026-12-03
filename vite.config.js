import { defineConfig } from 'vite';

// base 設為相對路徑，GitHub Pages 放在 /<repo>/ 子路徑下也能正常載入。
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
});
