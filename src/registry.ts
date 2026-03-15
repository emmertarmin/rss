// Command argument definition
export interface CommandArgument {
  name: string;
  description: string;
  optional?: boolean;
}

// Command example for help text
export interface CommandExample {
  command: string;
  description?: string;
}

// Rich command definition
export interface CommandDefinition {
  name: string;
  description: string;
  usage: string;
  arguments: CommandArgument[];
  options?: CommandArgument[];
  examples: CommandExample[];
  returns?: string;
  shorthand?: string;
  handler: (args: string[]) => Promise<void> | void;
}

// Command register - single source of truth
export class CommandRegister {
  private commands = new Map<string, CommandDefinition>();
  private shorthands = new Map<string, string>();

  register(command: CommandDefinition): void {
    this.commands.set(command.name, command);
    if (command.shorthand) {
      this.shorthands.set(command.shorthand, command.name);
    }
  }

  get(name: string): CommandDefinition | undefined {
    return this.commands.get(name) ?? this.commands.get(this.shorthands.get(name) ?? "");
  }

  has(name: string): boolean {
    return this.commands.has(name) || this.shorthands.has(name);
  }

  getAll(): CommandDefinition[] {
    return Array.from(this.commands.values());
  }

  // Generate global help from registry
  generateGlobalHelp(): string {
    const lines: string[] = [
      "rss - A command-line RSS feed reader",
      "",
      "Usage: rss <command> [arguments] [options]",
      "",
      "Commands:",
    ];

    const maxNameLength = Math.max(...this.getAll().map((c) => c.name.length));

    for (const cmd of this.getAll()) {
      const nameWithShorthand = cmd.shorthand ? `${cmd.name}, ${cmd.shorthand}` : cmd.name;
      const padded = nameWithShorthand.padEnd(maxNameLength + 4);
      lines.push(`  ${padded}  ${cmd.description}`);
    }

    lines.push("");
    lines.push("Run 'rss <command> --help' for more information.");
    return lines.join("\n");
  }

  // Generate command-specific help
  generateCommandHelp(commandName: string): string | null {
    const cmd = this.get(commandName);
    if (!cmd) return null;

    const lines: string[] = [`Usage: rss ${cmd.usage}`, ""];

    if (cmd.arguments.length > 0) {
      lines.push("Arguments:");
      for (const arg of cmd.arguments) {
        const optional = arg.optional ? " (optional)" : "";
        lines.push(`  ${arg.name.padEnd(12)} ${arg.description}${optional}`);
      }
      lines.push("");
    }

    if (cmd.options?.length) {
      lines.push("Options:");
      for (const opt of cmd.options) {
        lines.push(`  ${opt.name.padEnd(12)} ${opt.description}`);
      }
      lines.push("");
    }

    if (cmd.examples.length > 0) {
      lines.push("Examples:");
      for (const ex of cmd.examples) {
        const desc = ex.description ? `  # ${ex.description}` : "";
        lines.push(`  rss ${ex.command}${desc}`);
      }
      lines.push("");
    }

    return lines.join("\n");
  }
}

// Singleton instance
export const commandRegister = new CommandRegister();
