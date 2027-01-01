import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// GitHub Pages serves the site at this address, which the repository's Pages
// settings name too. The old one, monkilabs.github.io/sosie, redirects here.
export default defineConfig({
  site: 'https://sosie.monkilabs.dev',
  trailingSlash: 'always',
  integrations: [sitemap()],
  markdown: {
    shikiConfig: { theme: 'github-dark-dimmed' },
  },
});
