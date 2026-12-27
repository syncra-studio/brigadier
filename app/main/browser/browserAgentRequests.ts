// What `brigadier browser request` and `save-pdf` answer. A request's headers and body come from the debugger, heard only
// while an agent holds the tab, kept in memory and forgotten when it lets go, and always masked (browserMask.ts).
import type { WebContents } from "electron";

import { activityOf, requestAt, type Sent } from "./browserAgentActivity";
import { passwordShows, scrubbed, sweptAndScrubbed } from "./browserAgentSecrets";
import { maskBody, maskHeaders } from "./browserMask";
import { shownUrl } from "./browserShownUrl";

type Headers = Record<string, string>;
type Seen = { method: string; url: string; started: number; sent: Headers; body?: string; hasBody?: boolean; answered?: Headers; mime?: string };

export type LookCall =
  | { call: "events"; guest: number; since: number; kinds: string[]; types?: string[] }
  | { call: "request"; guest: number; id: number }
  | { call: "pdf"; guest: number };

/** The requests kept for a tab, what Chromium keeps of their answers, and the most of a body the agent gets. */
const KEPT = 200;
const BUFFERS = { maxTotalBufferSize: 10_000_000, maxResourceBufferSize: 2_000_000, maxPostDataSize: 64_000 };
const BODY_MOST = 10_000;
const PDF_MOST = 20_000_000;

const seen = new Map<number, Map<string, Seen>>();
const heard = new WeakSet<WebContents>();
const plain = (url: string) => url.split("#")[0]!;

/** The debugger just came on: requests from now on are kept, the last ones. */
export async function hearRequests(guest: WebContents): Promise<void> {
  seen.set(guest.id, new Map());
  if (!heard.has(guest)) {
    heard.add(guest);
    guest.debugger.on("message", (_event, method, params, session) => {
      const kept = seen.get(guest.id);
      if (kept && !session && method.startsWith("Network.")) hear(kept, method, params);
    });
    guest.debugger.on("detach", () => seen.delete(guest.id));
    guest.once("destroyed", () => seen.delete(guest.id));
  }
  await guest.debugger.sendCommand("Network.enable", BUFFERS).catch(() => {});
}

/** The agent let go of a tab whose debugger stays, for the phone. */
export async function forgetRequests(guest: WebContents): Promise<void> {
  seen.delete(guest.id);
  await guest.debugger.sendCommand("Network.disable").catch(() => {});
}

/** The ExtraInfo events have the headers as they went, cookies too, and may come before the one they add to. */
function hear(kept: Map<string, Seen>, method: string, params: Record<string, any>): void {
  const id = String(params.requestId);
  if (method === "Network.requestWillBeSent") {
    const { request } = params, before = kept.get(id);
    kept.set(id, { method: request.method, url: request.url, started: before?.started || params.wallTime * 1000, sent: before?.sent ?? request.headers, body: request.postData, hasBody: request.hasPostData, answered: before?.answered });
    for (const [oldest] of kept) if (kept.size > KEPT) kept.delete(oldest);
  } else if (method === "Network.requestWillBeSentExtraInfo") {
    const before = kept.get(id);
    kept.set(id, { ...(before ?? { method: "", url: "", started: 0 }), sent: params.headers });
  } else if (method === "Network.responseReceivedExtraInfo") {
    const before = kept.get(id);
    if (before) before.answered = params.headers;
  } else if (method === "Network.responseReceived") {
    const before = kept.get(id);
    if (!before) return;
    before.mime = params.response.mimeType;
    if (!params.hasExtraInfo || !before.answered) before.answered = params.response.headers;
  }
}

/** The kept request a line of `events` tells of: Chromium numbers the two apart, so by what was asked and when. */
function keptOf(guest: number, sent: Sent): [string, Seen] | undefined {
  const near = ([, each]: [string, Seen]) => Math.abs(each.started - sent.started);
  return [...(seen.get(guest) ?? [])]
    .filter((entry) => entry[1].method === sent.method && plain(entry[1].url) === plain(sent.url) && near(entry) < 5000)
    .toSorted((a, b) => near(a) - near(b))[0];
}

const cut = (text: string) => (text.length > BODY_MOST ? `${text.slice(0, BODY_MOST)}\n(Cut: the first ${BODY_MOST} characters.)` : text);
const headerOf = (headers: Headers | undefined, name: string) => Object.entries(headers ?? {}).find(([each]) => each.toLowerCase() === name)?.[1] ?? "";

async function requestOf(guest: WebContents, id: number): Promise<unknown> {
  const line = requestAt(guest.id, id);
  if (!line) return { error: `There is no request ${id} in this tab now: \`brigadier browser events\` numbers them, as #${id}.` };
  const found = keptOf(guest.id, line.sent);
  if (!found) return { text: `${line.text}\n\n(Its headers and body weren't kept: only the last ${KEPT} requests of the page itself are, sent while you hold the tab. \`brigadier browser navigate --go reload\` asks for the page's again.)` };
  const [requestId, { url, sent, body, hasBody, answered, mime = "" }] = found;
  // Known values go before a body is taken apart and again after: written in JSON they may read otherwise.
  const shown = (text: string, form = false) => cut(maskBody(scrubbed(guest.id, text), form));
  const parts = [line.text, shownUrl(url, false), "", "Sent headers:", ...maskHeaders(sent)];
  if (body) parts.push("", "Sent:", shown(body, /urlencoded/i.test(headerOf(sent, "content-type"))));
  else if (hasBody) parts.push("", "Sent: (a file, or more than is kept)");
  if (answered) parts.push("", "Answer's headers:", ...maskHeaders(answered));
  if (!line.sent.failed || answered) {
    const answer = await guest.debugger.sendCommand("Network.getResponseBody", { requestId }).catch(() => null) as { body: string; base64Encoded: boolean } | null;
    parts.push("", answer === null ? "Answer: (none kept: it had none, was over 2 MB, or its page is gone)"
      : answer.base64Encoded ? `Answer: (not text: ${mime || "no type"}, ${Buffer.byteLength(answer.body, "base64")} bytes)`
        : answer.body ? `Answer:\n${shown(answer.body, /urlencoded/i.test(mime))}` : "Answer: (empty)");
  }
  return { text: parts.join("\n") };
}

export async function look(guest: WebContents, call: LookCall): Promise<unknown> {
  if (call.call === "events") return sweptAndScrubbed(guest, () => activityOf(guest.id, call.since, call.kinds, call.types));
  if (call.call === "request") return sweptAndScrubbed(guest, () => requestOf(guest, call.id));
  // A picture has password fields painted out; a PDF has nothing to paint on.
  if (await passwordShows(guest)) return { error: "A password or card field on this page is filled, or a frame in it can't be checked for one, so it isn't saved as a PDF. `screenshot --full` hides those fields." };
  const pdf = await guest.printToPDF({ printBackground: true });
  if (pdf.length > PDF_MOST) return { error: `This page's PDF is ${Math.round(pdf.length / 1_000_000)} MB, more than the ${PDF_MOST / 1_000_000} MB a call gives.` };
  return { pdf: pdf.toString("base64"), url: guest.getURL() };
}
