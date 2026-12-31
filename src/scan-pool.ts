import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { FileScan, SecretsConfig } from "./archive/secrets.js";

export interface WorkerSetup {
  secrets?: SecretsConfig;
  maxBytes: number;
  decodeDepth?: number;
  /** the repository that `blob` inputs are read from */
  repo?: string;
}

/** Where a thread gets the bytes: a file, a git object id, or the bytes themselves when they are only in memory. */
export type ScanInput = { file: string } | { blob: string } | { content: Uint8Array };

export interface ScanTask {
  input: ScanInput;
  /** false for text whose `vefkit-allow` markers do not count (default true) */
  honorMarkers?: boolean;
}

export interface ScanJob<K = string> extends ScanTask {
  /** what the result is filed under; two jobs never share one */
  key: K;
  size: number;
}

/** Below this many bytes a thread costs more than it saves, so none is started. */
export const PARALLEL_FROM = 8 * 1024 * 1024;
/** Each thread holds files and their text in memory. More than four gained little on a 12-core machine. */
export const MAX_WORKERS = 4;
const BYTES_PER_WORKER = 4 * 1024 * 1024;
const BATCH_BYTES = 1024 * 1024;
const BATCH_FILES = 200;

/** How many threads a scan of this size gets; 0 means it stays on the main thread. */
export function workerCount(bytes: number, files: number, cores: number = availableParallelism()): number {
  if (bytes < PARALLEL_FROM) return 0;
  const count = Math.min(MAX_WORKERS, cores - 1, files, Math.ceil(bytes / BYTES_PER_WORKER));
  return count > 1 ? count : 0;
}

/** Large files first, so that no thread starts a long one when the others are done. */
export function batches<K>(jobs: readonly ScanJob<K>[]): ScanJob<K>[][] {
  const out: ScanJob<K>[][] = [];
  let batch: ScanJob<K>[] = [];
  let bytes = 0;
  for (const job of [...jobs].sort((a, b) => b.size - a.size)) {
    batch.push(job);
    bytes += job.size;
    if (bytes >= BATCH_BYTES || batch.length === BATCH_FILES) {
      out.push(batch);
      batch = [];
      bytes = 0;
    }
  }
  if (batch.length) out.push(batch);
  return out;
}

/**
 * Checks files with the secret rules on several threads. The results come back
 * by key and in no order: the caller walks its files again and puts them into
 * the report, so the report cannot depend on which thread was faster. A file
 * that could not be read has no result, and the caller deals with it.
 *
 * A thread that fails rejects the whole call. Its files were not checked, and a
 * run that goes on without them could say clean.
 */
export async function scanInParallel<K>(
  jobs: readonly ScanJob<K>[],
  setup: WorkerSetup,
  count: number,
  script: URL = new URL("./scan-worker.js", import.meta.url),
): Promise<Map<K, FileScan>> {
  const results = new Map<K, FileScan>();
  const queue = batches(jobs);
  let next = 0;
  const workers: Worker[] = [];
  const run = () =>
    new Promise<void>((resolve, reject) => {
      const worker = new Worker(script, { workerData: setup });
      workers.push(worker);
      let batch: ScanJob<K>[] | undefined;
      const more = () => {
        batch = queue[next++];
        if (batch) worker.postMessage(batch.map(({ input, honorMarkers }): ScanTask => ({ input, honorMarkers })));
        else resolve();
      };
      worker.on("message", (found: (FileScan | null)[]) => {
        found.forEach((scan, i) => {
          if (scan) results.set(batch![i]!.key, scan);
        });
        more();
      });
      worker.on("error", (err) => reject(new Error(`a scan thread failed: ${err.message}`)));
      // resolve() came first when the thread ended as planned
      worker.on("exit", (code) => reject(new Error(`a scan thread stopped early (exit code ${code})`)));
      more();
    });
  try {
    await Promise.all(Array.from({ length: Math.min(count, queue.length) }, run));
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
  return results;
}

/** Runs the jobs on threads when there is enough to do, and gives undefined when the caller should do them itself. */
export async function scanOnThreads<K>(
  jobs: readonly ScanJob<K>[],
  setup: WorkerSetup,
  /** threads to use for this many bytes and files; injected in tests */
  count: typeof workerCount = workerCount,
): Promise<Map<K, FileScan> | undefined> {
  const threads = count(jobs.reduce((n, job) => n + job.size, 0), jobs.length);
  return threads ? scanInParallel(jobs, setup, threads) : undefined;
}
