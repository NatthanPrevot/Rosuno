// The deployed build's commit and source digest (DEV-001; Builder autonomy
// amendment AUT-1 S2 step 4). Server only.
//
// The commit is read from the build output file rosuno-build-commit that the
// Staging build writes after it clones owner main: in the configured build
// directory dist/ (next.config.ts distDir) and, when that file is absent, in
// .next/. It answers the commit only when the deployment's configured
// environment class is staging or development, and only when the file holds
// exactly one full lowercase commit SHA (an optional final newline); anything
// else, a missing file included, is null.
//
// The source digest lets a verifier compare the deployed files with a clean
// checkout without trusting the commit file: SHA-256 over, in sorted path
// order (UTF-8 bytes), path + "\0" + sha256(file bytes) + "\n" for every
// regular file under SOURCE_DIRECTORIES and each present SOURCE_FILES entry,
// with paths relative to the repository root and "/" separators. Symbolic
// links and other special files are never followed or hashed; anything else
// is ignored. It is computed once per process.

import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const COMMIT = /^[0-9a-f]{40}\n?$/;

const BUILD_DIRECTORIES = Object.freeze(["dist", ".next"]);

export const SOURCE_DIRECTORIES = Object.freeze([
  "apps/web/app",
  "apps/web/src",
  "apps/web/public",
  "supabase/migrations",
]);

export const SOURCE_FILES = Object.freeze([
  "apps/web/next.config.ts",
  "apps/web/proxy.ts",
  "apps/web/package.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
]);

export type SourceDigest = Readonly<{
  sha256: string | null;
  files: number;
}>;

function servesBuildInfo(configuredClass: unknown): boolean {
  return configuredClass === "staging" || configuredClass === "development";
}

async function readCommitFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, { encoding: "utf8" });
  } catch {
    return undefined;
  }
}

export async function readBuildCommit(
  configuredClass: unknown,
  directory: string = process.cwd(),
): Promise<string | null> {
  if (!servesBuildInfo(configuredClass)) {
    return null;
  }
  for (const build of BUILD_DIRECTORIES) {
    const text = await readCommitFile(
      join(directory, build, "rosuno-build-commit"),
    );
    if (text !== undefined) {
      return COMMIT.test(text) ? text.slice(0, 40) : null;
    }
  }
  return null;
}

async function regularFilesUnder(
  rootDir: string,
  relative: string,
  found: string[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(join(rootDir, relative), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      await regularFilesUnder(rootDir, path, found);
    } else if (entry.isFile()) {
      found.push(path);
    }
  }
}

async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

function byUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

// Pure over the files under rootDir: the same tree always gives the same
// digest. A root with no source file at all answers a null digest.
export async function computeSourceDigest(
  rootDir: string,
): Promise<SourceDigest> {
  const paths: string[] = [];
  for (const directory of SOURCE_DIRECTORIES) {
    const top = join(rootDir, directory);
    try {
      if (!(await lstat(top)).isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }
    await regularFilesUnder(rootDir, directory, paths);
  }
  for (const file of SOURCE_FILES) {
    if (await isRegularFile(join(rootDir, file))) {
      paths.push(file);
    }
  }
  paths.sort(byUtf8);
  if (paths.length === 0) {
    return Object.freeze({ sha256: null, files: 0 });
  }
  const digest = createHash("sha256");
  for (const path of paths) {
    const bytes = await readFile(join(rootDir, path));
    const fileDigest = createHash("sha256").update(bytes).digest("hex");
    digest.update(`${path}\0${fileDigest}\n`, "utf8");
  }
  return Object.freeze({ sha256: digest.digest("hex"), files: paths.length });
}

// The repository root: two levels above the working directory when the app
// runs from apps/web (next start), otherwise unknown (a null digest).
export function repositoryRootOf(workingDirectory: string): string | null {
  if (
    basename(workingDirectory) === "web" &&
    basename(dirname(workingDirectory)) === "apps"
  ) {
    return dirname(dirname(workingDirectory));
  }
  return null;
}

let memoised: Promise<SourceDigest> | undefined;

export function readSourceDigest(
  configuredClass: unknown,
  workingDirectory: string = process.cwd(),
): Promise<SourceDigest> | null {
  if (!servesBuildInfo(configuredClass)) {
    return null;
  }
  if (memoised === undefined) {
    const root = repositoryRootOf(workingDirectory);
    memoised =
      root === null
        ? Promise.resolve(Object.freeze({ sha256: null, files: 0 }))
        : computeSourceDigest(root).catch(() =>
            Object.freeze({ sha256: null, files: 0 }),
          );
  }
  return memoised;
}
