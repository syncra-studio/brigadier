// Hosted files use the same unified diff as Changes, with the host's pending review and Viewed marks.
import { Skeleton, Spinning } from "../Loader";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { CommentRange } from "../../../app/shared/chips";
import type { PrFiles as Files } from "../../../app/shared/pull-requests";
import { failure } from "../../../app/shared/session/run";
import { signed } from "../act/act";
import { forMac } from "../compose/state";
import { Card, group } from "../sheets/group";
import { Line, st } from "../sheets/Sheet";
import { CodeBlock } from "../thread/Code";
import { ErrorLine } from "../thread/rows/parts";
import { Diff } from "./Diff";
import { Action, Field } from "./parts";

type File = Files["files"][number];
export function PrFiles({ id, target, head, tick = 0, onChanged, toAgent = false }: { id: string; target: string; toAgent?: boolean; head?: string; tick?: number; onChanged?: () => void }) {
  const { run } = forMac();
  const [files, setFiles] = useState<Files | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    // Run view and files in parallel; if files needs the kept head from a first-ever view, retry files once.
    void Promise.all([run(["host", id, "view", target]), run(["host", id, "files", target])]).then(async ([viewedRes, filesRes]) => {
      if (!live) return;
      let got = filesRes;
      if (!got.ok && viewedRes.ok) {
        got = await run(["host", id, "files", target]);
        if (!live) return;
      }
      if (!got.ok) return setError(failure(got));
      setFiles(got.files);
      setFile((now) => (now ? got.files.files.find((f: File) => f.path === now.path) ?? null : null));
    });
    return () => void (live = false);
  }, [id, target, head, tick, version]);
  const viewed = async (f: File) => {
    const was = f.viewed;
    const next: File["viewed"] = was === "viewed" ? "unviewed" : "viewed";
    const patch = (state: File["viewed"]) => {
      setFiles((cur) => (cur ? { ...cur, files: cur.files.map((each) => (each.path === f.path ? { ...each, viewed: state } : each)) } : cur));
      setFile((cur) => (cur && cur.path === f.path ? { ...cur, viewed: state } : cur));
    };
    patch(next);
    setBusy(true);
    setError(null);
    const r = await signed(["host", id, next === "viewed" ? "viewed" : "unviewed", target, f.path]);
    setBusy(false);
    if (!r.ok) {
      patch(was);
      setError(failure(r));
    }
  };
  return <View style={{ gap: 12 }}>
    <ErrorLine error={error} xs />
    <Action title="Refresh files" disabled={busy} onPress={() => setVersion((n) => n + 1)} />
    {!files && !error ? <Skeleton /> : null}
    {file ? <>
      <Action title="All files" onPress={() => setFile(null)} />
      <Text style={st.heading}>{file.path} · +{file.insertions} −{file.deletions}</Text>
      <Action title={file.viewed === "viewed" ? "Mark unviewed" : "Mark viewed"} disabled={busy} onPress={() => void viewed(file)} />
      <HostedDiff key={`${target}:${files?.head}:${file.path}`} id={id} target={target} file={file} onChanged={onChanged} toAgent={toAgent} />
    </> : <>
      <Field label="Find a file" value={filter} onChange={setFilter} />
      <Card>{files?.files.filter((f) => f.path.toLowerCase().includes(filter.toLowerCase())).map((f) => <Line key={f.path} onPress={() => setFile(f)} end={<Text style={st.muted}>{f.viewed === "viewed" ? "Viewed · " : ""}+{f.insertions} −{f.deletions}</Text>}><Text style={st.lineText}>{f.path}</Text></Line>)}</Card>
      {files?.files.length === 0 ? <Text style={group.empty}>No changed files.</Text> : null}
      {files && files.total > files.files.length ? <Text style={st.muted}>The host returned {files.files.length} of {files.total} changed files.</Text> : null}
    </>}
  </View>;
}

function HostedDiff({ id, target, file, onChanged, toAgent }: { id: string; target: string; toAgent: boolean; file: File; onChanged?: () => void }) {
  const { run } = forMac();
  const [sides, setSides] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!file.patch || file.binary) return;
    let live = true;
    void run(["host", id, "sides", target, file.path]).then((r) => live && (r.ok ? setSides(r.sides) : setError(failure(r))));
    return () => void (live = false);
  }, [id, target, file.path]);
  const comment = async (range: CommentRange, text: string) => {
    const start = Math.min(range.start, range.end), end = Math.max(range.start, range.end);
    const r = await signed(["host", id, "pending", target, file.path, String(end), range.side === "additions" ? "RIGHT" : "LEFT", ...(start === end ? [] : [String(start)]), "--text", text]);
    if (!r.ok) return failure(r);
    onChanged?.();
    return null;
  };
  if (file.binary || !file.patch) return <Text style={st.muted}>{file.binary ? "Binary file" : "The host did not return a patch for this file."}</Text>;
  if (sides) return <Diff id={id} path={file.path} {...sides} hunks={file.patch.split("\n").filter((line) => line.startsWith("@@ ")).map((header, i) => ({ id: String(i), header }))} onComment={toAgent ? undefined : comment} />;
  // If the full sides cannot be read, the original host patch still shows the changed lines.
  if (error) return <><ErrorLine error={error} xs /><CodeBlock code={file.patch} language="diff" keep={`${target}:${file.path}`} live={false} /></>;
  return <Spinning words="Reading diff…" />;
}
