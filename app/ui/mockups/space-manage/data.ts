// Mockup only: the space-manage drawings' spaces, as the app keeps them today (a name, an icon, a tint) and with what
// these drawings propose on top: an icon from our own set or an image of your own, light or dark, and an intensity.
// The lists and chats are the space-shape drawings' (./space-shape/data.ts). Not the app.
import { project } from "../space-shape/data";

/** `emoji:<it>` and null as today; proposed: `glyph:<name>` (our icon set) and `image:<file>` (your own). */
export type Look = { id: string; name: string; icon: string | null; colour: number };
/** Proposed, per space: how it's drawn. "auto" follows the Mac. */
export type Appearance = "auto" | "light" | "dark";

export const DEFAULT: Look = { id: "main", name: "Default", icon: "emoji:🏠", colour: 6 };
export const WORK: Look = { id: "work", name: "Work", icon: "emoji:💼", colour: 8 };
export const PERSONAL: Look = { id: "personal", name: "Personal", icon: "emoji:🌿", colour: 5 };
/** Work wearing an image of its own, for the drawings of the icon in place. */
export const WORK_IMAGE: Look = { ...WORK, icon: "image:logo.png" };
/** Being made: no name yet, the next free tint. */
export const FRESH: Look = { id: "new", name: "", icon: null, colour: 9 };
/** The same, filled in: a name, one of our icons, Sky. */
export const RESEARCH: Look = { id: "new", name: "Research", icon: "glyph:Lightbulb", colour: 4 };

export const SPACES = [DEFAULT, WORK, PERSONAL];

/** What each space holds, for the Projects rows. */
export const PROJECTS_IN: Record<string, string[]> = { main: ["mobile", "docs", "dotfiles"], work: ["brigadier", "website", "relay"], personal: [] };
/** Where each project is now, for Create's Projects list. */
export const WHERE = Object.entries(PROJECTS_IN).flatMap(([space, ids]) => ids.map((id) => ({ project: project(id), from: SPACES.find((each) => each.id === space)!.name })));
/** Picked to start in Research. */
export const PICKED = ["docs", "website"];
