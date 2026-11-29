// The "Review feedback to address" text for an implement run that continues an open factory pull request
// (#90). Selection only: no GitHub or network access, so it is testable on its own. run-issue.sh fetches the
// three REST lists and calls this through tsx.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

type Person = { login: string } | null;

export type Review = { user: Person; author_association: string; body: string | null; submitted_at: string | null; html_url?: string };
export type InlineComment = {
  user: Person;
  author_association: string;
  body: string | null;
  created_at: string;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  html_url?: string;
};
export type Comment = { user: Person; author_association: string; body: string | null; created_at: string; html_url?: string };

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

type Item = { time: string; text: string };

const render = (kind: string, author: string, time: string, body: string, where = ""): Item => ({
  time,
  text: `${author} wrote a ${kind}${where} at ${time}:\n\n${body.trim()}`,
});

/**
 * The newest comment by the App with a `## Findings` section (whatever its age), then every trusted review
 * summary, inline comment and conversation comment written after the head commit, oldest first.
 */
export function feedback(
  reviews: Review[],
  inlineComments: InlineComment[],
  comments: Comment[],
  headCommittedAt: string,
  appLogin: string,
): string {
  const cutoff = Date.parse(headCommittedAt);
  const after = (time: string | null) => time !== null && Date.parse(time) > cutoff;
  const trusted = (c: { user: Person; author_association: string; body: string | null }) =>
    TRUSTED.has(c.author_association) && (c.body ?? "").trim() !== "";
  const items: Item[] = [];

  const appReviews = comments
    .filter((c) => appLogin !== "" && c.user?.login === appLogin && /^##\s+Findings\b/m.test(c.body ?? ""))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const appReview = appReviews[appReviews.length - 1];
  if (appReview) items.push(render("review", appReview.user?.login ?? appLogin, appReview.created_at, appReview.body ?? ""));

  for (const r of reviews) {
    if (trusted(r) && after(r.submitted_at)) {
      items.push(render("review summary", r.user?.login ?? "unknown", r.submitted_at as string, r.body ?? ""));
    }
  }
  for (const c of inlineComments) {
    if (trusted(c) && after(c.created_at)) {
      const line = c.line ?? c.original_line;
      const where = ` on ${c.path ?? "an unknown file"}${line ? `:${line}` : ""}`;
      items.push(render("review comment", c.user?.login ?? "unknown", c.created_at, c.body ?? "", where));
    }
  }
  for (const c of comments) {
    if (trusted(c) && after(c.created_at) && c !== appReview) {
      items.push(render("comment", c.user?.login ?? "unknown", c.created_at, c.body ?? ""));
    }
  }

  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => Date.parse(a.item.time) - Date.parse(b.item.time) || a.i - b.i)
    .map(({ item }) => item.text)
    .join("\n\n---\n\n");
}

// run-issue.sh: feedback.ts <reviews.json> <inline.json> <comments.json> <head committed at> <app login>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [reviews, inline, comments, headCommittedAt, appLogin] = process.argv.slice(2);
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  process.stdout.write(feedback(read(reviews), read(inline), read(comments), headCommittedAt, appLogin ?? ""));
}
