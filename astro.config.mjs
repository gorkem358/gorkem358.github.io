import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

const SITE_URL = 'https://arslangorkemsimsek.com.tr';

const LOCALIZED_GROUPS = [
  { tr: `${SITE_URL}/`, en: `${SITE_URL}/en/` },
  { tr: `${SITE_URL}/hakkimda/`, en: `${SITE_URL}/en/about/` },
  { tr: `${SITE_URL}/projeler/`, en: `${SITE_URL}/en/projects/` },
  { tr: `${SITE_URL}/blog/`, en: `${SITE_URL}/en/blog/` },
  { tr: `${SITE_URL}/kendini-kanitla/`, en: `${SITE_URL}/en/prove-yourself/` },
  { tr: `${SITE_URL}/kendini-kanitla/snake/`, en: `${SITE_URL}/en/prove-yourself/snake/` },
  { tr: `${SITE_URL}/kendini-kanitla/breakout/`, en: `${SITE_URL}/en/prove-yourself/breakout/` },
  { tr: `${SITE_URL}/iletisim/`, en: `${SITE_URL}/en/contact/` },
];

export default defineConfig({
  site: SITE_URL,
  output: 'static',
  trailingSlash: 'ignore',
  i18n: {
    defaultLocale: 'tr',
    locales: ['tr', 'en'],
    routing: {
      prefixDefaultLocale: false,
    },
  },
  integrations: [
    sitemap({
      serialize(item) {
        const match = LOCALIZED_GROUPS.find((g) => g.tr === item.url || g.en === item.url);
        if (match) {
          return {
            ...item,
            links: [
              { lang: 'tr', url: match.tr },
              { lang: 'en', url: match.en },
              { lang: 'x-default', url: match.tr },
            ],
          };
        }
        return item;
      },
    }),
  ],
});
