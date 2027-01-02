# Browse the whole archive

`vefkit index` writes one Markdown page that links to every file in the archive.

Run these commands in your archive repo to preview the number of entries per
area, then write `INDEX.md` at the root.

```bash
vefkit index --dry-run
vefkit index
```

Open `INDEX.md` locally or in your git host's Markdown viewer. Each area has
links to its files, newest first. The standalone command reads only the
configured target folders. It works with the source drive disconnected and
leaves staging and committing to you.

To update the page and commit it with the next batch of files, run
`vefkit archive --index`. Add `--dry-run` to preview additions and removals
without writing anything. The root page links to any per-project session
indexes. A hand-written root `INDEX.md` must be moved before the first run.
Each run keeps the entries another machine wrote to the page: a line for a
file that is still in the repo, outside this machine's folders, stays under its
area. A file that is gone from the repo leaves the page. To list a folder that
no source writes, such as notes you keep by hand, name it in
`"index": { "extraFolders": ["hand"] }`. It must not overlap a source folder.
Vefkit recognizes its generated pages and indexes with either LF or CRLF
line endings. A Git checkout that changes only line endings leaves them
unchanged on the next run.

- Each date is the UTC day of the first Git commit that added the path. Files
  without history use their modification time. New files in `archive --index`
  use the upcoming commit date. Ties are sorted by path.
- Link text comes from the first Markdown heading or the file name without
  its extension. A session page is listed by its title or first prompt. A long heading is shortened. Binary files, raw JSONL and files above `maxFileSize` are
  listed by name. Symlinks and protected files are skipped.
- Both commands scan the generated page for secrets, including titles from
  files in `allowSecrets`. The page must fit within `maxFileSize`. A repeat
  run with the same entries leaves the file untouched.
