# Keep raw `.jsonl` transcripts

For people who want the raw transcripts, not only exports: `"!*.jsonl"` brings
back what vefkit skips by default.
Not for a repo you may ever make public: transcripts hold whatever a tool
printed, the scan cannot catch every secret, and they grow git history fast.
Readable Markdown pages are usually the better choice (`"sessions": "markdown"`).
