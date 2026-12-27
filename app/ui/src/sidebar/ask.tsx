// A waiting chat's ask on its row's card, read whole: the question with its choices, or the command with its reason.
import { CodeSpans } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { approvalSubject, askWords, type RowAsk } from "../../../shared/cards";

const either = new Intl.ListFormat("en", { type: "disjunction" });
/** "Start empty" inside a sentence; a label with another capital (a name, an acronym) stays as written. */
const midway = (label: string) => (/^\p{Lu}\p{Ll}* \P{Lu}*$/u.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label);

function wordsOf({ question, approval }: RowAsk): { text: string; note?: string | null; exact?: boolean } | null {
  if (question) return { text: question.text, note: either.format(question.options.map((label, at) => (at ? midway(label) : label))) };
  if (!approval) return null;
  const { title } = askWords(approval);
  const text = approvalSubject(approval) ?? title;
  const said = approval.reason ?? approval.body;
  return { text, note: said === text ? approval.body : said, exact: text === approval.command };
}

export function AskWords({ ask }: { ask: RowAsk }) {
  const words = wordsOf(ask);
  if (!words) return null;
  return (
    <div className="flex flex-col gap-1.5 pb-1">
      <p className={cx("line-clamp-12 whitespace-pre-wrap wrap-anywhere", words.exact && "font-mono text-code")}>
        <CodeSpans exact={Boolean(words.exact)} text={words.text} />
      </p>
      {words.note && <p className="line-clamp-6 text-label text-muted-foreground wrap-anywhere">{words.note}</p>}
    </div>
  );
}
