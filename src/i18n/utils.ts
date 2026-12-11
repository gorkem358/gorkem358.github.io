import { DEFAULT_LOCALE, LOCALES, ROUTE_PATHS, type Locale, type RouteKey } from './config';
import { tr } from './tr';
import { en } from './en';
import { SITE } from '../config/site';

const dictionaries = { tr, en } as const;

export function getDictionary(locale: Locale) {
  return dictionaries[locale] ?? dictionaries[DEFAULT_LOCALE];
}

export function getLocalizedPath(route: RouteKey, locale: Locale): string {
  return ROUTE_PATHS[route][locale];
}

export function getCanonicalUrl(route: RouteKey, locale: Locale): string {
  const path = getLocalizedPath(route, locale);
  return new URL(path, SITE.url).toString();
}

export interface AlternateLink {
  locale: Locale | 'x-default';
  hreflang: string;
  href: string;
}

export function getAlternateLinks(route: RouteKey): AlternateLink[] {
  const links: AlternateLink[] = LOCALES.map((loc) => ({
    locale: loc,
    hreflang: loc,
    href: getCanonicalUrl(route, loc),
  }));

  links.push({
    locale: 'x-default',
    hreflang: 'x-default',
    href: getCanonicalUrl(route, DEFAULT_LOCALE),
  });

  return links;
}

export function getAlternateLocale(locale: Locale): Locale {
  return locale === 'tr' ? 'en' : 'tr';
}
