import { draftState } from "../../../shared/session/draft";
import { uncertain } from "./uncertain";

export { type Given, HOME_DRAFT } from "../../../shared/session/draft";

/** This window's drafts (app/shared/session/draft.ts); one New Window made (?space) starts Home empty. */
export const drafts = draftState(uncertain, new URLSearchParams(location.search).has("space"));
export const { draftOf, onDraft, revOf, givenRefused, givenError, onGiven, resyncDraft, takeBack, keepDraft, flushDraft, moveDraft, oldProject, loadDraft } = drafts;
// The chip store's, set by it: imported here, it would reach the tab store, which reads HOME_DRAFT as it loads.
export const { onChipsBack } = uncertain;
