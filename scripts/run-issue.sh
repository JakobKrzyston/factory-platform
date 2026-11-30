#!/usr/bin/env bash
# Run one of the factory's agents on one GitHub issue, unattended.
#
# Usage: scripts/run-issue.sh <agent> https://github.com/<owner>/<repo>/issues/<n>
#
# The agent's model, tools, budget, time limit and prompt come from its definition,
# factories/$FACTORY/agents/<agent>/agent.md (TL-7), followed by each skill under
# that agent's skills/ folder. What the agent is given and what becomes of its answer
# is this script's, chosen by the definition's contract (TL-18), never by its name:
#   note          the issue and its comments; prints the answer
#   spec          the issue and its comments; prints the spec, marked for a review after it
#   pull-request  the issue and its comments, spec included; commits, pushes, opens a
#                 draft PR and prints its URL
#   review        the spec and the PR's diff only, in a clean checkout of the PR's head;
#                 posts the review on the PR and prints the PR's URL
#   issues        the issue and its comments, a read-only checkout; files each proposal in
#                 the answer as an issue labelled factory:proposed and prints the URLs
#   meta          the issue and a brief naming the run log's worst metric (TL-22); as
#                 pull-request, but the change may touch only the target factory's
#                 definitions, and the PR's title and footer state the metric and the
#                 expected direction. Prints "No metric to improve: ..." when none qualifies
#   digest        the issue and its comments, a read-only checkout, and the recent items of
#                 the feeds the definition's `sources` names, which this script fetches
#                 because the agent has no network (TL-24); prints the digest, which may link
#                 only to those items
# The agent works in a fresh clone and can only read and write that clone and run
# sandboxed shell commands; it cannot reach GitHub. For pull-request, a stop hook refuses
# to let it finish while the repository's typecheck, lint or test script fails. Each
# run is recorded under .runlog/runs/<run-id>/ and as a row in the run log
# (platform/runlog/): Postgres when DATABASE_URL is set, otherwise SQLite in .runlog/.
# Set RUN_LOG_ID to choose the row's id, and FACTORY to run a factory other than code.
#
# Set REPLAY to a JSON file to replay a benchmark case instead (TL-15; platform/bench/
# writes it): the clone is fetched from the local repository `source` at `base_sha`,
# with no later commits; the issue (`title`, `body`) and its `comments` come from the file, and a
# review reviews `patch`, a pull-request run's changes.patch, committed onto the base. A
# replay reads nothing from GitHub and writes nothing to it: pull-request prints the path
# of its changes.patch and review the path of its review.md instead of publishing them,
# and the run's row is marked benchmark. A meta agent has no replay: its input is the
# production run log, and a digest agent has none either: its input is live feeds.
#
# Exit status: 0 with the role's output on stdout; 3 with the agent's question on
# stdout when it stopped to ask one; 4, from pull-request and meta only, when the PR opened
# but its description still lacks its risk or evidence after the stop hook gave
# up refusing it (TL-8), with the PR's URL on the first line of stdout and one
# problem per line after it; 5, from review only, when it posted a review with
# blocking findings, with the PR's URL on the first line of stdout and the number
# of blocking findings on the second (a replay exits 0 instead); anything else
# means the agent failed.
set -euo pipefail

FACTORY=${FACTORY:-code}
REPLAY=${REPLAY:-}
PERMISSION_MODE=dontAsk
# The first line of the spec comment; a review finds the spec by it.
SPEC_MARKER='<!-- factory:spec -->'

ROOT=$(cd "$(dirname "$0")/.." && pwd)

# Folder names, so neither can lead the definition's path out of factories/.
if [[ $# -ne 2 || ! $1 =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ || ! $FACTORY =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ \
      || ! $2 =~ ^https://github\.com/([^/]+/[^/]+)/issues/([0-9]+)$ ]]; then
  echo "usage: [FACTORY=<factory>] $0 <agent> https://github.com/<owner>/<repo>/issues/<n>" >&2
  exit 2
fi
ROLE=$1
ISSUE_URL=$2
REPO=${BASH_REMATCH[1]}
NUMBER=${BASH_REMATCH[2]}

# Not exported: the agent is started with only PATH and HOME, so nothing in
# .env.local or the caller's shell can be read from its environment and
# written into a public PR.
if [[ -f $ROOT/.env.local ]]; then
  source "$ROOT/.env.local"
fi

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
# The stamp is unique only to the second, so mktemp's random suffix, created
# atomically, keeps two runs of one issue that start in the same second apart (#110).
mkdir -p "$ROOT/.runlog/runs"
RUN_DIR=$(mktemp -d "$ROOT/.runlog/runs/$STAMP-${REPO//\//-}-$NUMBER-XXXXXX")
RUN_ID=${RUN_DIR##*/}
RUN_LOG_ID=${RUN_LOG_ID:-$(node -p 'crypto.randomUUID()')}
# DATABASE_URL and OPENROUTER_API_KEY (which groups the distress lines, TL-33), from .env.local or the caller, are
# passed to the writer only, never to the agent.
runlog() { (cd "$ROOT" && DATABASE_URL=${DATABASE_URL:-} OPENROUTER_API_KEY=${OPENROUTER_API_KEY:-} node_modules/.bin/tsx platform/runlog/runlog.ts "$@"); }

# A checkout with uncommitted changes is not the committed factory, so its rows
# must not share the commit's factory_sha: the suffix hashes the tracked changes.
FACTORY_SHA=$(git -C "$ROOT" rev-parse HEAD)
if [[ -n $(git -C "$ROOT" status --porcelain) ]]; then
  FACTORY_SHA+=-dirty-$(git -C "$ROOT" diff HEAD | git hash-object --stdin | cut -c1-12)
fi

# The definition is validated before anything runs: only the tools this script
# confines are accepted (platform/agents/agent.ts). A definition that does not
# parse, which the meta-factory could write, still gets a row, with model
# "unknown", ended as failed below.
AGENT_FILE=$ROOT/factories/$FACTORY/agents/$ROLE/agent.md
AGENT=$(cd "$ROOT" && node_modules/.bin/tsx platform/agents/agent.ts "$AGENT_FILE") || AGENT=null
MODEL=$(jq -r '.model // "unknown"' <<<"$AGENT")
# Before anything else that can fail, so every run that gets this far has a row.
runlog start "$RUN_LOG_ID" "$FACTORY" "$ROLE" "$FACTORY_SHA" "$MODEL" "$REPO" "$NUMBER" ${REPLAY:+benchmark}

# Claude Code reads the key through apiKeyHelper from a file the agent is
# denied, so the key never enters the agent's environment.
KEY_DIR=$(mktemp -d)
# The clone is deleted when the script exits. The PR, the transcript and the
# run directory's changes.patch hold everything worth keeping.
# Resolved, because Claude Code matches a file rule against the resolved path, and $TMPDIR is under a symlink on macOS (#168).
CLONE_PARENT=$(realpath "$(mktemp -d)")
GIT_PARENT=$(mktemp -d)
# Every exit ends the run's row, with whatever the run directory holds by then.
# Set only once this run's insert succeeded: a failed insert, such as a reused
# RUN_LOG_ID, must not end another run's row. The two exits that are not
# failures set OUTCOME first. The trap must keep the exit status, which says
# whether a PR opened, so a failure to end the row is only reported; on Actions
# the workflow's last step then ends the row as failed.
OUTCOME=failed
trap 'status=$?
  rm -rf "$KEY_DIR" "$CLONE_PARENT" "$GIT_PARENT"
  runlog finish "$RUN_LOG_ID" "$OUTCOME" "$RUN_DIR" || echo "run log: could not end row $RUN_LOG_ID" >&2
  exit $status' EXIT

if [[ $AGENT == null ]]; then
  echo "run: $AGENT_FILE is not a valid agent definition" >&2
  exit 1
fi
CONTRACT=$(jq -r .contract <<<"$AGENT")
TIME_LIMIT_SECONDS=$(jq -r .time_limit_seconds <<<"$AGENT")
BUDGET_USD=$(jq -r .budget_usd <<<"$AGENT")
TOOLS=$(jq -r '.tools | join(",")' <<<"$AGENT")
SYSTEM=$(jq -r .prompt <<<"$AGENT")
# The agent's own skills, in name order. The awk drops a skill's front matter, if it has any.
for SKILL in "$ROOT/factories/$FACTORY/agents/$ROLE/skills"/*/SKILL.md; do
  if [[ -f $SKILL ]]; then
    SYSTEM+="

$(awk 'NR == 1 && /^---$/ { front = 1; next } front && /^---$/ { front = 0; next } !front' "$SKILL")"
  fi
done
# A pull-request agent's final message becomes the PR description, which its stop
# hook checks (TL-8), so the platform hands it the factory's skill and the template
# the check enforces rather than trusting each definition to quote them.
if [[ $CONTRACT == pull-request || $CONTRACT == meta ]]; then
  SYSTEM+="

Write the pull request description as this skill says:

$(cat "$ROOT/factories/$FACTORY/skills/pr-description/SKILL.md")

The pull request template:

$(cat "$ROOT/.github/pull_request_template.md")"
# A reviewer works in a clone of the target repository, which has no standards/,
# so the standing rules its citation gate checks go into its prompt (TL-9). How to
# cite them is the agent's own skill.
elif [[ $CONTRACT == review ]]; then
  SYSTEM+="

$(cat "$ROOT/standards/rules.md")"
fi
# Last, for every contract: the platform's own text, so no agent definition can leave it out (#87).
SYSTEM+="

$(cat "$ROOT/platform/distress/prompt.md")"
if [[ $CONTRACT == meta && -n $REPLAY ]]; then
  echo "run: a meta agent reads the production run log, so it has no replay" >&2
  exit 1
fi
if [[ $CONTRACT == digest && -n $REPLAY ]]; then
  echo "run: a digest agent reads live feeds, so it has no replay" >&2
  exit 1
fi

# An explicit exit: bash 3.2 gives the EXIT trap a status of 0 after a failed ${VAR:?}.
if [[ -z ${ANTHROPIC_API_KEY:-} ]]; then
  echo "ANTHROPIC_API_KEY is not set (see .env.example)" >&2
  exit 1
fi
(umask 077 && printf '%s' "$ANTHROPIC_API_KEY" > "$KEY_DIR/key")
# A digest agent has no network, so the platform fetches its feeds (TL-24): here, outside the sandbox, before the
# clone, so a feed that is down costs nothing. What the feeds say is untrusted, like an issue's body.
if [[ $CONTRACT == digest ]]; then
  SOURCES=()
  while IFS= read -r SOURCE; do SOURCES+=("$SOURCE"); done < <(jq -r '.sources[]' <<<"$AGENT")
  if ! (cd "$ROOT" && node_modules/.bin/tsx platform/digest/digest.ts fetch "$RUN_DIR/sources.json" "${SOURCES[@]}"); then
    echo "run $RUN_ID: a digest source could not be fetched, so no agent starts; see $RUN_DIR" >&2
    exit 1
  fi
fi
WORKDIR=$CLONE_PARENT/repo
# The clone's git metadata lives outside the clone, where the agent cannot write,
# so it can neither commit nor plant hooks or config that this script's git
# commands, which run unsandboxed with GitHub credentials, would execute.
GIT_DIR_OUTSIDE=$GIT_PARENT/git
repo_git() { git -C "$WORKDIR" --git-dir="$GIT_DIR_OUTSIDE" --work-tree="$WORKDIR" "$@"; }
# The run directory's suffix keeps two pull-request runs of one issue in the same second off one branch (#110).
BRANCH=factory/issue-$NUMBER-$STAMP-${RUN_ID##*-}
# The benchmark gate's branch rule finds a meta agent's PR by this name (platform/bench/gate.ts, TL-22). It keeps the
# factory/issue-<n>- prefix the queue finds an issue's PR by.
if [[ $CONTRACT == meta ]]; then BRANCH=factory/issue-$NUMBER-meta-$STAMP-${RUN_ID##*-}; fi

# A replay fetches only the base and its history: the repository's later commits
# hold the PR that closed the issue, which the agent could read with git.
if [[ -n $REPLAY ]]; then
  git init --quiet --separate-git-dir "$GIT_DIR_OUTSIDE" "$WORKDIR"
  repo_git fetch --quiet "$(jq -r .source "$REPLAY")" "$(jq -r .base_sha "$REPLAY")"
  repo_git switch --quiet --detach FETCH_HEAD
  BASE=$(jq -r .base "$REPLAY")
  ISSUE=$(jq '{title, body}' "$REPLAY")
else
  gh repo clone "$REPO" "$WORKDIR" -- --quiet --separate-git-dir "$GIT_DIR_OUTSIDE"
  BASE=$(repo_git symbolic-ref --short HEAD)
  ISSUE=$(gh issue view "$ISSUE_URL" --json title,body)
fi
TITLE=$(jq -r .title <<<"$ISSUE")
# The body is untrusted whoever wrote it; the confinement below is what makes that safe.
BODY=$(jq -r .body <<<"$ISSUE")
# Comments only from people who could have queued the issue themselves, where a
# human answers the agent's question, and from the factory's own App
# (FACTORY_BOT, e.g. my-app[bot]), which posted the question, the triage note
# and the spec. Nobody else's.
# A replay's comments are the earlier stages' output, so all of them are trusted.
if [[ -n $REPLAY ]]; then
  TRUSTED_COMMENTS=$(jq .comments "$REPLAY")
else
  TRUSTED_COMMENTS=$(gh api --paginate "repos/$REPO/issues/$NUMBER/comments" --jq '.[]' \
    | jq -s --arg bot "${FACTORY_BOT:-}" '[.[]
        | select((.author_association | IN("OWNER", "MEMBER", "COLLABORATOR")) or .user.login == $bot)]')
fi
COMMENTS=$(jq -r 'map("\(.user.login) commented:\n\n\(.body)") | join("\n\n---\n\n")' <<<"$TRUSTED_COMMENTS")

# The newest open PR the factory opened for this issue, from this repository, as JSON; nothing if there is none.
# The review contract reviews it, and the pull-request contract continues it (#90).
open_factory_pr() {
  gh pr list --repo "$REPO" --state open --limit 100 \
      --json url,headRefName,headRefOid,baseRefName,createdAt,isCrossRepository \
    | jq -c --arg prefix "factory/issue-$NUMBER-" '[.[] | select((.isCrossRepository | not)
        and (.headRefName | startswith($prefix)))] | sort_by(.createdAt) | last // empty'
}

# A reviewer reviews the newest open PR the factory opened for this issue, at the
# commit listed here, against the latest spec. A replay's PR is its patch,
# committed below.
if [[ $CONTRACT == review && -n $REPLAY ]]; then
  PR_URL=
  PR_BASE=$BASE
elif [[ $CONTRACT == review ]]; then
  PR=$(open_factory_pr)
  if [[ -z $PR ]]; then
    echo "no open factory pull request for #$NUMBER" >&2
    exit 1
  fi
  PR_URL=$(jq -r .url <<<"$PR")
  PR_HEAD=$(jq -r .headRefOid <<<"$PR")
  PR_BASE=$(jq -r .baseRefName <<<"$PR")
fi
# An implement run on an issue with an open factory PR continues that PR: it starts from the PR's head, reads the
# feedback on it and pushes onto its branch (#90). Replays never do.
CONTINUING=false
if [[ $CONTRACT == pull-request && -z $REPLAY ]]; then
  PR=$(open_factory_pr)
  if [[ -n $PR ]]; then
    CONTINUING=true
    PR_URL=$(jq -r .url <<<"$PR")
    PR_HEAD=$(jq -r .headRefOid <<<"$PR")
    BRANCH=$(jq -r .headRefName <<<"$PR")
  fi
fi
# The newest trusted spec comment, or nothing: the review contract reviews against it and the pull-request
# contract runs its verification command.
spec_comment() {
  jq -r --arg marker "$SPEC_MARKER" '[.[] | select(.body | startswith($marker))] | last | .body // ""' <<<"$TRUSTED_COMMENTS"
}
if [[ $CONTRACT == review ]]; then
  SPEC=$(spec_comment)
  if [[ -z $SPEC ]]; then
    echo "no spec comment on #$NUMBER to review against" >&2
    exit 1
  fi
fi

# The gate runs the scripts from this copy, out of the agent's reach, so editing
# package.json or committing in the clone cannot change what it runs.
if [[ -f $WORKDIR/package.json ]]; then cp "$WORKDIR/package.json" "$RUN_DIR/base-package.json"; fi
# The checks run the clone's own tools (tsc, a linter, a test runner) with no
# network, so install the base branch's dependencies now. Only pnpm lockfiles
# for now. Lifecycle scripts stay off, and the install gets only PATH and HOME,
# so no dependency's code runs with this script's credentials.
if [[ -f $WORKDIR/pnpm-lock.yaml ]]; then
  (cd "$WORKDIR" && env -i PATH="$PATH" HOME="$HOME" pnpm install --frozen-lockfile --ignore-scripts --silent)
fi
# The spec's verification command (#89), for the pull-request contract. It must fail on the untouched base, or it
# cannot tell the change from no change. VERIFICATION_JSON is what run.json records: {command, base_exit},
# {none}, {problems} for a spec with no valid section (one written before #88), or null for no spec comment.
VERIFICATION_COMMAND=
VERIFICATION_JSON=null
if [[ $CONTRACT == pull-request && -n $(spec_comment) ]]; then
  PARSED=$(spec_comment | (cd "$ROOT" && node_modules/.bin/tsx platform/gates/verify-base.ts parse))
  if jq -e 'has("command")' <<<"$PARSED" > /dev/null; then
    VERIFICATION_COMMAND=$(jq -r .command <<<"$PARSED")
    BASE_RESULT=$(cd "$ROOT" && node_modules/.bin/tsx platform/gates/verify-base.ts run "$WORKDIR" "$RUN_DIR/base-package.json" "$VERIFICATION_COMMAND" "$HOME" "$KEY_DIR") || {
      echo "run $RUN_ID: could not run the spec's verification command on the base; see $RUN_DIR" >&2
      exit 1
    }
    BASE_EXIT=$(jq -r .exit_code <<<"$BASE_RESULT")
    # Whatever the command wrote stays out of the agent's starting point and the PR; node_modules is the base install.
    repo_git reset --quiet --hard
    repo_git clean -fdxq -e node_modules
    # -1 is a command that never finished (the timeout, or the sandbox failing to start): it proved nothing.
    if [[ $BASE_EXIT -lt 0 ]]; then
      echo "run $RUN_ID: the spec's verification command did not finish on the base (a timeout, or the sandbox failed to start)" >&2
      exit 1
    fi
    if [[ $BASE_EXIT -eq 0 ]]; then
      QUESTION="The spec's verification command already passes before any change, so it proves nothing: $VERIFICATION_COMMAND. Should the spec be rewritten?"
      echo "run $RUN_ID: the verification command passes on the base, so no agent starts; see $RUN_DIR" >&2
      jq -n --arg run_id "$RUN_ID" --arg run_log_id "$RUN_LOG_ID" --arg role "$ROLE" --arg contract "$CONTRACT" \
        --arg issue "$ISSUE_URL" --arg repo "$REPO" --arg question "$QUESTION" --arg command "$VERIFICATION_COMMAND" \
        '{run_id: $run_id, run_log_id: $run_log_id, role: $role, contract: $contract, issue: $issue, repo: $repo,
          question: $question, verification: {command: $command, base_exit: 0}}' > "$RUN_DIR/run.json"
      # Printed without the prefix, as an agent's question is (below): the issue comment quotes it.
      printf '%s\n' "$QUESTION"
      OUTCOME=needs_human
      exit 3
    fi
    # base_output goes to the implement agent's prompt and run.json, never to the PR. It is taken inside jq: a shell
    # variable would strip its trailing newlines (#116's review).
    VERIFICATION_JSON=$(jq -c --arg command "$VERIFICATION_COMMAND" \
      '{command: $command, base_exit: .exit_code, base_output: (.output_tail // "")}' <<<"$BASE_RESULT")
  elif jq -e 'has("none")' <<<"$PARSED" > /dev/null; then
    VERIFICATION_JSON=$(jq -c '{none: .none}' <<<"$PARSED")
  else
    VERIFICATION_JSON=$(jq -c '{problems: .problems}' <<<"$PARSED")
  fi
fi
# Only after installing: the PR's head is agent-written, and pnpm runs a
# .pnpmfile.cjs it finds even with --ignore-scripts, outside any sandbox.
if [[ $CONTRACT == review && -n $REPLAY ]]; then
  repo_git apply --index "$(jq -r .patch "$REPLAY")"
  repo_git -c user.name=bench -c user.email=bench@localhost commit --quiet -m "Replay of #$NUMBER"
  PR_HEAD=$(repo_git rev-parse HEAD)
  DIFF=$(repo_git diff HEAD~1 HEAD)
elif [[ $CONTRACT == review ]]; then
  # Fetched by commit: a push to the PR after the clone leaves the listed head out of it.
  repo_git fetch --quiet origin "$PR_HEAD"
  repo_git switch --quiet --detach "$PR_HEAD"
  DIFF=$(repo_git diff "origin/$PR_BASE...HEAD")
elif [[ $CONTRACT == pull-request && $CONTINUING == true ]]; then
  # Fetched by commit, onto a local branch of the PR's name: the clone has none.
  repo_git fetch --quiet origin "$PR_HEAD"
  repo_git switch --quiet -c "$BRANCH" "$PR_HEAD"
elif [[ $CONTRACT == pull-request || $CONTRACT == meta ]]; then
  repo_git switch --quiet -c "$BRANCH"
fi

# A meta agent's brief (TL-22): the platform reads the run log, never the agent, picks the worst metric of a factory
# other than this one, and says where the agent may write. The scope comes from the clone's definitions as they are
# before the agent starts.
META_SCOPE=null
if [[ $CONTRACT == meta ]]; then
  (cd "$ROOT" && DATABASE_URL=${DATABASE_URL:-} node_modules/.bin/tsx platform/meta/meta.ts brief "$FACTORY" "$WORKDIR/factories" "$RUN_DIR/brief.json")
  if jq -e 'has("none")' "$RUN_DIR/brief.json" > /dev/null; then
    jq -n --arg run_id "$RUN_ID" --arg run_log_id "$RUN_LOG_ID" --arg role "$ROLE" --arg contract "$CONTRACT" \
      --arg issue "$ISSUE_URL" --arg repo "$REPO" --slurpfile brief "$RUN_DIR/brief.json" \
      '{run_id: $run_id, run_log_id: $run_log_id, role: $role, contract: $contract, issue: $issue, repo: $repo, meta: $brief[0]}' > "$RUN_DIR/run.json"
    jq -r .none "$RUN_DIR/brief.json"
    OUTCOME=done
    exit 0
  fi
  META_SCOPE=$(jq -c .scope "$RUN_DIR/brief.json")
fi

# The parser requires Read. A meta agent's file tools reach only its scope's paths; Bash can still write anywhere in the
# clone, so the stop hook and the check after the run hold the scope. The rules are absolute (// is the filesystem's root):
# a relative one follows the session's current directory, which a cd in Bash moves (#168).
EDITABLE=("/$WORKDIR/**")
if [[ $CONTRACT == meta ]]; then
  EDITABLE=()
  while IFS= read -r ALLOWED; do EDITABLE+=("/$WORKDIR/$ALLOWED"); done < <(jq -r '.allowed[] | if endswith("/") then . + "**" else . end' <<<"$META_SCOPE")
fi
ALLOWED_TOOLS=("Read(/$WORKDIR/**)")
for TOOL in Edit Write; do
  # Write is how an agent creates a file: Edit changes only existing ones, and dontAsk
  # refuses many sandboxed Bash commands that write, even inside the clone (#67).
  if jq -e --arg tool "$TOOL" '.tools | index($tool)' <<<"$AGENT" >/dev/null; then
    for PATTERN in "${EDITABLE[@]}"; do ALLOWED_TOOLS+=("$TOOL($PATTERN)"); done
  fi
done
jq -n --arg checkout "$WORKDIR" --arg run_dir "$RUN_DIR" --arg home "$HOME" --arg key_dir "$KEY_DIR" \
  --arg verification "$VERIFICATION_COMMAND" --arg git_dir "$GIT_DIR_OUTSIDE" --argjson scope "$META_SCOPE" \
  '{checkout: $checkout, package_json: "\($run_dir)/base-package.json", log: "\($run_dir)/gates.jsonl",
    deny_read: [$home, $key_dir], verification: (if $verification == "" then null else $verification end),
    meta: (if $scope == null then null else {git_dir: $git_dir, scope: $scope} end)}' > "$RUN_DIR/gate.json"

# Bash runs in the OS sandbox (scripts/agent-settings.sh). The stop hook runs outside it,
# and runs the checks in a sandbox of its own (platform/gates/checks.ts). It runs
# from $ROOT so that tsx does not load the clone's tsconfig.json. A pull-request
# agent hands in changes and is gated by the checks; a reviewer hands in findings and
# is gated by their citations of the standing rules (TL-9), which run no code from
# the clone.
HOOKS='{}'
if [[ $CONTRACT == pull-request || $CONTRACT == meta ]]; then
  HOOKS=$(jq -n --arg command "cd \"$ROOT\" && node_modules/.bin/tsx platform/gates/stop-hook.ts \"$RUN_DIR/gate.json\"" \
    '{Stop: [{hooks: [{type: "command", command: $command, timeout: 900}]}]}')
elif [[ $CONTRACT == review ]]; then
  HOOKS=$(jq -n --arg command "cd \"$ROOT\" && node_modules/.bin/tsx platform/standards/standards.ts review-hook \"$RUN_DIR/gates.jsonl\"" \
    '{Stop: [{hooks: [{type: "command", command: $command, timeout: 60}]}]}')
elif [[ $CONTRACT == spec ]]; then
  # A spec carries one verification command or a reason it has none (#88); the hook only parses it.
  HOOKS=$(jq -n --arg command "cd \"$ROOT\" && node_modules/.bin/tsx platform/gates/spec-hook.ts \"$RUN_DIR/gates.jsonl\"" \
    '{Stop: [{hooks: [{type: "command", command: $command, timeout: 60}]}]}')
elif [[ $CONTRACT == issues ]]; then
  HOOKS=$(jq -n --arg command "cd \"$ROOT\" && node_modules/.bin/tsx platform/proposals/proposals.ts proposals-hook \"$RUN_DIR/gates.jsonl\"" \
    '{Stop: [{hooks: [{type: "command", command: $command, timeout: 60}]}]}')
elif [[ $CONTRACT == digest ]]; then
  HOOKS=$(jq -n --arg command "cd \"$ROOT\" && node_modules/.bin/tsx platform/digest/digest.ts digest-hook \"$RUN_DIR/gates.jsonl\" \"$RUN_DIR/sources.json\"" \
    '{Stop: [{hooks: [{type: "command", command: $command, timeout: 60}]}]}')
fi
source "$ROOT/scripts/agent-settings.sh"
agent_settings "$CONTRACT" "$KEY_DIR" "$GIT_PARENT" "$HOOKS" > "$RUN_DIR/settings.json"

# The reviewer gets the spec and the diff, and nothing the implementer saw or
# said: not the issue, its comments or the PR's description.
if [[ $CONTRACT == review ]]; then
  PROMPT="The spec:

$SPEC

The pull request's diff against $PR_BASE:

\`\`\`diff
$DIFF
\`\`\`"
else
  PROMPT="GitHub issue #$NUMBER in this repository.

Title: $TITLE

$BODY"
  if [[ -n $COMMENTS ]]; then
    PROMPT+="

Comments from the maintainers and the factory:

$COMMENTS"
  fi
  if [[ -n $VERIFICATION_COMMAND ]]; then
    # The output is data from a run of the spec's command: backticks become quotes so it cannot close the fence.
    SHOWN_OUTPUT=$(jq -r '.base_output // ""' <<<"$VERIFICATION_JSON")
    SHOWN_OUTPUT=${SHOWN_OUTPUT//\`/\'}
    PROMPT+="

The spec's verification command failed on the untouched base, with exit code $(jq -r .base_exit <<<"$VERIFICATION_JSON"):

$VERIFICATION_COMMAND

The end of its output, which is what the failure looked like:

\`\`\`text
$SHOWN_OUTPUT
\`\`\`

If this output shows a crash (an uncaught exception or stack trace, a TypeError, a failed import) and not a report that the behaviour is missing, the command may be broken: it could never pass for a correct change."
  fi
  if [[ $CONTRACT == meta ]]; then
    PROMPT+="

$(cd "$ROOT" && node_modules/.bin/tsx platform/meta/meta.ts prompt "$RUN_DIR/brief.json")"
  fi
  if [[ $CONTRACT == digest ]]; then
    PROMPT+="

$(cd "$ROOT" && node_modules/.bin/tsx platform/digest/digest.ts prompt "$RUN_DIR/sources.json")"
  fi
  if [[ $CONTINUING == true ]]; then
    PR_NUMBER=${PR_URL##*/}
    HEAD_COMMITTED_AT=$(repo_git show -s --format=%cI "$PR_HEAD")
    gh api --paginate "repos/$REPO/issues/$PR_NUMBER/comments" --jq '.[]' | jq -s . > "$RUN_DIR/pr-comments.json"
    gh api --paginate "repos/$REPO/pulls/$PR_NUMBER/reviews" --jq '.[]' | jq -s . > "$RUN_DIR/pr-reviews.json"
    gh api --paginate "repos/$REPO/pulls/$PR_NUMBER/comments" --jq '.[]' | jq -s . > "$RUN_DIR/pr-inline-comments.json"
    FEEDBACK=$(cd "$ROOT" && node_modules/.bin/tsx platform/queue/feedback.ts "$RUN_DIR/pr-reviews.json" \
      "$RUN_DIR/pr-inline-comments.json" "$RUN_DIR/pr-comments.json" "$HEAD_COMMITTED_AT" "${FACTORY_BOT:-}")
    if [[ -z $FEEDBACK ]]; then FEEDBACK="None: nobody has commented since the pull request head commit."; fi
    PROMPT+="

Review feedback to address:

$FEEDBACK

You are continuing your earlier change on this pull request, which is checked out. Fix what the feedback says without rewriting what it did not criticise. Your final message is still the whole pull request description."
  fi
fi

# Passed on stdin: Linux limits a single argument to 128 KiB, and comments can be long.
printf '%s\n' "$PROMPT" > "$RUN_DIR/prompt.md"

jq -n \
  --arg run_id "$RUN_ID" --arg run_log_id "$RUN_LOG_ID" --arg role "$ROLE" --arg contract "$CONTRACT" --arg issue "$ISSUE_URL" --arg repo "$REPO" \
  --arg base "$BASE" --arg branch "$BRANCH" --arg workdir "$WORKDIR" \
  --arg model "$MODEL" --argjson time_limit "$TIME_LIMIT_SECONDS" --argjson budget "$BUDGET_USD" \
  --arg tools "$TOOLS" --arg permission_mode "$PERMISSION_MODE" \
  --arg claude_version "$(claude --version)" --arg started_at "$(date -u +%FT%TZ)" \
  --slurpfile settings "$RUN_DIR/settings.json" --argjson verification "$VERIFICATION_JSON" \
  '{run_id: $run_id, run_log_id: $run_log_id, role: $role, contract: $contract, issue: $issue, repo: $repo, base: $base, branch: $branch,
    working_directory: $workdir, model: $model, time_limit_seconds: $time_limit,
    budget_usd: $budget, tools: ($tools | split(",")), allowed_tools: $ARGS.positional,
    permission_mode: $permission_mode, settings: $settings[0],
    claude_version: $claude_version, started_at: $started_at, verification: $verification}' \
  --args "${ALLOWED_TOOLS[@]}" > "$RUN_DIR/run.json"
if [[ $CONTRACT == meta ]]; then
  jq --slurpfile brief "$RUN_DIR/brief.json" '. + {meta: ($brief[0] | {factory, metric, direction, value, bad, sample, since, until})}' \
    "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
fi

echo "run $RUN_ID: $ROLE agent ($CONTRACT) working in $WORKDIR (limit ${TIME_LIMIT_SECONDS}s)" >&2

# claude runs in its own process group, and the whole group is killed when claude
# exits, when the time limit passes, or when this script is interrupted, so nothing
# the agent or the stop hook started (a hung test, a watcher) outlives the run.
# Sandboxed commands on Linux get a session of their own, but bubblewrap kills them
# when it dies, and bubblewrap is in the group. Perl, because macOS has neither
# timeout(1) nor setsid(1). Exit 142 (128 + SIGALRM) means the time limit passed.
STATUS=0
(cd "$WORKDIR" && perl -e '
  my $limit = shift;
  my $pid = fork // die "fork: $!";
  if (!$pid) { setpgrp; exec @ARGV or die "exec: $!" }
  setpgrp $pid, $pid; # also from here, so the kills below cannot run before the group exists
  $SIG{ALRM} = sub { kill KILL => -$pid; exit 142 };
  $SIG{$_} = sub { kill KILL => -$pid; exit 130 } for qw(INT TERM HUP);
  alarm $limit;
  waitpid $pid, 0;
  my $status = $?;
  kill KILL => -$pid;
  exit($status & 127 ? 128 + ($status & 127) : $status >> 8);
' "$TIME_LIMIT_SECONDS" \
  env -i PATH="$PATH" HOME="$HOME" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.excludesFile GIT_CONFIG_VALUE_0=/dev/null \
  claude -p \
    --setting-sources "" --strict-mcp-config --no-session-persistence \
    --model "$MODEL" --max-budget-usd "$BUDGET_USD" \
    --tools "$TOOLS" --allowedTools "${ALLOWED_TOOLS[@]}" \
    --permission-mode "$PERMISSION_MODE" --permission-prompts none \
    --settings "$RUN_DIR/settings.json" \
    --append-system-prompt "$SYSTEM" \
    --output-format stream-json --verbose \
  < "$RUN_DIR/prompt.md" > "$RUN_DIR/transcript.jsonl") || STATUS=$?

# A run killed by the time limit can leave a truncated last line, so parse leniently.
RESULT=$(jq -nR '[inputs | fromjson? | select(.type == "result")] | last // {}' "$RUN_DIR/transcript.jsonl")
MODEL_ID=$(jq -nR '[inputs | fromjson? | select(.type == "system" and .subtype == "init") | .model] | first' "$RUN_DIR/transcript.jsonl")
# The stop hook appends a line each time the agent tries to finish; the last
# line is the state it finished in. No line means the gate never ran.
GATES='[]'
if [[ -f $RUN_DIR/gates.jsonl ]]; then GATES=$(jq -s . "$RUN_DIR/gates.jsonl"); fi
# Kept because the clone is not: a run that opens no PR still shows what it changed.
repo_git add -A
repo_git diff --cached --binary > "$RUN_DIR/changes.patch"
CHANGED=$(repo_git status --porcelain | wc -l | tr -d ' ')
# A pushed branch runs its own workflows with the repository's secrets, so the
# agent may not change them.
WORKFLOWS_CHANGED=$(repo_git status --porcelain -- .github | wc -l | tr -d ' ')
jq \
  --argjson exit_code "$STATUS" --argjson result "$RESULT" --argjson model_id "$MODEL_ID" \
  --argjson files_changed "$CHANGED" --argjson workflows_changed "$WORKFLOWS_CHANGED" --argjson gates "$GATES" \
  --arg finished_at "$(date -u +%FT%TZ)" \
  '. + {finished_at: $finished_at, exit_code: $exit_code, timed_out: ($exit_code == 142),
        model_id: $model_id, files_changed: $files_changed, github_dir_changed: ($workflows_changed > 0),
        checks_passed: (if .contract == "pull-request" or .contract == "meta" then ($gates | last | .passed // false) else null end),
        checks: ($gates | last | .checks // []),
        verification: (if .verification.command then .verification + {head_exit: ($gates | last | .checks // [] | map(select(.name == "verification")) | first | .exit_code)} else .verification end),
        description_problems: ($gates | last | .description_problems // []),
        gate_attempts: ($gates | length), gate_failures: ($gates | map(select((.passed | not) or ((.description_problems // []) | length > 0) or ((.scope_problems // []) | length > 0))) | length),
        result_subtype: $result.subtype, is_error: $result.is_error,
        num_turns: $result.num_turns, duration_ms: $result.duration_ms,
        cost_usd: $result.total_cost_usd, usage: $result.usage,
        permission_denials: $result.permission_denials}' \
  "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"

# The agent's final message, without its DISTRESS: lines (#87): those are for the run log, and what is published
# (a PR description, a spec, a triage note, a review) and the QUESTION: check below all read this stripped text.
SUMMARY=$(jq -r '.result // ""' <<<"$RESULT" | (cd "$ROOT" && node_modules/.bin/tsx platform/distress/distress.ts strip)) || {
  echo "run $RUN_ID: could not strip the DISTRESS: lines from the final message, so nothing is published; see $RUN_DIR" >&2
  exit 1
}
# A reviewer never sees comments, so nobody could answer it a question; whatever
# it says is its review.
if [[ $CONTRACT != review && $STATUS -eq 0 && $SUMMARY == QUESTION:* ]]; then
  QUESTION=$(sed '1s/^QUESTION:[[:space:]]*//' <<<"$SUMMARY")
  jq --arg question "$QUESTION" '. + {question: $question}' "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" \
    && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
  echo "run $RUN_ID: the agent asked a question, so no pull request; see $RUN_DIR" >&2
  printf '%s\n' "$QUESTION"
  OUTCOME=needs_human
  exit 3
fi

if [[ $STATUS -ne 0 || $(jq -r '.result_subtype' "$RUN_DIR/run.json") != success \
      || $(jq -r '.is_error' "$RUN_DIR/run.json") != false || ($CONTRACT != pull-request && -z $SUMMARY) ]]; then
  echo "run $RUN_ID: the $ROLE agent failed (exit $STATUS, result $(jq -r '.result_subtype' "$RUN_DIR/run.json")); see $RUN_DIR" >&2
  exit 1
fi

if [[ $CONTRACT == note ]]; then
  printf '%s\n' "$SUMMARY"
  OUTCOME=done
  exit 0
fi

if [[ $CONTRACT == spec ]]; then
  # The stop hook gave the agent its chances; this is the check that decides. A spec without a valid
  # Verification section is not published (#88).
  printf '%s\n' "$SUMMARY" > "$RUN_DIR/spec.md"
  if ! (cd "$ROOT" && node_modules/.bin/tsx platform/gates/verification.ts "$RUN_DIR/spec.md" 2>"$RUN_DIR/check-verification.txt"); then
    echo "run $RUN_ID: the spec has no valid Verification section, so it was not published; see $RUN_DIR/check-verification.txt" >&2
    cat "$RUN_DIR/check-verification.txt" >&2
    exit 1
  fi
  printf '%s\n\n%s\n' "$SPEC_MARKER" "$SUMMARY"
  OUTCOME=done
  exit 0
fi

if [[ $CONTRACT == digest ]]; then
  # The stop hook gave the agent its chances; this is the check that decides. A digest that links to anything the
  # platform did not fetch is not posted.
  printf '%s\n' "$SUMMARY" > "$RUN_DIR/digest.md"
  jq --slurpfile sources "$RUN_DIR/sources.json" '. + {sources: ($sources[0] | map({url, items: (.items | length)}))}' \
    "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
  if ! (cd "$ROOT" && node_modules/.bin/tsx platform/digest/digest.ts check "$RUN_DIR/digest.md" "$RUN_DIR/sources.json" 2>"$RUN_DIR/check-digest.txt"); then
    echo "run $RUN_ID: the digest links to something the platform did not fetch, so it was not posted; see $RUN_DIR/check-digest.txt" >&2
    cat "$RUN_DIR/check-digest.txt" >&2
    exit 1
  fi
  printf '%s\n' "$SUMMARY"
  OUTCOME=done
  exit 0
fi

if [[ $CONTRACT == issues ]]; then
  # The stop hook gave the agent its chances; this is the check that decides. Nothing is filed from an answer with
  # problems. The agent's text is untrusted input to whoever reads the new issues, as any issue body is.
  printf '%s\n' "$SUMMARY" > "$RUN_DIR/proposals.md"
  if ! (cd "$ROOT" && node_modules/.bin/tsx platform/proposals/proposals.ts check "$RUN_DIR/proposals.md" 2>"$RUN_DIR/check-proposals.txt"); then
    echo "run $RUN_ID: the proposals have problems, so nothing was filed; see $RUN_DIR/check-proposals.txt" >&2
    cat "$RUN_DIR/check-proposals.txt" >&2
    exit 1
  fi
  PROPOSALS=$(cd "$ROOT" && node_modules/.bin/tsx platform/proposals/proposals.ts json "$RUN_DIR/proposals.md")
  PROPOSAL_COUNT=$(jq length <<<"$PROPOSALS")
  FILED=0
  # A replay writes nothing to GitHub: it stops at the file.
  if [[ -n $REPLAY ]]; then
    jq --argjson proposals "$PROPOSAL_COUNT" '. + {proposals: $proposals, proposals_filed: 0}' "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" \
      && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
    echo "$RUN_DIR/proposals.md"
    OUTCOME=done
    exit 0
  fi
  if [[ $PROPOSAL_COUNT -eq 0 ]]; then
    echo "No proposals."
  else
    # Pull requests are in this listing too; they are not issues.
    OPEN_TITLES=$(gh api --paginate "repos/$REPO/issues?state=open&per_page=100" --jq '.[] | select(has("pull_request") | not) | .title' \
      | jq -R . | jq -s .)
    while IFS= read -r PROPOSAL; do
      PROPOSAL_TITLE=$(jq -r .title <<<"$PROPOSAL")
      if [[ $(jq --arg title "$PROPOSAL_TITLE" 'index($title) != null' <<<"$OPEN_TITLES") == true ]]; then
        echo "skipped (already open): $PROPOSAL_TITLE"
        continue
      fi
      # Title and body go to gh as JSON on stdin, never on its command line. The label is factory:proposed and
      # nothing here adds factory:ready: a person decides what the factory works on.
      jq --arg factory "$FACTORY" --arg agent "$ROLE" --arg run "$RUN_ID" --arg issue "$ISSUE_URL" \
        '{title, labels: ["factory:proposed"], body: (.body + "\n\n---\n\nProposed by the `" + $factory + "` factory'"'"'s `" + $agent + "` agent, run `" + $run + "`, started from " + $issue + ".\n\nAdd `factory:ready` to queue this for the factory.")}' \
        <<<"$PROPOSAL" | gh api "repos/$REPO/issues" --input - --jq .html_url
      FILED=$((FILED + 1))
    done < <(jq -c '.[]' <<<"$PROPOSALS")
  fi
  jq --argjson proposals "$PROPOSAL_COUNT" --argjson filed "$FILED" '. + {proposals: $proposals, proposals_filed: $filed}' "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" \
    && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
  OUTCOME=done
  exit 0
fi

# Posted as a comment, never as a review: the factory never approves (TL-10).
if [[ $CONTRACT == review ]]; then
  # The stop hook gave the agent its chances; this is the check that decides. A
  # review whose findings do not each cite a standing rule is not posted (TL-9).
  printf '%s\n' "$SUMMARY" > "$RUN_DIR/review.md"
  if ! CITATIONS=$(cd "$ROOT" && node_modules/.bin/tsx platform/standards/standards.ts check-review "$RUN_DIR/review.md" 2>"$RUN_DIR/check-review.txt"); then
    echo "run $RUN_ID: the review's findings do not each cite a standing rule, so it was not posted; see $RUN_DIR/check-review.txt" >&2
    exit 1
  fi
  # check-review prints "<findings> findings, <cited> citing a rule, <blocking> blocking".
  FINDINGS=${CITATIONS%% *}
  BLOCKING=${CITATIONS##* citing a rule, }
  BLOCKING=${BLOCKING%% *}
  # The reviewed commit is reviewed_sha, not head_sha: rework compares the merged
  # head with the commit the implementer handed off.
  jq --arg pr "$PR_URL" --arg reviewed_sha "$PR_HEAD" --arg findings "$FINDINGS" --arg blocking "$BLOCKING" \
    '. + {pr: $pr, reviewed_sha: $reviewed_sha, review_findings: ($findings | if . == "" then null else tonumber end), blocking_findings: ($blocking | if test("^[0-9]+$") then tonumber else null end)}' \
    "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
  if [[ -n $REPLAY ]]; then
    OUTCOME=done
    echo "$RUN_DIR/review.md"
    exit 0
  fi
  REVIEW_BODY="$SUMMARY

---

Reviewed unattended at \`$PR_HEAD\` by the factory's $ROLE agent, which saw only the spec and this diff. A human decides whether to merge.

$(jq -r '"| Run | `\(.run_id)` |\n| --- | --- |\n| Model | \(.model_id) |\n| Turns | \(.num_turns) |\n| Agent time | \(.duration_ms / 1000 | floor)s |\n| Cost | $\(.cost_usd * 100 | round / 100) |"' "$RUN_DIR/run.json")"
  gh pr comment "$PR_URL" --body-file - <<<"$REVIEW_BODY" >/dev/null
  OUTCOME=done
  echo "$PR_URL"
  # Blocking findings: the queue sends the issue back to implement (TL-7), told the count on line 2.
  if [[ $BLOCKING =~ ^[0-9]+$ && $BLOCKING -gt 0 ]]; then
    echo "$BLOCKING"
    exit 5
  fi
  exit 0
fi

# The stop hook gave a meta agent its chances; this is the check that decides. A change that reaches outside the
# target factory, or into what grades it, opens no pull request (TL-22). --no-renames lists both sides of a move.
if [[ $CONTRACT == meta ]] && ! repo_git diff --cached --name-only --no-renames \
    | (cd "$ROOT" && node_modules/.bin/tsx platform/meta/meta.ts scope "$RUN_DIR/brief.json") > "$RUN_DIR/check-scope.txt"; then
  echo "run $RUN_ID: the change reaches outside its scope, $(jq -r '.scope.allowed | join(", ")' "$RUN_DIR/brief.json"), so no pull request; see $RUN_DIR/check-scope.txt" >&2
  cat "$RUN_DIR/check-scope.txt" >&2
  exit 1
fi

if [[ $(jq -r '.checks_passed' "$RUN_DIR/run.json") != true || $CHANGED -eq 0 || $WORKFLOWS_CHANGED -ne 0 ]]; then
  echo "run $RUN_ID: no pull request (agent exit $STATUS, result $(jq -r '.result_subtype' "$RUN_DIR/run.json"), checks passed $(jq -r '.checks_passed' "$RUN_DIR/run.json"), $CHANGED files changed, $WORKFLOWS_CHANGED under .github); see $RUN_DIR" >&2
  exit 1
fi

# A replay stops here, with the outcome the run would have had, and publishes nothing.
if [[ -n $REPLAY ]]; then
  echo "$RUN_DIR/changes.patch"
  if [[ -n $(jq -r '.description_problems[]' "$RUN_DIR/run.json") ]]; then
    OUTCOME=needs_human
    exit 4
  fi
  OUTCOME=done
  exit 0
fi

# A meta agent's PR states the metric it targets and the expected direction in its title and its footer, written
# here from the brief rather than trusted to the agent (TL-22).
PR_TITLE=$TITLE
META_ROWS=
if [[ $CONTRACT == meta ]]; then
  PR_TITLE=$(jq -r .title "$RUN_DIR/brief.json")
  META_ROWS="
$(jq -r '"| Targets | \(.target) |\n| Expected direction | \(.direction): \(if .direction == "up" then "higher" else "lower" end) is better |\n| Scope | \(.scope.allowed | map("`\(.)`") | join(", "))\(if .scope.denied == [] then "" else ", except " + (.scope.denied | map("`\(.path)`") | join(", ")) end) |"' "$RUN_DIR/brief.json")"
fi

# Built before the push, so a failure here cannot leave a branch without a PR.
PR_BODY="${SUMMARY:-The agent left no summary.}

---

Opened unattended by \`scripts/run-issue.sh\` in [factory-platform](https://github.com/JakobKrzyston/factory-platform). A human reviews and merges.

$(jq -r --arg contract "$CONTRACT" '"| Run | `\(.run_id)` |\n| --- | --- |\n| Model | \(.model_id) |\n| Tools | \(.tools | join(", ")) (file tools limited to the clone, Bash sandboxed) |\n| Checks | \(if .checks == [] then "none defined" else (.checks | map(.name) | join(", ")) + " passed" end); \(.gate_failures) of \(.gate_attempts) attempts to finish refused |\n| Time limit | \(.time_limit_seconds)s |\n| Turns | \(.num_turns) |\n| Agent time | \(.duration_ms / 1000 | floor)s |\n| Cost | $\(.cost_usd * 100 | round / 100) |\n| Verification | \(.verification | if $contract == "meta" then "none: the benchmark gate (TL-23) compares the factory before and after this change" elif . == null then "none: the issue has no spec comment" elif has("problems") then "none: the spec has no valid Verification section" elif has("none") then "none: \(.none | gsub("\n"; " ") | gsub("\\|"; "\\|"))" else "``\(.command | gsub("\n"; " ") | gsub("\\|"; "\\|"))``: failed on the base (exit \(.base_exit)), passes on this change" end) |"' "$RUN_DIR/run.json")$META_ROWS

Closes #$NUMBER"

# A human may close the issue while the agent works; a PR that says "Closes #N"
# would then reopen nothing and only add noise.
if [[ $(gh issue view "$ISSUE_URL" --json state --jq .state) != OPEN ]]; then
  echo "run $RUN_ID: #$NUMBER was closed during the run, so no pull request; see $RUN_DIR" >&2
  exit 1
fi

repo_git add -A
repo_git commit --quiet -m "Resolve #$NUMBER: $PR_TITLE"
if [[ $CONTINUING == true ]]; then
  # Onto the PR's own branch, never forced; its draft or ready state stays as a person left it.
  repo_git push --quiet origin "$BRANCH"
  printf '%s\n' "$PR_BODY" > "$RUN_DIR/pr-body.md"
  gh pr edit "$PR_URL" --repo "$REPO" --body-file "$RUN_DIR/pr-body.md" >/dev/null
  jq --arg pr "$PR_URL" --arg head_sha "$(repo_git rev-parse HEAD)" '. + {pr: $pr, head_sha: $head_sha, continued: true}' \
    "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
else
  repo_git push --quiet -u origin "$BRANCH"

  PR_URL=$(gh pr create --repo "$REPO" --draft --base "$BASE" --head "$BRANCH" \
    --title "$PR_TITLE" --body "$PR_BODY")
  # head_sha is what the run handed off; rework compares the merged PR against it.
  jq --arg pr "$PR_URL" --arg head_sha "$(repo_git rev-parse HEAD)" '. + {pr: $pr, head_sha: $head_sha}' \
    "$RUN_DIR/run.json" > "$RUN_DIR/run.json.tmp" && mv "$RUN_DIR/run.json.tmp" "$RUN_DIR/run.json"
fi
echo "$PR_URL"
# The stop hook refuses an incomplete description, so this is the fallback for a run whose hook gave up blocking.
# It is read only after the push: deciding the issue's label must not be able to lose the work. The PR stays
# open so a person can fill in what is missing rather than pay for a rerun.
DESCRIPTION_PROBLEMS=$(jq -r '.description_problems[]' "$RUN_DIR/run.json")
if [[ -n $DESCRIPTION_PROBLEMS ]]; then
  echo "run $RUN_ID: the pull request's description is incomplete; see $RUN_DIR" >&2
  printf '%s\n' "$DESCRIPTION_PROBLEMS"
  OUTCOME=needs_human
  exit 4
fi
OUTCOME=done
