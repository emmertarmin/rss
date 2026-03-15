#!/usr/bin/env bun

import { commandRegister, registerAllCommands } from "./commands.js";
import { VERSION } from "./version.js";
import { getAllFeedItems, closeDb } from "./db.js";
import { fetchAllFeeds } from "./fetch.js";

// Register all commands
registerAllCommands();

async function showAllItems(showAll: boolean): Promise<void> {
  // Fetch feeds (with caching)
  const results = await fetchAllFeeds();

  if (results.length === 0) {
    console.log("No feeds configured. Run 'rss add <url>' to add a feed.");
    return;
  }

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

  // Get and display items
  const items = await getAllFeedItems();

  // Filter by date unless --all is specified
  const { filterItemsByDate } = await import("./fetch.js");
  const filteredItems = filterItemsByDate(items, showAll);

  await closeDb();

  if (filteredItems.length === 0) {
    if (showAll) {
      console.log("No items found. Try running again in a moment.");
    } else {
      console.log("No items from the last 7 days. Use --all to see older items.");
    }
    return;
  }

  const dateRangeText = showAll ? "all time" : "last 7 days";
  console.log(`Latest items from all feeds (${filteredItems.length} from ${dateRangeText}):`);
  console.log("");

  const { formatFeedItem } = await import("./fetch.js");
  filteredItems.forEach((item, index) => {
    console.log(formatFeedItem(item, index + 1));
  });
}

async function main() {
  const args = process.argv.slice(2);

  // Check for --all flag
  const showAll = args.includes("--all");
  const filteredArgs = args.filter((arg) => arg !== "--all");

  // No args (or only --all): fetch and display all feeds (default behavior)
  if (filteredArgs.length === 0) {
    await showAllItems(showAll);
    process.exit(0);
  }

  // Help flag
  if (filteredArgs[0] === "--help" || filteredArgs[0] === "-h") {
    console.log(commandRegister.generateGlobalHelp());
    process.exit(0);
  }

  // Version check
  if (filteredArgs[0] === "--version" || filteredArgs[0] === "-v") {
    console.log(VERSION);
    process.exit(0);
  }

  const commandName = filteredArgs[0];
  const commandArgs = filteredArgs.slice(1);

  // Re-add --all to command args if it was present
  if (showAll) {
    commandArgs.push("--all");
  }

  // Check command exists
  if (!commandRegister.has(commandName)) {
    console.error(
      JSON.stringify({
        error: true,
        code: "UNKNOWN_COMMAND",
        message: `Unknown command: ${commandName}`,
      }),
    );
    console.log(commandRegister.generateGlobalHelp());
    process.exit(1);
  }

  // Command-specific help
  if (commandArgs[0] === "--help" || commandArgs[0] === "-h") {
    const help = commandRegister.generateCommandHelp(commandName);
    if (help) console.log(help);
    process.exit(0);
  }

  // Execute
  const command = commandRegister.get(commandName)!;
  await command.handler(commandArgs);
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      error: true,
      code: "FATAL_ERROR",
      message: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exit(1);
});
