// Mockup B, "Blank page": no empty state at all; the main area is already a fresh note, its emoji and an Untitled
// heading waiting, and typing there makes the first note. The sidebar says where it will show.
import { useState } from "react";

import "../../src/note/page.css";
import { Badge, PROJECTS } from "../notes/fake";
import { ALL, type Empty, showEmpty } from "./empty";

function Blank({ project, add }: Empty) {
  const [title, setTitle] = useState("");
  const into = project === ALL ? PROJECTS[0]!.id : project;
  return (
    <div className="note-tab">
      <div className="note-scroll">
        <div className="note-column pt-16">
          <input
            autoFocus
            aria-label="Title"
            placeholder="Untitled"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && title.trim() && add(into, title.trim(), "")}
            className="w-full bg-transparent text-3xl font-bold text-foreground outline-none placeholder:text-faint-foreground"
          />
          <p className="mt-3 text-base text-faint-foreground">Start writing. Your first note saves itself as you type.</p>
          <p className="mt-8 flex items-center gap-1.5 text-sm text-quiet-foreground">
            Saves in <Badge project={into} /> {into}
            {title.trim() && <span className="ms-auto text-faint-foreground">Press Return to keep going</span>}
          </p>
        </div>
      </div>
    </div>
  );
}

showEmpty((empty) => ({
  list: <p className="px-2 py-1 text-sm text-quiet-foreground">Your notes will show up here as you write them.</p>,
  main: <Blank {...empty} />,
}));
