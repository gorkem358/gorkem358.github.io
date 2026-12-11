export const LOCALES = ['tr', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'tr';

export interface LocaleMeta {
  code: Locale;
  name: string;
  nativeName: string;
  hreflang: string;
  ogLocale: string;
  dir: 'ltr' | 'rtl';
}

export const LOCALE_META: Record<Locale, LocaleMeta> = {
  tr: {
    code: 'tr',
    name: 'Turkish',
    nativeName: 'TR',
    hreflang: 'tr',
    ogLocale: 'tr_TR',
    dir: 'ltr',
  },
  en: {
    code: 'en',
    name: 'English',
    nativeName: 'EN',
    hreflang: 'en',
    ogLocale: 'en_US',
    dir: 'ltr',
  },
};

export type RouteKey =
  | 'home'
  | 'about'
  | 'projects'
  | 'blog'
  | 'game'
  | 'gameSnake'
  | 'gameBreakout'
  | 'contact';

export const ROUTE_PATHS: Record<RouteKey, Record<Locale, string>> = {
  home: {
    tr: '/',
    en: '/en/',
  },
  about: {
    tr: '/hakkimda/',
    en: '/en/about/',
  },
  projects: {
    tr: '/projeler/',
    en: '/en/projects/',
  },
  blog: {
    tr: '/blog/',
    en: '/en/blog/',
  },
  game: {
    tr: '/kendini-kanitla/',
    en: '/en/prove-yourself/',
  },
  gameSnake: {
    tr: '/kendini-kanitla/snake/',
    en: '/en/prove-yourself/snake/',
  },
  gameBreakout: {
    tr: '/kendini-kanitla/breakout/',
    en: '/en/prove-yourself/breakout/',
  },
  contact: {
    tr: '/iletisim/',
    en: '/en/contact/',
  },
};
