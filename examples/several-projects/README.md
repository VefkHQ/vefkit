# Several projects in one archive

For people who keep session exports and per-project notes in different places.
Each source has its own `area`, so commit messages name what changed, and
`vefkit archive --only website` runs one of them.
Not for an archive that should follow deletions: `"mirror": false` keeps
archived files after the originals are gone, so leave that line out there.
