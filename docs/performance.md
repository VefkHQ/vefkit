# Performance

`npm run bench` measures the two phases of an archive run that read your files:
**plan** (walk the source folders and decide what to copy) and **scan** (check
every new or changed file against the secret rules). It does not copy files or
touch git.

## Reference numbers

Apple M4 Pro (12 cores), 24 GB RAM, internal SSD, macOS 27.3.1, Node v24.22.2,
31 Dec 2026, median of three runs:

| scenario           | files |   MB | plan s | scan s | scan MB/s | peak MB |
| ------------------ | ----: | ---: | -----: | -----: | --------: | ------: |
| many small files   | 10000 | 38.6 |    0.2 |  0.627 |      61.6 |     165 |
| few large files    |    50 |  250 |  0.007 |  3.297 |      75.8 |     714 |
| pathological lines |     2 |  3.9 |  0.006 |  0.123 |      31.8 |      70 |

Numbers from any other machine are not comparable.

## Several threads

`vefkit archive` and `vefkit scan` spread the files over up to four threads when
there are 8 MB or more to check. On one thread the scan of the 250 MB above took
12 s with 289 MB of memory at its peak: the threads cost memory, since each
holds the files it is working on.

`archive` checks every new or changed file twice, before the copy and again from
the git index. The second check used to start one git process per file, which
took far longer than the check itself. Now one process reads many files. The
whole command, first run into an empty repository, on the same machine:

| folder             | before |   now |
| ------------------ | -----: | ----: |
| 3,000 files, 12 MB | 27.8 s | 2.0 s |
| 20 files, 100 MB   |  9.6 s | 3.3 s |

`vefkit scan`, measured on 29 Dec 2026 with other programs open:

| folder              | before (one thread) |   now | peak MB now |
| ------------------- | ------------------: | ----: | ----------: |
| 50 files, 250 MB    |              32.8 s | 3.3 s |         661 |
| 10,000 files, 39 MB |               5.7 s | 0.9 s |         153 |

`archive` with session pages reads the sessions on the same threads, and only
those that changed since the last run. `vefkit-sessions.json` in the git
directory of the archive repo says which session file each page was made from; it
holds paths, sizes, times and checksums, no text. A page is made again when its
session, the settings, the secret rules, vefkit or Node is another one, or when
the page in the archive was changed. Delete the file to have all of them made
again. 680 Claude Code sessions, 14.5 GB, with `"onSecret": "redact"`, measured on
2 Jan 2027:

| run                        | 0.2.1 (one thread) |    now | peak MB now |
| -------------------------- | -----------------: | -----: | ----------: |
| first, 761 files written   |             32.9 s | 14.5 s |        1539 |
| one session changed        |                  - |  1.2 s |         569 |
| the same without that file |             28.8 s |  9.2 s |        1384 |

A smaller run, `scan --staged` and standard input stay on one thread. The report
does not depend on the number of threads, and a thread that fails ends the run
with an error and without a commit.

## The scenarios

The data is generated from a fixed seed in a temporary folder and deleted
afterwards, so the same bytes are scanned on every machine.

- **many small files**: 10,000 Markdown files of about 4 KB in 100 folders.
- **few large files**: 50 files of about 5 MB of prose.
- **pathological lines**: one 2 MB JSON file on a single line, and 200 lines of
  10 KB each made of near-miss prefixes such as `sk-` and `ghp_`, which start a
  token rule and never complete it.

No generated string matches a secret rule; the script stops with an error if one does.

## Reproduce

```bash
npm ci
npm run build
npm run bench            # table
node bench/run.mjs --json
node bench/run.mjs --runs 5
```

Each run of each scenario happens in its own process, and the table shows the
median. *Peak MB* is the highest resident memory of that process, which
includes the memory of Node itself. Close other programs first; two runs on
one machine should land within about 15 percent of each other.

Pull requests that change `src/archive/secrets.ts` or `src/archive/sync.ts`
print the same table in the job summary of the `Benchmark` workflow. It is
informational and never fails on timing; shared CI runners are too noisy to
compare against the numbers above.
