import { ask } from "../daemon";
import { draftKey, newSession } from "../home/start";
import { daemonRun } from "../session/composer";
import { HOME_DRAFT, loadDraft } from "../session/draft";
import { putBack } from "../session/side";
import type { PrRow } from "./route";

const ASK = "Review this pull request.";

/** The row menu's Review [D161 D174]: a new chat in the project of the PR's repository [D198], the ask and the PR's link in its composer, nothing sent. */
export function openReview(row: PrRow): void {
  const repo = row.ref.split("#")[0]!.split("/").slice(1).join("/");
  ask({ op: "run", args: ["host", "@", "project", repo] }, (reply) => {
    const project = reply.ok ? ((reply.project as string | null) ?? null) : null;
    void loadDraft(daemonRun, draftKey({ project })).finally(() => {
      newSession(project);
      putBack(HOME_DRAFT, `${ASK} ${row.url}`, true);
    });
  });
}
