import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { buildSecretRules, scanFile, type FileScan } from "./archive/secrets.js";
import type { WorkerSetup } from "./scan-pool.js";

/**
 * One thread of `scanInParallel`: gets a batch of paths and answers with one
 * result per path, or null for a file it could not read. Anything else that
 * goes wrong is left to throw, which ends the whole run.
 */
const { secrets, maxBytes, decodeDepth } = workerData as WorkerSetup;
// rules hold functions, which cannot be sent to a thread: build them from the config here
const rules = buildSecretRules(secrets);

parentPort!.on("message", (files: string[]) => {
  const found: (FileScan | null)[] = files.map((file) => {
    let buf;
    try {
      buf = readFileSync(file);
    } catch {
      return null;
    }
    return scanFile(buf, maxBytes, true, rules, decodeDepth);
  });
  parentPort!.postMessage(found);
});
