import {
  getAllFeeds,
  updateFeedCacheInfo,
  shouldFetchFeed,
  storeFeedItems,
  Feed,
  FeedItem,
  cleanupOldFeedItems,
  closeDb,
  getFeedByRowid,
} from "./db.js";

interface ParsedFeedItem {
  guid?: string;
  title: string;
  link?: string;
  description?: string;
  pubDate?: Date;
  author?: string;
  categories?: string[];
}

// Simple XML parsing for RSS feeds
function parseRSS(xml: string): ParsedFeedItem[] {
  const items: ParsedFeedItem[] = [];

  // Try to extract items between <item>...</item> tags
  const itemRegex = /<item[^>]*>([\s\S]*?)<\/item>/gi;
  let itemMatch;

  while ((itemMatch = itemRegex.exec(xml)) !== null) {
    const itemXml = itemMatch[1];

    // Extract fields
    const title = extractXmlValue(itemXml, "title") || "Untitled";
    const guid = extractXmlValue(itemXml, "guid") || undefined;
    const link = extractXmlValue(itemXml, "link") || undefined;
    const description =
      extractXmlValue(itemXml, "description") ||
      extractXmlValue(itemXml, "content:encoded") ||
      extractXmlValue(itemXml, "content") ||
      undefined;
    const pubDateStr = extractXmlValue(itemXml, "pubDate") || extractXmlValue(itemXml, "dc:date");
    const author =
      extractXmlValue(itemXml, "author") ||
      extractXmlValue(itemXml, "dc:creator") ||
      extractXmlValue(itemXml, "itunes:author") ||
      undefined;

    // Extract categories
    const categories: string[] = [];
    const categoryRegex = /<category[^>]*>([\s\S]*?)<\/category>/gi;
    let catMatch;
    while ((catMatch = categoryRegex.exec(itemXml)) !== null) {
      const cat = catMatch[1].trim();
      if (cat && !categories.includes(cat)) {
        categories.push(cat);
      }
    }

    const pubDate = pubDateStr ? parseDate(pubDateStr) : undefined;

    items.push({
      title,
      guid,
      link,
      description,
      pubDate,
      author,
      categories: categories.length > 0 ? categories : undefined,
    });
  }

  return items;
}

// Extract value between XML tags
function extractXmlValue(xml: string, tagName: string): string | null {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = regex.exec(xml);
  if (match) {
    let value = match[1].trim();
    // Strip CDATA wrapper if present
    value = value.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "");
    return decodeHTMLEntities(value);
  }
  return null;
}

// Decode common HTML entities
function decodeHTMLEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&#39;/g, "'")
    .replace(/&#34;/g, '"')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

// Parse various date formats
function parseDate(dateStr: string): Date | undefined {
  const date = new Date(dateStr);
  if (!isNaN(date.getTime())) {
    return date;
  }
  return undefined;
}

// Generate cache key based on content
function generateCacheKey(content: string): string {
  // Simple hash - first 100 chars + length
  return `${content.slice(0, 100).replace(/\s/g, "")}-${content.length}`;
}

// Fetch a single feed
async function fetchFeed(feed: Feed): Promise<ParsedFeedItem[]> {
  console.error(`Fetching: ${feed.url}`);

  try {
    const response = await fetch(feed.url, {
      headers: {
        "User-Agent": "rss-cli/1.0 (RSS feed reader; respects rate limits)",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const xml = await response.text();
    const cacheKey = generateCacheKey(xml);

    // Check if content has changed (by comparing cache key)
    if (feed.cacheKey === cacheKey) {
      console.error(`  Cache hit - no new content`);
      // Still update timestamp to avoid re-fetching for another hour
      await updateFeedCacheInfo(feed.rowid, cacheKey);
      return [];
    }

    const items = parseRSS(xml);
    console.error(`  Found ${items.length} items`);

    // Update cache info
    await updateFeedCacheInfo(feed.rowid, cacheKey);

    return items;
  } catch (error) {
    console.error(
      `  Error fetching feed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

export interface FetchResult {
  feedUrl: string;
  feedId: number;
  itemsFound: number;
  itemsStored: number;
  cached: boolean;
}

// Fetch all feeds that need updating
export async function fetchAllFeeds(): Promise<FetchResult[]> {
  try {
    const feeds = await getAllFeeds();

    if (feeds.length === 0) {
      return [];
    }

    const results: FetchResult[] = [];

    for (const feed of feeds) {
      if (!shouldFetchFeed(feed)) {
        console.error(`Skipping (cached): ${feed.url}`);
        results.push({
          feedUrl: feed.url,
          feedId: feed.rowid,
          itemsFound: 0,
          itemsStored: 0,
          cached: true,
        });
        continue;
      }

      const items = await fetchFeed(feed);

      if (items.length > 0) {
        const dbItems: Omit<FeedItem, "rowid" | "fetchedAt">[] = items.map((item) => ({
          feedId: feed.rowid,
          guid: item.guid || null,
          title: item.title,
          link: item.link || null,
          description: item.description || null,
          pubDate: item.pubDate ? item.pubDate.toISOString() : null,
          author: item.author || null,
          categories: item.categories ? JSON.stringify(item.categories) : null,
        }));

        await storeFeedItems(feed.rowid, dbItems);
      }

      results.push({
        feedUrl: feed.url,
        feedId: feed.rowid,
        itemsFound: items.length,
        itemsStored: items.length,
        cached: false,
      });

      // Small delay between requests to be polite
      if (feeds.length > 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }

    // Cleanup old items
    await cleanupOldFeedItems();

    return results;
  } finally {
    await closeDb();
  }
}

// Check if an item is within the last 7 days
export function isWithinLast7Days(pubDate: string | null): boolean {
  if (!pubDate) return false;

  const date = new Date(pubDate);
  if (isNaN(date.getTime())) return false;

  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  return date >= thirtyDaysAgo;
}

// Filter items by date (or return all if showAll is true)
export function filterItemsByDate(items: FeedItem[], showAll: boolean): FeedItem[] {
  if (showAll) {
    return items;
  }
  return items.filter((item) => isWithinLast7Days(item.pubDate));
}

// Convert HTML to Markdown
function htmlToMarkdown(html: string): string {
  if (!html) return "";

  let markdown = html;

  // Block elements: convert to newlines first
  markdown = markdown.replace(/<\/?(div|section|article|header|footer|main|aside)[^>]*>/gi, "\n");
  markdown = markdown.replace(/<\/?p[^>]*>/gi, "\n\n");
  markdown = markdown.replace(/<br\s*\/?>/gi, "\n");

  // Headings
  markdown = markdown.replace(/<h1[^>]*>(.*?)<\/h1>/gi, "# $1\n\n");
  markdown = markdown.replace(/<h2[^>]*>(.*?)<\/h2>/gi, "## $1\n\n");
  markdown = markdown.replace(/<h3[^>]*>(.*?)<\/h3>/gi, "### $1\n\n");
  markdown = markdown.replace(/<h4[^>]*>(.*?)<\/h4>/gi, "#### $1\n\n");
  markdown = markdown.replace(/<h5[^>]*>(.*?)<\/h5>/gi, "##### $1\n\n");
  markdown = markdown.replace(/<h6[^>]*>(.*?)<\/h6>/gi, "###### $1\n\n");

  // Bold and italic
  markdown = markdown.replace(/<(strong|b)[^>]*>(.*?)<\/(strong|b)>/gi, "**$2**");
  markdown = markdown.replace(/<(em|i)[^>]*>(.*?)<\/(em|i)>/gi, "_$2_");

  // Code
  markdown = markdown.replace(/<code[^>]*>(.*?)<\/code>/gi, "`$1`");
  markdown = markdown.replace(/<pre[^>]*>(.*?)<\/pre>/gi, "\n```\n$1\n```\n");

  // Lists
  markdown = markdown.replace(/<li[^>]*>(.*?)<\/li>/gi, "- $1\n");
  markdown = markdown.replace(/<\/?(ul|ol)[^>]*>/gi, "\n");

  // Links - preserve href
  markdown = markdown.replace(/<a[^>]*href=["']([^"']*)["'][^>]*>(.*?)<\/a>/gi, "[$2]($1)");

  // Images
  markdown = markdown.replace(
    /<img[^>]*src=["']([^"']*)["'][^>]*alt=["']([^"]*)["'][^>]*>/gi,
    "![$2]($1)",
  );
  markdown = markdown.replace(
    /<img[^>]*alt=["']([^"]*)["'][^>]*src=["']([^"']*)["'][^>]*>/gi,
    "![$1]($2)",
  );
  markdown = markdown.replace(/<img[^>]*src=["']([^"']*)["'][^>]*>/gi, "![]($1)");

  // Blockquotes
  markdown = markdown.replace(/<blockquote[^>]*>(.*?)<\/blockquote>/gi, (match, content) => {
    return content
      .split("\n")
      .map((line: string) => "> " + line)
      .join("\n");
  });

  // Horizontal rule
  markdown = markdown.replace(/<hr\s*\/?>/gi, "\n---\n");

  // Remove remaining HTML tags
  markdown = markdown.replace(/<[^>]+>/g, " ");

  // Decode HTML entities
  markdown = decodeHTMLEntities(markdown);

  // Clean up whitespace
  markdown = markdown
    .replace(/\n{3,}/g, "\n\n") // Max 2 consecutive newlines
    .replace(/[ \t]+/g, " ") // Collapse multiple spaces
    .trim();

  return markdown;
}

// Format feed item for human-readable display
export function formatFeedItem(item: FeedItem, index: number): string {
  const lines: string[] = [];

  // Include rowid for reference
  lines.push(`${index}. [${item.rowid}] ${item.title}`);

  if (item.link) {
    lines.push(`   Link: ${item.link}`);
  }

  if (item.pubDate) {
    // ISO-8601 format
    const dateStr = new Date(item.pubDate).toISOString();
    lines.push(`   Published: ${dateStr}`);
  }

  if (item.author) {
    lines.push(`   Author: ${item.author}`);
  }

  if (item.description) {
    // Strip HTML tags and truncate
    const plainText = item.description
      .replace(/<[^>]+>/g, " ") // Remove HTML tags
      .replace(/\s+/g, " ") // Collapse whitespace
      .trim();
    const truncated = plainText.length > 200 ? plainText.slice(0, 200) + "..." : plainText;
    lines.push(`   ${truncated}`);
  }

  lines.push(""); // Empty line for spacing

  return lines.join("\n");
}

// Format feed item in detail view with full content as Markdown
export async function formatFeedItemDetail(item: FeedItem): Promise<string> {
  const lines: string[] = [];

  // Header with title
  lines.push(`# ${item.title}`);
  lines.push("");

  // Metadata section
  lines.push(`**ID:** ${item.rowid}`);

  // Get feed URL
  const feed = await getFeedByRowid(item.feedId);
  if (feed) {
    lines.push(`**Feed:** ${feed.url}`);
  }

  if (item.link) {
    lines.push(`**Link:** ${item.link}`);
  }

  if (item.pubDate) {
    lines.push(`**Published:** ${new Date(item.pubDate).toISOString()}`);
  }

  if (item.fetchedAt) {
    lines.push(`**Fetched:** ${new Date(item.fetchedAt).toISOString()}`);
  }

  if (item.author) {
    lines.push(`**Author:** ${item.author}`);
  }

  if (item.guid) {
    lines.push(`**GUID:** ${item.guid}`);
  }

  // Categories
  if (item.categories) {
    try {
      const cats = JSON.parse(item.categories) as string[];
      if (cats.length > 0) {
        lines.push(`**Categories:** ${cats.join(", ")}`);
      }
    } catch {
      // Ignore JSON parse errors
    }
  }

  lines.push("");
  lines.push("---");
  lines.push("");

  // Full description converted to Markdown
  if (item.description) {
    const markdown = htmlToMarkdown(item.description);
    lines.push(markdown);
  } else {
    lines.push("*No description available*");
  }

  lines.push("");

  return lines.join("\n");
}
