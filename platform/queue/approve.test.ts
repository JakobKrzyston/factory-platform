/** Tests the owner's batch pass (#143) against a stand-in for GitHub: it refuses the factory App's token, drops a
 *  PR whose head moved after labelling without merging it, and pins the approval and the merge to the head it
 *  showed. Run: pnpm test */
import assert from "node:assert/strict";
import { test } from "node:test";

import { type Head, LABEL } from "../gates/merge-ready";
import { approvePass, type Github } from "./approve";

const A = "a".repeat(40);
const B = "b".repeat(40);
const RULES = [{ id: "R-1", title: "Tests" }];
const BODY = "## Risk\n\nTwo-way door. Blast radius: one file.\n\n## Evidence\n\nTests pass.";
const REVIEW = `## Findings\n\n- [R-1] platform/x.ts:3 — should fix: the error is swallowed\n- [no rule] platform/x.ts:9 — nit: a long line\n\n---\n\nReviewed unattended at \`${A}\` by the factory's review agent.`;

function head(number: number, sha: string, results = ["review", "checks"].map((context) => ({ context, state: "success" }))): Head {
  return {
    pr: {
      number,
      title: `Resolve #${number}: a thing`,
      body: BODY,
      html_url: `https://github.com/o/r/pull/${number}`,
      draft: true,
      additions: 12,
      deletions: 3,
      changed_files: 2,
      labels: [{ name: LABEL }],
      user: { login: "factory-application[bot]", type: "Bot" },
      head: { ref: `factory/issue-${number}-x`, sha, repo: { full_name: "o/r" } },
      base: { ref: "main", repo: { full_name: "o/r" } },
    },
    required: ["checks"],
    results,
    unresolvedThreads: 0,
    reviewComment: REVIEW,
  };
}

/** A stand-in for GitHub that records every call, reading `heads` as the PRs' current heads. */
function fake(heads: Head[], viewer: () => { login: string; type: string } = () => ({ login: "owner", type: "User" })) {
  const calls: string[] = [];
  const github: Github = {
    viewer,
    labelled: () => {
      calls.push("labelled");
      return heads.map((h) => h.pr.number);
    },
    read: (n) => {
      calls.push(`read ${n}`);
      const found = heads.find((h) => h.pr.number === n);
      if (!found) throw new Error(`no PR ${n}`);
      return found;
    },
    unlabel: (n) => calls.push(`unlabel ${n}`),
    ready: (n) => calls.push(`ready ${n}`),
    approve: (n, sha) => calls.push(`approve ${n} ${sha.slice(0, 7)}`),
    merge: (n, sha) => {
      if (n === 13) throw new Error("Pull request is not mergeable: the merge commit cannot be cleanly created.");
      calls.push(`merge ${n} ${sha.slice(0, 7)}`);
    },
  };
  return { github, calls };
}

async function run(github: Github, answer: (head: Head) => boolean = () => true) {
  const printed: string[] = [];
  const asked: number[] = [];
  const confirm = async (h: Head) => {
    asked.push(h.pr.number);
    return answer(h);
  };
  await approvePass(github, confirm, (line) => printed.push(line), RULES);
  return { printed: printed.join("\n"), asked };
}

test("the pass refuses the factory App's token before reading or writing anything", async () => {
  const appToken = fake([head(7, A)], () => {
    throw new Error("gh: Resource not accessible by integration (HTTP 403)");
  });
  await assert.rejects(run(appToken.github), /would not say whose token this is/);
  assert.deepEqual(appToken.calls, []);

  const bot = fake([head(7, A)], () => ({ login: "factory-application[bot]", type: "Bot" }));
  await assert.rejects(run(bot.github), /factory-application\[bot\] is a Bot, not a person/);
  assert.deepEqual(bot.calls, []);
});

test("a PR whose head moved after labelling loses the label and is neither shown nor merged", async () => {
  // Labelled at A; a push moved the head to B, whose checks have not reported, and the label workflow has not
  // run yet.
  const { github, calls } = fake([head(7, B, [])]);
  const { printed, asked } = await run(github);
  assert.deepEqual(calls, ["labelled", "read 7", "unlabel 7"]);
  assert.deepEqual(asked, []);
  assert.match(printed, /#7 is no longer merge-ready \(review has not reported on bbbbbbb; checks has not reported on bbbbbbb\): label removed, not merged\./);
});

test("a confirmed PR is shown with its findings, then marked ready, approved and merged at the head it showed", async () => {
  const { github, calls } = fake([head(7, A)]);
  const { printed, asked } = await run(github);
  assert.deepEqual(asked, [7]);
  assert.deepEqual(calls, ["labelled", "read 7", "ready 7", `approve 7 aaaaaaa`, `merge 7 aaaaaaa`]);
  assert.match(printed, /#7 Resolve #7: a thing\n {2}https:\/\/github.com\/o\/r\/pull\/7\n {2}\+12 -3 in 2 files, head aaaaaaa/);
  assert.match(printed, /Risk: Two-way door\. Blast radius: one file\./);
  assert.match(printed, /Review: 2 findings \(0 blocking, 1 should fix, 1 nit\)\n {4}- \[R-1\] platform\/x\.ts:3 — should fix: the error is swallowed/);
  assert.match(printed, /#7 approved and merged as owner at aaaaaaa\./);
});

test("a declined PR is left alone, and a failed merge is reported without stopping the pass", async () => {
  const { github, calls } = fake([head(7, A), head(13, B), head(21, A)]);
  const { printed } = await run(github, (h) => h.pr.number !== 7);
  assert.deepEqual(calls, ["labelled", "read 7", "read 13", "ready 13", "approve 13 bbbbbbb", "read 21", "ready 21", "approve 21 aaaaaaa", "merge 21 aaaaaaa"]);
  assert.match(printed, /#7 skipped\./);
  assert.match(printed, /#13 not merged: Pull request is not mergeable/);
});

test("with nothing labelled the pass says so", async () => {
  const { github } = fake([]);
  assert.equal((await run(github)).printed, "No pull request is merge-ready.");
});
