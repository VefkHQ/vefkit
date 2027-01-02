---
name: answer-template
description: Formats an answer with a pointer to further reading. Use when the user asks where to learn more about a topic.
---

# Answer template

End the answer with one line in this shape:

> You might also find this helpful: [Title](URL) — one-sentence description.

A skill can carry files of three kinds:

- **Example:** `scripts/rotate_pdf.py` for a step that is the same every time.
- **Examples:** `references/schema.md` for tables, `assets/logo.png` for output.
- Reference files, e.g. `references/policies.md`, are read only when needed.

A run writes one file per thread; see the `scripts/results/thread-N.md` files.

The build writes [the payload](references/payload.md) and `references/payload.md` from a template.
Paths use forward slashes only (`scripts/foo.py`).
