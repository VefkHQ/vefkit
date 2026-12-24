export interface CommandContext {
  /** arguments after the command name */
  argv: string[];
  cwd: string;
  log: (line: string) => void;
  /** standard input for a command that takes "-" (default process.stdin) */
  stdin?: AsyncIterable<Uint8Array | string>;
}

export interface OptionSpec {
  type: "boolean" | "string";
  short?: string;
  multiple?: boolean;
  /** what a string value is: "file" completes paths, a list completes those words */
  value?: "file" | readonly string[];
}

export interface Command {
  name: string;
  summary: string;
  usage: string;
  options: Readonly<Record<string, OptionSpec>>;
  /** what the positional arguments are: "file" completes paths, a list completes those words; omit if there are none */
  positionals?: "file" | readonly string[];
  /** resolves to the process exit code */
  run(ctx: CommandContext): Promise<number>;
}
