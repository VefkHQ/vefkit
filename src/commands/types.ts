export interface CommandContext {
  /** arguments after the command name */
  argv: string[];
  cwd: string;
  log: (line: string) => void;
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
  /** resolves to the process exit code */
  run(ctx: CommandContext): Promise<number>;
}
