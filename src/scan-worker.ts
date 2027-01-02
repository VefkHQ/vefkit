import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { readBlobs } from "./archive/git.js";
import { scanLargeText } from "./archive/scan-large.js";
import { buildSecretRules, scanFile, type FileScan } from "./archive/secrets.js";
import type { ScanInput, ScanTask, WorkerSetup } from "./scan-pool.js";

/**
 * One thread of `scanInParallel`: gets a batch of tasks and answers with one
 * result per task, or null for bytes it could not read. Anything else that
 * goes wrong is left to throw, which ends the whole run.
 */
const { secrets, maxBytes, decodeDepth, repo } = workerData as WorkerSetup;
// rules hold functions, which cannot be sent to a thread: build them from the config here
const rules = buildSecretRules(secrets);

function read(input: Exclude<ScanInput, { large: string }>, blobs: ReadonlyMap<string, Uint8Array>): Uint8Array | null {
  if ("content" in input) return input.content;
  if ("blob" in input) return blobs.get(input.blob) ?? null;
  try {
    return readFileSync(input.file);
  } catch {
    return null;
  }
}

/** One git process for all blobs of a batch. */
function blobsOf(tasks: readonly ScanTask[]): Map<string, Uint8Array> {
  const ids = tasks.flatMap(({ input }) => ("blob" in input ? [input.blob] : []));
  if (!ids.length || repo === undefined) return new Map();
  try {
    return readBlobs(repo, ids);
  } catch {
    return new Map(); // the caller tries again and reports what git says
  }
}

parentPort!.on("message", (tasks: ScanTask[]) => {
  const blobs = blobsOf(tasks);
  const found: (FileScan | null)[] = tasks.map(({ input, honorMarkers }) => {
    if ("large" in input) {
      try {
        return scanLargeText(input.large, rules, decodeDepth);
      } catch {
        return null;
      }
    }
    const bytes = read(input, blobs);
    return bytes && scanFile(bytes, maxBytes, honorMarkers ?? true, rules, decodeDepth);
  });
  parentPort!.postMessage(found);
});
