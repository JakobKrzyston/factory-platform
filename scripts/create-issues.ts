/** Creates one GitHub issue per requirement in docs/roadmap.ts, skipping any whose title already exists
 *  (all pages, pull requests ignored) and any requirement that is done.
 *  Needs `gh` signed in. Run: pnpm tickets [owner/repo] */
import { execFileSync } from "node:child_process";

import { OUTCOMES } from "../docs/roadmap";
import { createMissing, listIssueTitles } from "../platform/tickets/create-issues";

const repo = process.argv[2] ?? "JakobKrzyston/factory-platform";

function gh(args: string[], input?: string): string {
  return execFileSync("gh", args, { input, encoding: "utf8" });
}

createMissing(OUTCOMES, listIssueTitles(gh, repo), gh, repo);
