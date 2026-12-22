import { parseArgs } from "node:util";
import type { Command, OptionSpec } from "./types.js";

export type CompletionShell = "bash" | "zsh" | "fish";

const SHELLS: readonly CompletionShell[] = ["bash", "zsh", "fish"];
/** Handled by cli.ts before any subcommand runs. */
const GLOBAL_FLAGS: readonly string[] = ["-h", "--help", "-V", "--version"];

const options = {
  help: { type: "boolean", short: "h" },
} as const satisfies Readonly<Record<string, OptionSpec>>;

type ValueHint = { kind: "file" } | { kind: "words"; words: readonly string[] };

interface ValueFlag {
  flag: string;
  hint: ValueHint;
}

function usageError(message: string): Error {
  return Object.assign(new Error(message), { code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" });
}

function valueHint(spec: OptionSpec): ValueHint | undefined {
  if (spec.value === undefined) return undefined;
  if (spec.value === "file") return { kind: "file" };
  return { kind: "words", words: spec.value };
}

function flagWords(command: Command): string[] {
  const flags: string[] = [];
  for (const [name, spec] of Object.entries(command.options)) {
    flags.push(`--${name}`);
    if (spec.short !== undefined) flags.push(`-${spec.short}`);
  }
  return flags;
}

function valueFlags(command: Command): ValueFlag[] {
  const flags: ValueFlag[] = [];
  for (const [name, spec] of Object.entries(command.options)) {
    if (spec.type !== "string") continue;
    const hint = valueHint(spec);
    if (!hint) continue;
    flags.push({ flag: `--${name}`, hint });
    if (spec.short !== undefined) flags.push({ flag: `-${spec.short}`, hint });
  }
  return flags;
}

function doubleQuote(value: string): string {
  return `"${value.replace(/[\\"$`]/g, (ch) => `\\${ch}`)}"`;
}

function fishQuote(value: string): string {
  return `"${value.replace(/[\\"$]/g, (ch) => `\\${ch}`)}"`;
}

function singleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function oneLine(value: string): string {
  return value.replace(/\s*\r?\n\s*/g, " ").trim();
}

function bashScript(commands: readonly Command[]): string {
  const commandNames = commands.map((command) => command.name);
  const firstWords = [...commandNames, "help"];
  const lines: string[] = [
    "# bash completion for vefkit",
    '# usage: eval "$(vefkit completion bash)"',
    "_vefkit_files() {",
    "  local IFS=$'\\n'",
    '  COMPREPLY=( $(compgen -f -- "$1") )',
    "}",
    "_vefkit() {",
    "  local cur prev cmd i word",
    '  cur="${COMP_WORDS[COMP_CWORD]}"',
    '  prev=""',
    '  if [ "$COMP_CWORD" -gt 0 ]; then',
    '    prev="${COMP_WORDS[$((COMP_CWORD - 1))]}"',
    "  fi",
    "",
    '  if [ "$COMP_CWORD" -eq 1 ]; then',
    '    if [[ "$cur" == -* ]]; then',
    `      COMPREPLY=( $(compgen -W ${doubleQuote(GLOBAL_FLAGS.join(" "))} -- "$cur") )`,
    "    else",
    `      COMPREPLY=( $(compgen -W ${doubleQuote(firstWords.join(" "))} -- "$cur") )`,
    "    fi",
    "    return 0",
    "  fi",
    "",
    '  cmd=""',
    "  i=1",
    '  while [ "$i" -lt "$COMP_CWORD" ]; do',
    '    word="${COMP_WORDS[$i]}"',
    '    case "$word" in',
    `      ${commandNames.length ? commandNames.join("|") : "__vefkit_no_command__"})`,
    '        cmd="$word"',
    "        break",
    "        ;;",
    "    esac",
    "    i=$((i + 1))",
    "  done",
    "",
    '  case "$cmd" in',
  ];
  for (const command of commands) {
    lines.push(`    ${command.name})`);
    const valueFlagList = valueFlags(command);
    if (valueFlagList.length) {
      lines.push('      case "$prev" in');
      for (const valueFlag of valueFlagList) {
        lines.push(`        ${valueFlag.flag})`);
        if (valueFlag.hint.kind === "file") {
          lines.push('          _vefkit_files "$cur"');
        } else {
          lines.push(`          COMPREPLY=( $(compgen -W ${doubleQuote(valueFlag.hint.words.join(" "))} -- "$cur") )`);
        }
        lines.push("          return 0");
        lines.push("          ;;");
      }
      lines.push("      esac");
    }
    const flags = flagWords(command);
    const positional = command.positionals;
    if (positional) {
      lines.push('      if [[ "$cur" == -* ]]; then');
      lines.push(
        flags.length
          ? `        COMPREPLY=( $(compgen -W ${doubleQuote(flags.join(" "))} -- "$cur") )`
          : "        COMPREPLY=()",
      );
      lines.push("      else");
      lines.push(
        positional === "file"
          ? '        _vefkit_files "$cur"'
          : `        COMPREPLY=( $(compgen -W ${doubleQuote(positional.join(" "))} -- "$cur") )`,
      );
      lines.push("      fi");
    } else if (flags.length) {
      lines.push(`      COMPREPLY=( $(compgen -W ${doubleQuote(flags.join(" "))} -- "$cur") )`);
    } else {
      lines.push("      COMPREPLY=()");
    }
    lines.push("      ;;");
  }
  lines.push("  esac");
  lines.push("  return 0");
  lines.push("}");
  lines.push("complete -o filenames -F _vefkit vefkit");
  return lines.join("\n") + "\n";
}

function zshScript(commands: readonly Command[]): string {
  const lines: string[] = [
    "#compdef vefkit",
    "",
    "_vefkit() {",
    "  local cur prev cmd",
    "  local -a cmds",
    '  cur="${words[CURRENT]}"',
    '  prev="${words[CURRENT-1]}"',
    "  cmds=(",
  ];
  for (const command of commands) {
    lines.push(`    ${singleQuote(`${command.name}:${oneLine(command.summary)}`)}`);
  }
  lines.push(`    ${singleQuote("help:show help")}`);
  lines.push("  )");
  lines.push("  if (( CURRENT <= 2 )); then");
  lines.push('    if [[ "$cur" == -* ]]; then');
  lines.push(`      compadd -- ${GLOBAL_FLAGS.join(" ")}`);
  lines.push("    else");
  lines.push("      _describe 'command' cmds");
  lines.push("    fi");
  lines.push("    return");
  lines.push("  fi");
  lines.push('  cmd="${words[2]}"');
  lines.push('  case "$cmd" in');
  for (const command of commands) {
    lines.push(`    ${command.name})`);
    const valueFlagList = valueFlags(command);
    if (valueFlagList.length) {
      lines.push('      case "$prev" in');
      for (const valueFlag of valueFlagList) {
        lines.push(`        ${valueFlag.flag})`);
        if (valueFlag.hint.kind === "file") {
          lines.push("          _files");
        } else {
          lines.push(`          compadd -- ${valueFlag.hint.words.join(" ")}`);
        }
        lines.push("          return");
        lines.push("          ;;");
      }
      lines.push("      esac");
    }
    const flags = flagWords(command);
    const positional = command.positionals;
    if (positional) {
      lines.push('      if [[ "$cur" == -* ]]; then');
      lines.push(flags.length ? `        compadd -- ${flags.join(" ")}` : "        :");
      lines.push("      else");
      lines.push(positional === "file" ? "        _files" : `        compadd -- ${positional.join(" ")}`);
      lines.push("      fi");
    } else if (flags.length) {
      lines.push(`      compadd -- ${flags.join(" ")}`);
    } else {
      lines.push("      :");
    }
    lines.push("      ;;");
  }
  lines.push("  esac");
  lines.push("}");
  lines.push('if [[ "${zsh_eval_context[-1]}" == "loadautofunc" ]]; then');
  lines.push('  _vefkit "$@"');
  lines.push("fi");
  lines.push("if (( $+functions[compdef] )); then");
  lines.push("  compdef _vefkit vefkit");
  lines.push("fi");
  return lines.join("\n") + "\n";
}

function fishScript(commands: readonly Command[]): string {
  const lines: string[] = [
    "# fish completion for vefkit",
    "# usage: vefkit completion fish | source",
    `# global: ${GLOBAL_FLAGS.join(" ")}`,
  ];
  for (const command of commands) {
    lines.push(
      `complete -c vefkit -n "__fish_use_subcommand" -f -a ${fishQuote(command.name)} -d ${fishQuote(oneLine(command.summary))}`,
    );
  }
  lines.push('complete -c vefkit -n "__fish_use_subcommand" -f -a "help" -d "show help"');
  lines.push('complete -c vefkit -n "__fish_use_subcommand" -l help -s h -d "show help"');
  lines.push('complete -c vefkit -n "__fish_use_subcommand" -l version -s V -d "show the version"');
  for (const command of commands) {
    lines.push(`# ${command.name}: ${flagWords(command).join(" ")}`.trimEnd());
    const condition = fishQuote(`__fish_seen_subcommand_from ${command.name}`);
    for (const [name, spec] of Object.entries(command.options)) {
      let line = `complete -c vefkit -n ${condition} -l ${name}`;
      if (spec.short !== undefined) line += ` -s ${spec.short}`;
      if (spec.type === "string") {
        const hint = valueHint(spec);
        if (hint?.kind === "file") line += " -r -F";
        else if (hint?.kind === "words") line += ` -xa ${fishQuote(hint.words.join(" "))}`;
        else line += " -r";
      }
      lines.push(line);
    }
    const positional = command.positionals;
    if (positional) {
      lines.push(
        positional === "file"
          ? `complete -c vefkit -n ${condition} -F`
          : `complete -c vefkit -n ${condition} -f -a ${fishQuote(positional.join(" "))}`,
      );
    } else {
      // no positional arguments: keep fish from falling back to file names
      lines.push(`complete -c vefkit -n ${condition} -f`);
    }
  }
  return lines.join("\n") + "\n";
}

/** Builds the completion script for `shell` from the commands and their option specs. */
export function completionScript(shell: "bash" | "zsh" | "fish", commands: readonly Command[]): string {
  if (shell === "bash") return bashScript(commands);
  if (shell === "zsh") return zshScript(commands);
  if (shell === "fish") return fishScript(commands);
  const unknown: never = shell;
  throw new Error(`unknown shell "${String(unknown)}"`);
}

export const completionCommand: Command = {
  name: "completion",
  summary: "Print a shell completion script (bash, zsh or fish)",
  usage: `Usage: vefkit completion <bash|zsh|fish>

Prints a completion script for the given shell on stdout. Load it with:
  bash:  eval "$(vefkit completion bash)"
  zsh:   source <(vefkit completion zsh)
  fish:  vefkit completion fish | source

Options:
  -h, --help  show this help

Exit codes: 0 ok, 2 usage error.`,

  options,
  positionals: SHELLS,

  async run({ argv, log }) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options,
    });
    if (values.help) {
      log(this.usage);
      return 0;
    }
    const shell = positionals[0];
    if (positionals.length > 1) throw usageError(`expected one shell, got ${positionals.length}: ${positionals.join(" ")}`);
    if (shell === undefined) throw usageError("missing shell (expected bash, zsh or fish)");
    if (shell !== "bash" && shell !== "zsh" && shell !== "fish") {
      throw usageError(`unknown shell "${shell}" (expected bash, zsh or fish)`);
    }
    const { commands } = await import("./index.js");
    log(completionScript(shell, commands));
    return 0;
  },
};
