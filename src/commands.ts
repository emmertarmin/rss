import { commandRegister } from "./registry.js";
export { commandRegister } from "./registry.js";
import {
  addFeed,
  getAllFeeds,
  removeFeedsByRowids,
  closeDb,
  getAllFeedItems,
  getFeedItemByRowid,
} from "./db.js";
import { fetchAllFeeds, formatFeedItem, formatFeedItemDetail } from "./fetch.js";

async function addCommand(args: string[]): Promise<void> {
  const url = args.find((a) => !a.startsWith("--"));
  if (!url) {
    console.error(
      JSON.stringify({
        error: true,
        code: "MISSING_URL",
        message: "URL is required",
      }),
    );
    process.exit(4);
  }

  try {
    const feed = await addFeed({ url });
    console.log(
      JSON.stringify({
        status: "ok",
        url: feed.url,
        rowid: feed.rowid,
        message: "Feed added successfully",
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.message === "Feed already exists") {
      console.log(
        JSON.stringify({
          status: "ok",
          url,
          message: "Feed already exists",
        }),
      );
      return;
    }
    throw error;
  } finally {
    await closeDb();
  }
}

async function listCommand(_args: string[]): Promise<void> {
  try {
    const feeds = await getAllFeeds();

    if (feeds.length === 0) {
      console.log("No feeds configured.");
      return;
    }

    console.log("Configured feeds:");
    console.log("");
    feeds.forEach((feed) => {
      console.log(`  [${feed.rowid}] ${feed.url}`);
    });
    console.log("");
    console.log(`Total: ${feeds.length} feed${feeds.length === 1 ? "" : "s"}`);
  } finally {
    await closeDb();
  }
}

async function removeCommand(args: string[]): Promise<void> {
  try {
    const feeds = await getAllFeeds();

    if (feeds.length === 0) {
      console.log("No feeds configured.");
      return;
    }

    // Parse rowids from arguments (filter out options)
    const rowidArgs = args.filter((a) => !a.startsWith("--"));

    if (rowidArgs.length === 0) {
      console.error(
        JSON.stringify({
          error: true,
          code: "MISSING_ROWID",
          message: "At least one rowid is required",
        }),
      );
      process.exit(4);
    }

    // Parse and validate rowids
    const rowidsToRemove: number[] = [];
    const validRowids = new Set(feeds.map((f) => f.rowid));

    for (const arg of rowidArgs) {
      const rowid = parseInt(arg, 10);
      if (isNaN(rowid)) {
        console.error(
          JSON.stringify({
            error: true,
            code: "INVALID_ROWID",
            message: `Invalid rowid: ${arg}`,
          }),
        );
        process.exit(4);
      }
      if (!validRowids.has(rowid)) {
        console.error(
          JSON.stringify({
            error: true,
            code: "ROWID_NOT_FOUND",
            message: `No feed found with rowid: ${rowid}`,
          }),
        );
        process.exit(4);
      }
      rowidsToRemove.push(rowid);
    }

    // Remove duplicates
    const uniqueRowids = [...new Set(rowidsToRemove)];

    // Remove feeds
    const removedFeeds = await removeFeedsByRowids(uniqueRowids);

    console.log(
      JSON.stringify({
        status: "ok",
        removed: removedFeeds.map((f) => f.url),
        removedCount: removedFeeds.length,
        remainingCount: feeds.length - removedFeeds.length,
        message: `Removed ${removedFeeds.length} feed${removedFeeds.length === 1 ? "" : "s"}`,
      }),
    );
  } finally {
    await closeDb();
  }
}

async function fetchCommand(args: string[]): Promise<void> {
  const showAll = args.includes("--all");

  try {
    const results = await fetchAllFeeds();

    if (results.length === 0) {
      console.log("No feeds configured.");
      return;
    }

    console.error(""); // Empty line for readability

    // Print summary to stderr, items to stdout
    const fetched = results.filter((r) => !r.cached);
    const cached = results.filter((r) => r.cached);

    if (fetched.length > 0) {
      const totalItems = fetched.reduce((sum, r) => sum + r.itemsStored, 0);
      console.error(
        `Fetched ${totalItems} items from ${fetched.length} feed${fetched.length === 1 ? "" : "s"}`,
      );
    }

    if (cached.length > 0) {
      console.error(
        `Skipped ${cached.length} cached feed${cached.length === 1 ? "" : "s"} (within 1 hour window)`,
      );
    }

    console.error("");

    // Now display all items
    const items = await getAllFeedItems();

    // Filter by date unless --all is specified
    const { filterItemsByDate } = await import("./fetch.js");
    const filteredItems = filterItemsByDate(items, showAll);

    if (filteredItems.length === 0) {
      if (showAll) {
        console.log("No items found in any feeds.");
      } else {
        console.log("No items from the last 7 days. Use --all to see older items.");
      }
      return;
    }

    const dateRangeText = showAll ? "all time" : "last 7 days";
    console.log(`Latest items from all feeds (${filteredItems.length} from ${dateRangeText}):`);
    console.log("");

    filteredItems.forEach((item, index) => {
      console.log(formatFeedItem(item, index + 1));
    });
  } finally {
    await closeDb();
  }
}

async function viewCommand(args: string[]): Promise<void> {
  // Parse rowid from arguments (filter out options)
  const rowidArg = args.find((a) => !a.startsWith("--"));

  if (!rowidArg) {
    console.error(
      JSON.stringify({
        error: true,
        code: "MISSING_ROWID",
        message: "Rowid is required",
      }),
    );
    process.exit(4);
  }

  const rowid = parseInt(rowidArg, 10);
  if (isNaN(rowid)) {
    console.error(
      JSON.stringify({
        error: true,
        code: "INVALID_ROWID",
        message: `Invalid rowid: ${rowidArg}`,
      }),
    );
    process.exit(4);
  }

  try {
    const item = await getFeedItemByRowid(rowid);

    if (!item) {
      console.error(
        JSON.stringify({
          error: true,
          code: "ITEM_NOT_FOUND",
          message: `No feed item found with rowid: ${rowid}`,
        }),
      );
      process.exit(4);
    }

    // Output the detailed view as Markdown
    const detail = await formatFeedItemDetail(item);
    console.log(detail);
  } finally {
    await closeDb();
  }
}

export function registerAllCommands(): void {
  commandRegister.register({
    name: "add",
    shorthand: "a",
    description: "Add a new RSS feed",
    usage: "add <url> [options]",
    arguments: [{ name: "<url>", description: "URL of the RSS feed" }],
    options: [
      { name: "--title <name>", description: "Custom title for the feed" },
      { name: "--category <cat>", description: "Category for the feed" },
    ],
    examples: [
      { command: "add https://example.com/feed.xml", description: "Add a feed" },
      {
        command: 'a https://example.com/rss --title "My Feed"',
        description: "Add with custom title",
      },
    ],
    handler: addCommand,
  });

  commandRegister.register({
    name: "list",
    shorthand: "ls",
    description: "List all configured RSS feeds",
    usage: "list",
    arguments: [],
    examples: [
      { command: "list", description: "List all feeds" },
      { command: "ls", description: "List all feeds (shorthand)" },
    ],
    handler: listCommand,
  });

  commandRegister.register({
    name: "remove",
    shorthand: "rm",
    description: "Remove RSS feed(s) by rowid",
    usage: "remove <rowid> [rowid...]",
    arguments: [
      {
        name: "<rowid>",
        description: "Rowid of the feed to remove (use 'list' to see rowids)",
      },
    ],
    examples: [
      { command: "remove 1", description: "Remove the feed with rowid 1" },
      { command: "rm 2 3", description: "Remove feeds with rowids 2 and 3" },
      { command: "rm 1 3 5", description: "Remove multiple feeds at once" },
    ],
    handler: removeCommand,
  });

  commandRegister.register({
    name: "fetch",
    shorthand: "f",
    description: "Fetch and display all RSS feeds (respects 1-hour cache)",
    usage: "fetch [options]",
    arguments: [],
    options: [{ name: "--all", description: "Show all items regardless of publication date" }],
    examples: [
      { command: "fetch", description: "Fetch and display items from last 7 days" },
      { command: "fetch --all", description: "Fetch and display all items" },
      { command: "f", description: "Fetch and display items (shorthand)" },
    ],
    handler: fetchCommand,
  });

  commandRegister.register({
    name: "view",
    shorthand: "v",
    description: "View detailed information about a specific feed item",
    usage: "view <rowid>",
    arguments: [
      {
        name: "<rowid>",
        description: "Rowid of the feed item to view (shown in brackets in list view)",
      },
    ],
    examples: [
      { command: "view 42", description: "View detailed information for item with rowid 42" },
      { command: "v 42", description: "View item details (shorthand)" },
    ],
    handler: viewCommand,
  });
}
