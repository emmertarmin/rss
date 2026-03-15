import { Database } from "bun:sqlite";
import { mkdir } from "fs/promises";
import { join } from "path";
import { homedir } from "os";

export interface Feed {
  rowid: number;
  url: string;
  createdAt: string;
  lastFetchedAt: string | null;
  cacheKey: string | null;
}

export interface FeedInput {
  url: string;
}

export interface FeedItem {
  rowid: number;
  feedId: number;
  guid: string | null;
  title: string;
  link: string | null;
  description: string | null;
  pubDate: string | null;
  author: string | null;
  categories: string | null; // JSON array
  fetchedAt: string;
}

function getDataDir(): string {
  const xdgDataHome = process.env.XDG_DATA_HOME;
  if (xdgDataHome) {
    return join(xdgDataHome, "rss");
  }
  return join(homedir(), ".local", "share", "rss");
}

function getDbPath(): string {
  return join(getDataDir(), "db.sqlite");
}

let dbInstance: Database | null = null;

async function initDb(): Promise<Database> {
  if (dbInstance) return dbInstance;

  const dataDir = getDataDir();
  await mkdir(dataDir, { recursive: true });

  const dbPath = getDbPath();
  dbInstance = new Database(dbPath, { create: true });

  // Create feeds table if not exists
  dbInstance.run(`
    CREATE TABLE IF NOT EXISTS feeds (
      url TEXT UNIQUE NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_fetched_at DATETIME,
      cache_key TEXT
    )
  `);

  // Create feed_items table for storing individual RSS items
  dbInstance.run(`
    CREATE TABLE IF NOT EXISTS feed_items (
      feed_id INTEGER NOT NULL,
      guid TEXT,
      title TEXT NOT NULL,
      link TEXT,
      description TEXT,
      pub_date DATETIME,
      author TEXT,
      categories TEXT,
      fetched_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (feed_id) REFERENCES feeds(rowid),
      UNIQUE(feed_id, guid)
    )
  `);

  // Create index for efficient feed item queries
  dbInstance.run(`
    CREATE INDEX IF NOT EXISTS idx_feed_items_feed_id ON feed_items(feed_id)
  `);

  // Run migrations
  await runMigrations(dbInstance);

  return dbInstance;
}

async function runMigrations(db: Database): Promise<void> {
  // Migration: add last_fetched_at and cache_key columns to feeds if they don't exist
  try {
    db.run("SELECT last_fetched_at FROM feeds LIMIT 1");
  } catch {
    // Column doesn't exist, add it
    db.run("ALTER TABLE feeds ADD COLUMN last_fetched_at DATETIME");
    console.error("Migration: Added last_fetched_at column to feeds");
  }

  try {
    db.run("SELECT cache_key FROM feeds LIMIT 1");
  } catch {
    // Column doesn't exist, add it
    db.run("ALTER TABLE feeds ADD COLUMN cache_key TEXT");
    console.error("Migration: Added cache_key column to feeds");
  }
}

export async function addFeed(feed: FeedInput): Promise<Feed> {
  const db = await initDb();

  try {
    const result = db.run("INSERT INTO feeds (url) VALUES (?)", [feed.url]);

    // Get the newly inserted feed with rowid
    const stmt = db.query<
      {
        rowid: number;
        url: string;
        created_at: string;
        last_fetched_at: string | null;
        cache_key: string | null;
      },
      [number | bigint]
    >("SELECT rowid, url, created_at, last_fetched_at, cache_key FROM feeds WHERE rowid = ?");
    const row = stmt.get(result.lastInsertRowid);
    stmt.finalize();

    if (!row) {
      throw new Error("Failed to retrieve inserted feed");
    }

    return {
      rowid: row.rowid,
      url: row.url,
      createdAt: row.created_at,
      lastFetchedAt: row.last_fetched_at,
      cacheKey: row.cache_key,
    };
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      throw new Error("Feed already exists");
    }
    throw error;
  }
}

export async function getAllFeeds(): Promise<Feed[]> {
  const db = await initDb();

  const stmt = db.query<
    {
      rowid: number;
      url: string;
      created_at: string;
      last_fetched_at: string | null;
      cache_key: string | null;
    },
    []
  >("SELECT rowid, url, created_at, last_fetched_at, cache_key FROM feeds ORDER BY rowid");
  const rows = stmt.all();
  stmt.finalize();

  return rows.map((row) => ({
    rowid: row.rowid,
    url: row.url,
    createdAt: row.created_at,
    lastFetchedAt: row.last_fetched_at,
    cacheKey: row.cache_key,
  }));
}

export async function getFeedByRowid(rowid: number): Promise<Feed | null> {
  const db = await initDb();

  const stmt = db.query<
    {
      rowid: number;
      url: string;
      created_at: string;
      last_fetched_at: string | null;
      cache_key: string | null;
    },
    [number]
  >("SELECT rowid, url, created_at, last_fetched_at, cache_key FROM feeds WHERE rowid = ?");
  const row = stmt.get(rowid);
  stmt.finalize();

  if (!row) return null;

  return {
    rowid: row.rowid,
    url: row.url,
    createdAt: row.created_at,
    lastFetchedAt: row.last_fetched_at,
    cacheKey: row.cache_key,
  };
}

export async function removeFeedsByRowids(rowids: number[]): Promise<Feed[]> {
  const db = await initDb();

  // Get the feeds before deleting them
  const feedsToRemove: Feed[] = [];
  for (const rowid of rowids) {
    const feed = await getFeedByRowid(rowid);
    if (feed) {
      feedsToRemove.push(feed);
    }
  }

  if (feedsToRemove.length === 0) {
    return [];
  }

  // Delete the feeds using prepared statement (cascade will handle feed_items via foreign key)
  const placeholders = rowids.map(() => "?").join(",");
  const stmt = db.prepare(`DELETE FROM feeds WHERE rowid IN (${placeholders})`);
  stmt.run(...rowids);
  stmt.finalize();

  return feedsToRemove;
}

export async function feedExists(url: string): Promise<boolean> {
  const db = await initDb();

  const stmt = db.query<{ count: number }, [string]>(
    "SELECT COUNT(*) as count FROM feeds WHERE url = ?",
  );
  const row = stmt.get(url);
  stmt.finalize();

  return row ? row.count > 0 : false;
}

// Update feed's last_fetched_at timestamp and cache key
export async function updateFeedCacheInfo(feedId: number, cacheKey: string): Promise<void> {
  const db = await initDb();

  const now = new Date().toISOString();
  const stmt = db.prepare("UPDATE feeds SET last_fetched_at = ?, cache_key = ? WHERE rowid = ?");
  stmt.run(now, cacheKey, feedId);
  stmt.finalize();
}

// Check if a feed needs fetching (not fetched in the last hour)
export function shouldFetchFeed(feed: Feed): boolean {
  if (!feed.lastFetchedAt) return true;

  const lastFetch = new Date(feed.lastFetchedAt);
  const now = new Date();
  const cacheDuration = 20 * (60 * 60 * 1000); // milliseconds

  return now.getTime() - lastFetch.getTime() >= cacheDuration;
}

// Store feed items (upsert by feed_id + guid)
export async function storeFeedItems(
  feedId: number,
  items: Omit<FeedItem, "rowid" | "fetchedAt">[],
): Promise<void> {
  const db = await initDb();

  const now = new Date().toISOString();

  // Use transaction for batch insert
  const insert = db.prepare(`
    INSERT INTO feed_items (feed_id, guid, title, link, description, pub_date, author, categories, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(feed_id, guid) DO UPDATE SET
      title = excluded.title,
      link = excluded.link,
      description = excluded.description,
      pub_date = excluded.pub_date,
      author = excluded.author,
      categories = excluded.categories,
      fetched_at = excluded.fetched_at
  `);

  const transaction = db.transaction((itemList) => {
    for (const item of itemList) {
      insert.run(
        feedId,
        item.guid,
        item.title,
        item.link,
        item.description,
        item.pubDate,
        item.author,
        item.categories,
        now,
      );
    }
  });

  transaction(items);
  insert.finalize();
}

// Get all feed items from all feeds, ordered by pub_date desc
export async function getAllFeedItems(): Promise<FeedItem[]> {
  const db = await initDb();

  const stmt = db.query<
    {
      rowid: number;
      feed_id: number;
      guid: string | null;
      title: string;
      link: string | null;
      description: string | null;
      pub_date: string | null;
      author: string | null;
      categories: string | null;
      fetched_at: string;
    },
    []
  >(`
    SELECT rowid, feed_id, guid, title, link, description, pub_date, author, categories, fetched_at
    FROM feed_items
    ORDER BY pub_date DESC, fetched_at DESC
  `);

  const rows = stmt.all();
  stmt.finalize();

  return rows.map((row) => ({
    rowid: row.rowid,
    feedId: row.feed_id,
    guid: row.guid,
    title: row.title,
    link: row.link,
    description: row.description,
    pubDate: row.pub_date,
    author: row.author,
    categories: row.categories,
    fetchedAt: row.fetched_at,
  }));
}

// Get a single feed item by rowid
export async function getFeedItemByRowid(rowid: number): Promise<FeedItem | null> {
  const db = await initDb();

  const stmt = db.query<
    {
      rowid: number;
      feed_id: number;
      guid: string | null;
      title: string;
      link: string | null;
      description: string | null;
      pub_date: string | null;
      author: string | null;
      categories: string | null;
      fetched_at: string;
    },
    [number]
  >(`
    SELECT rowid, feed_id, guid, title, link, description, pub_date, author, categories, fetched_at
    FROM feed_items
    WHERE rowid = ?
  `);

  const row = stmt.get(rowid);
  stmt.finalize();

  if (!row) return null;

  return {
    rowid: row.rowid,
    feedId: row.feed_id,
    guid: row.guid,
    title: row.title,
    link: row.link,
    description: row.description,
    pubDate: row.pub_date,
    author: row.author,
    categories: row.categories,
    fetchedAt: row.fetched_at,
  };
}

// Clear old feed items (keep last 100 per feed or items older than 7 days)
export async function cleanupOldFeedItems(): Promise<void> {
  const db = await initDb();

  // Delete items older than 7 days
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 7);

  const stmt = db.prepare("DELETE FROM feed_items WHERE fetched_at < ?");
  stmt.run(thirtyDaysAgo.toISOString());
  stmt.finalize();
}

export async function closeDb(): Promise<void> {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
