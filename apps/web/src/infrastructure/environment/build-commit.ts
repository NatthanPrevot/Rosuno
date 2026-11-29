// The deployed build's commit (DEV-001; Builder autonomy amendment AUT-1 S2
// step 4): read from the build output file .next/rosuno-build-commit that the
// Staging build writes after it clones owner main. Server only.
//
// It answers the commit only when the deployment's configured environment
// class is staging or development, and only when the file holds exactly one
// full lowercase commit SHA (an optional final newline); anything else, a
// missing file included, is null.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

const COMMIT = /^[0-9a-f]{40}\n?$/;

export async function readBuildCommit(
  configuredClass: unknown,
  directory: string = process.cwd(),
): Promise<string | null> {
  if (configuredClass !== "staging" && configuredClass !== "development") {
    return null;
  }
  let text: string;
  try {
    text = await readFile(join(directory, ".next", "rosuno-build-commit"), {
      encoding: "utf8",
    });
  } catch {
    return null;
  }
  return COMMIT.test(text) ? text.slice(0, 40) : null;
}
