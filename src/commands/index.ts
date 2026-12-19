import { archiveCommand } from "./archive.js";
import { initCommand } from "./init.js";
import { rulesCommand } from "./rules.js";
import type { Command } from "./types.js";

/** Every vefkit subcommand. New commands (lint, fleet, docs) register here. */
export const commands: readonly Command[] = [archiveCommand, initCommand, rulesCommand];
