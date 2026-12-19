export interface CommandContext {
  /** arguments after the command name */
  argv: string[];
  cwd: string;
  log: (line: string) => void;
}

export interface Command {
  name: string;
  summary: string;
  usage: string;
  /** resolves to the process exit code */
  run(ctx: CommandContext): Promise<number>;
}
