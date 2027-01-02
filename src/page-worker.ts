import { parentPort, workerData } from "node:worker_threads";
import { buildSecretRules } from "./archive/secrets.js";
import { renderPage, type PageResult, type PageTask } from "./archive/session-render.js";
import type { WorkerSetup } from "./scan-pool.js";

/**
 * One thread that turns sessions into pages: gets a batch of tasks and answers
 * with one result per task, or null for a file it could not read. The caller
 * tries that one again and reports what the system says.
 */
const rules = buildSecretRules((workerData as WorkerSetup).secrets);

parentPort!.on("message", (tasks: PageTask[]) => {
  const pages = tasks.map((task): PageResult | null => {
    try {
      return renderPage(task, rules);
    } catch {
      return null;
    }
  });
  parentPort!.postMessage(pages);
});
