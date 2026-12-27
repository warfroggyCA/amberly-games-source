// One public stamp per build. The page keeps its copy when a new deployment
// replaces the file at the same origin. No runtime environment data is served.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

const supplied = process.env.AMBERLY_RELEASE_SHA;
const hosted = process.env.VERCEL_GIT_COMMIT_SHA;
if (supplied && hosted && supplied !== hosted)
  throw new Error("The release revision differs from the Vercel source.");
const local = existsSync(".git")
  ? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
  : undefined;
const commit = supplied ?? hosted ?? local;
if (local && local !== commit)
  throw new Error("The release revision differs from the local checkout.");
if (!commit || !/^[a-f0-9]{40}$/.test(commit))
  throw new Error("A complete Git revision is required to build Amberly.");
const stamp = { build: commit.slice(0, 8), builtAt: new Date().toISOString() };
writeFileSync("public/amberly-release.json", JSON.stringify(stamp) + "\n");
console.log("Amberly build", stamp.build, stamp.builtAt);
