import { existsSync, readFileSync } from "node:fs";

/** The version in package.json. */
export function version(): string {
  // dist/version.js looks one level up; the test build (.test-build/src/version.js) looks two.
  const url = ["../package.json", "../../package.json"]
    .map((path) => new URL(path, import.meta.url))
    .find((candidate) => existsSync(candidate));
  if (!url) throw new Error("vefkit: cannot find package.json");
  const pkg = JSON.parse(readFileSync(url, "utf8")) as { version: string };
  return pkg.version;
}
