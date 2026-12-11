export interface MediumPost {
  title: string;
  link: string;
  pubDate: string;
  excerpt: string;
  categories: string[];
  thumbnail: string;
}

const MEDIUM_FEED_URL = 'https://medium.com/feed/@arslangorkemsimsek';

function extractTag(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = block.match(regex);
  if (!match) return '';
  return match[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim();
}

function stripHtml(html: string): string {
  return html
    .replace(/<figure[\s\S]*?<\/figure>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractThumbnail(html: string): string {
  const match = html.match(/<img[^>]+src="([^"]+)"/i);
  return match ? match[1] : '';
}

function extractCategories(block: string): string[] {
  const categories: string[] = [];
  const regex = /<category[^>]*>([\s\S]*?)<\/category>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(block)) !== null) {
    const val = match[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim();
    if (val) categories.push(val);
  }
  return categories.slice(0, 4);
}

export async function getMediumPosts(limit = 9): Promise<MediumPost[]> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(MEDIUM_FEED_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AstroBuild/1.0)' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) return [];
    const xml = await res.text();
    const items = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];

    return items.slice(0, limit).map((item) => {
      const title = extractTag(item, 'title');
      const rawLink = extractTag(item, 'link');
      const link = rawLink.split('?')[0];
      const pubDate = extractTag(item, 'pubDate');
      const encoded = extractTag(item, 'content:encoded') || extractTag(item, 'description');
      const text = stripHtml(encoded);
      const excerpt = text.length > 180 ? `${text.slice(0, 177).trim()}...` : text;
      const thumbnail = extractThumbnail(encoded);
      const categories = extractCategories(item);

      return { title, link, pubDate, excerpt, categories, thumbnail };
    });
  } catch {
    return [];
  }
}
