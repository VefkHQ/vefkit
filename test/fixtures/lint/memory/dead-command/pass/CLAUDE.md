# Commands

Run `npm test` and `npm run build` before a commit, `npm run lint:fix` to format.

```bash
npm run build && npm test
cd packages/api && npm run dev
npm run dev --workspace api
```

```json
{ "note": "npm run missing" }
```

A name that stands for several scripts is not one script:

- `pnpm run watch:*`: the watch modes
- `npm run build:<target>` and `npm run test:{unit,e2e}`
