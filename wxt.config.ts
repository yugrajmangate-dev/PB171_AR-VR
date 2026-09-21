import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: ({ browser }) => ({
    name: 'Saarthi — Private browser assistant',
    description: 'Local privacy checks, browser actions, and verified task progress. SIH26171.',
    version: '0.1.0',
    permissions: [
      'activeTab',
      'tabs',
      'storage',
      'scripting',
      'alarms',
      'webNavigation',
      ...(browser === 'firefox' ? [] : ['offscreen', 'sidePanel']),
    ],
    host_permissions: [
      '<all_urls>',
    ],
    ...(browser === 'firefox' ? {
      browser_specific_settings: { gecko: { id: 'saarthi@sih171.local', strict_min_version: '140.0', data_collection_permissions: { required: ['websiteContent', 'websiteActivity', 'searchTerms'] } } },
      content_security_policy: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    } : {
      side_panel: { default_path: 'sidepanel.html' },
      content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'; connect-src 'self' https: http://127.0.0.1:* http://localhost:*" },
    }),
  }),
  srcDir: 'src',
  outDir: 'dist',
  // Distributable extension only. The workspace contains private .env files
  // and local test artifacts, so source archives require a separate review.
  zip: { zipSources: false, compressionLevel: 1 },
  runner: {
    chromiumArgs: [],
    firefoxArgs: [],
  },
  modules: ['@wxt-dev/module-react'],
});
