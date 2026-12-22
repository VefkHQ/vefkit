# Performance

`npm run bench` measures the two phases of an archive run that read your files:
**plan** (walk the source folders and decide what to copy) and **scan** (check
every new or changed file against the secret rules). It does not copy files or
touch git.

## Reference numbers

> **Not measured yet.** The table below is a placeholder until the maintainer
> runs the benchmark on the reference machine and fills it in. Numbers from
> any other machine are not comparable.

Measured by @bycorekci on `<machine: CPU, RAM, disk>`, Node `<version>`,
vefkit `<commit>`, `<date>`. Median of three runs.

| scenario           | files |   MB | plan s | scan s | scan MB/s | peak MB |
| ------------------ | ----: | ---: | -----: | -----: | --------: | ------: |
| many small files   | 10000 | 38.6 |    TBD |    TBD |       TBD |     TBD |
| few large files    |    50 |  250 |    TBD |    TBD |       TBD |     TBD |
| pathological lines |     2 |  3.9 |    TBD |    TBD |       TBD |     TBD |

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
