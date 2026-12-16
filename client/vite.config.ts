import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const target = process.env.API_URL ?? 'http://localhost:3000';
export default defineConfig({
  plugins: [svelte()],
  server: { port: 5173, proxy: { '/api': target, '/ws': { target, ws: true } } },
});
