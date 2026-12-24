import { useMemo, useSyncExternalStore } from "react";

import { ResultLine } from "../components/thread/made";
import { threadSource } from "../daemon";
import { FIRST_RESULTS, MADE_WORDS, resultKey, resultsOf } from "../../../shared/session/made";
import { plural } from "../../../shared/words";
import { CardSection } from "./card";
import { Rows } from "./source/rows";

/** What the chat's turns made, the newest first, as each answer lists its own; none while there's nothing. */
export function ResultsCard({ owner }: { owner: string }) {
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  const turns = session?.id === owner ? session.turns : undefined;
  const results = useMemo(() => resultsOf(turns ?? []), [turns]);
  if (!results.length) return null;
  return (
    <CardSection title={MADE_WORDS.results} fold="results" count={results.length} foldedSummary={plural(results.length, "result")}>
      <Rows items={results} fold={FIRST_RESULTS}>
        {(result) => <ResultLine key={resultKey(result)} owner={owner} result={result} />}
      </Rows>
    </CardSection>
  );
}
