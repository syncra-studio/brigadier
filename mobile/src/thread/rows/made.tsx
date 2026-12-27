// The pictures a finished turn made, under its answer, after the desktop's components/thread/made.tsx.
import { type Result, underAnswer } from "../../../../app/shared/session/made";
import { InlineImage, InlineImages, ReplyImages } from "../../powers/View";

/** `keep`: its turn. */
export function MadePictures({ keep, results }: { keep: string; results?: Result[] }) {
  const pictures = underAnswer(results);
  const [first] = pictures;
  if (!first) return null;
  return <ReplyImages keep={`${keep}:made`}>{pictures.length > 1 ? <InlineImages pictures={pictures} /> : <InlineImage src={first.src} alt={first.alt ?? ""} fallback={null} />}</ReplyImages>;
}
