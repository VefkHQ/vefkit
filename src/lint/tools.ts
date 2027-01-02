import { closest } from "../closest.js";

/**
 * The tools of Claude Code, from https://code.claude.com/docs/en/tools-reference,
 * checked on 2027-01-02. Used only to recognise a misspelling: tools are added
 * often, so a name that is not close to one of these is left alone.
 */
export const TOOLS: readonly string[] = [
  "Agent", "Artifact", "AskUserQuestion", "Bash", "CodeHost", "CronCreate", "CronDelete", "CronList", "Edit",
  "EndConversation", "EnterPlanMode", "EnterWorktree", "ExitPlanMode", "ExitWorktree", "Glob", "Grep", "ListAgents",
  "ListConnectors", "ListMcpResourcesTool", "ListPlugins", "ListSkills", "LSP", "McpEvents", "Monitor", "NotebookEdit",
  "PowerShell", "PushNotification", "Read", "ReadMcpResourceTool", "ReadNotifications", "RemoteTrigger", "REPL",
  "ReportFindings", "ScheduleWakeup", "SearchMcpRegistry", "SearchPlugins", "SearchSkills", "SendFeedback",
  "SendMessage", "SendUserFile", "ShareOnboardingGuide", "Skill", "SubagentHandback", "SuggestConnectors",
  "SuggestPluginInstall", "SuggestSkills", "TaskCreate", "TaskGet", "TaskList", "TaskOutput", "TaskStop", "TaskUpdate",
  "TodoWrite", "ToolSearch", "WaitForMcpServers", "WebFetch", "WebSearch", "Workflow", "Write",
];
/** Names that are not on that page and are still written in many files, so they are not typos of another tool. */
const OTHER_TOOLS: readonly string[] = ["Task", "LS", "MultiEdit", "NotebookRead", "TodoRead", "BashOutput", "KillBash", "KillShell", "SlashCommand"];

const letters = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The tool that `name` is a typo of, or undefined when it is a tool or when that is not clear. */
export function misspelledTool(name: string): string | undefined {
  // an MCP tool or a pattern
  if (/[_*]/.test(name) || TOOLS.includes(name) || OTHER_TOOLS.includes(name)) return undefined;
  const same = TOOLS.find((tool) => letters(tool) === letters(name));
  if (same) return same;
  // two edits turn a name of four letters into half of the others
  return name.length < 4 ? undefined : closest(name, TOOLS, name.length < 6 ? 1 : 2) ?? swapped(name);
}

/** `Raed` for `Read`: two letters that changed places count as two edits above. */
function swapped(name: string): string | undefined {
  return TOOLS.find((tool) => {
    if (tool.length !== name.length) return false;
    const at = [...tool].findIndex((letter, i) => letter !== name[i]);
    return at >= 0 && tool.slice(0, at) + tool[at + 1] + tool[at] + tool.slice(at + 2) === name;
  });
}
