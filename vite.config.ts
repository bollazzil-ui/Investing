import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  // API keys live in .env.local (git-ignored; see .env.example). They are read
  // here, in the dev server, and attached by the proxy — the browser bundle
  // never sees them. Only VITE_-prefixed variables reach client code, so these
  // names deliberately have no prefix.
  const env = loadEnv(mode, '.', '');
  const openFigiKey = env.OPENFIGI_API_KEY?.trim();
  const apifyToken = env.APIFY_TOKEN?.trim();
  // Apify writes actor IDs as user~name in URLs; accept user/name too.
  const apifyActor = (env.APIFY_GOOGLE_FINANCE_ACTOR?.trim() || 'johnvc~google-finance-api').replace('/', '~');

  return {
    plugins: [react(), tailwindcss()],
    server: {
      proxy: {
        // Share prices: Google Finance through an Apify actor. The proxy adds
        // the token and the actor, so the browser only ever posts the input.
        // `run-sync-get-dataset-items` waits for the run and answers with its
        // dataset, one row per symbol.
        '/api/apify/run': {
          target: 'https://api.apify.com',
          changeOrigin: true,
          rewrite: () =>
            `/v2/acts/${apifyActor}/run-sync-get-dataset-items`,
          headers: apifyToken ? { Authorization: `Bearer ${apifyToken}` } : undefined,
        },
        // Dev-only proxy for Yahoo Finance, now used only as the FX fallback.
        // Yahoo does not send CORS headers, so a browser cannot call it
        // directly. In production, point this path at your own small proxy
        // (see README > Live quotes).
        // OpenFIGI is documented as CORS-enabled; its path is the fallback the
        // lookup retries on if a browser refuses the direct call.
        '/api/yahoo': {
          target: 'https://query1.finance.yahoo.com',
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/api\/yahoo/, ''),
        },
        '/api/openfigi': {
          target: 'https://api.openfigi.com',
          changeOrigin: true,
          rewrite: (p) => p.replace(/^\/api\/openfigi/, ''),
          headers: openFigiKey ? { 'X-OPENFIGI-APIKEY': openFigiKey } : undefined,
        },
      },
    },
  };
});
