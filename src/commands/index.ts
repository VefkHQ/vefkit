import { archiveCommand } from "./archive.js";
import { indexCommand } from "./catalog.js";
import { doctorCommand } from "./doctor.js";
import { initCommand } from "./init.js";
import { rulesCommand } from "./rules.js";
import { scanCommand } from "./scan.js";
import type { Command } from "./types.js";

/** Every vefkit subcommand. New commands (lint, fleet, docs) register here. */
export const commands: readonly Command[] = [archiveCommand, indexCommand, initCommand, scanCommand, doctorCommand, rulesCommand];
