import { defineConfig } from 'vite';

export default defineConfig({
    build: {
        outDir: 'JS',
        emptyOutDir: false,
        assetsDir: '',
        rolldownOptions: {
            input: 'JS/index.js',
            output: {
                format: 'iife',
                entryFileNames: 'app.js',
                inlineDynamicImports: true,
            },
        },
    },
});
