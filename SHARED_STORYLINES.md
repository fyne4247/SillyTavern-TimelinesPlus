# Shared storylines in TimelinesPlus

**Status** — Proposed implementation plan for the owner's fork, based on `master` at `c200047`. This document covers discovery, display and navigation. No live library migration is required.

## Experience

Open any conversation and see the other ways its story continues. A split belongs to the last shared message. Each continuation gets equal standing, regardless of which file was created first. Opening another continuation changes the current marker and the default action target. It should leave the same story structure visible.

A user may save 100 messages as a CrushOn memory and load them into a new storyline. The new file can have a different title, conversation ID, greeting and timestamps. Those copied messages count as shared history.

### Example with different message numbers

Assume B starts directly with copied history. Numbers below start at 1 and refer to each file's actual messages.

```text
A 1–100
   │
A 101–200  =  B 1–100  =  C 1–100
   ├── A 201–300
   └── B 101–150  =  C 101–150
          ├── B 151 onward
          └── C 151 onward
```

At the first split show two different next replies, with filenames and short previews. B and C share one continuation until their next split. The shared-message picker still lists A, B and C individually. Choosing B on A's message 200 opens B's message 100. Choosing B's next reply opens B's message 101. Never invent B's participation in A's first 100 messages. A separate greeting in B shifts its numbers by one.

## Matching rules

- Search within the same ST profile and character card. Use the card identity, since display names can repeat. Leave group chat behavior unchanged.
- Infer a relationship from **at least five consecutive matching messages** anywhere in both files. This is the starting threshold. Five scattered replies do not qualify. A saved relationship remains valid even when the files are shorter.
- Exclude greetings from the count. Recognize explicit greeting metadata and the initial unmarked character greeting in older chats. Keep an explicitly marked opening memory eligible. Preserve greetings for display and retain the original position of every row.
- Compare active text and speaker. Normalize line endings and surrounding whitespace. Preserve case, punctuation and internal spacing. Ignore exported names, dates, source IDs and visibility flags as required equality checks. A hidden user or character message can still match. Distinguish actual system events from hidden dialogue. Empty or unclassifiable rows break a run. Never stitch a match across skipped rows.
- Count copied memory messages exactly like ordinary dialogue. Use source IDs, surrounding text and timestamps to distinguish repeated occurrences when available. Inactive swipes remain accessible on their own files and do not establish a match on their own.
- Extend each verified match in both directions. Split at the final matching message before different continuations. If one chat ends there, display its endpoint. If the same files meet again later, preserve the intervening differences. Show later shared stretches as cross-links when merging them would imply a false common path.
- Keep every existing parent, branch and checkpoint relationship. Follow valid same-card references in either direction for discovery. Distinguish saved links from inferred overlaps in the UI. A navigation link can lead to a chat with a different parent. Flag a missing destination separately. Never guess a split from a saved link alone.
- Show identical files on one visual path with separate names and settings. For ambiguous repeated passages, show candidate locations and let the reader compare them. Do not silently choose the first occurrence or merge incompatible paths.

## Boundaries

Discovery is read-only. Never write inferred links to `main_chat`, `extra.branches` or `bookmark_link`. Never rename, deduplicate, repair or save chats while indexing. Leave lorebooks, MemoryBooks, swipes, source exports and ChatFolders nesting untouched. Explicit Open, Fork, Edit and Checkpoint actions continue to use ST's normal behavior. Selecting a branch in the picker alone performs no action.

TimelinesPlus works independently of CrushOn Sync and Exporter Plus. Support older imports without their metadata. Keep the first index in memory, scoped to the current profile and card. No external services, persistent transcript cache, private logs or real chat fixtures. A future shared library could provide matching primitives, but a visual overlap must never authorize synchronization or replacement of a file.

## Implementation phases

Each phase ends with a review of the stated checks. Record the results and resolve blocking findings before moving on. This plan grants no permission to install, publish or change live data.

### 1. Discover related chats

In `tl_model.js`, separate saved-link traversal from content matching. Extend `familyOf`, which currently follows `main_chat` and `bookmark_link`, to include message branch lists and verified overlaps. Resolve filenames with or without the JSONL suffix. Traverse cycles safely. Keep direct evidence separate from membership in the same connected family. If A overlaps B and B overlaps C, A and C need not share a single message.

Build a lookup from windows of five eligible messages to positions in each file. Check actual text and speaker before accepting a candidate. Coalesce adjacent windows into maximal ranges. Group identical runs to avoid drawing a line for every possible file pair. For frequent repeated windows, extend with context, process in bounded batches and retain unresolved alternatives.

**Gate** — Synthetic tests cover four versus five matches, greeting plus four, copied memory with different IDs and timestamps, hidden dialogue, different speakers, unrelated cards, a saved short checkpoint, an inherited sibling link and a cycle. Return the correct offsets for the example above in either direction. Keep the existing three-message independent-chat regression.

### 2. Model shared ranges and forks

Replace the single shared depth assumption in `buildChart` and `layoutChart`. Each displayed range needs the participating filenames and a start and end in **each file**. Use zero-based half-open ranges internally. Convert to one-based labels only for display. Keep a reverse lookup from file and message index to visual location. Review `buildFlow`, search, graph windows and branch navigation for any remaining equal-depth assumptions.

Break ranges wherever a file joins, diverges or stops. Use one visual segment per shared run and one edge per distinct continuation. Preserve unique lead-ins. Where multiple histories join, provide a labelled entry or jump to the shared range. Keep paths in file order and avoid recursive graph traversal. Use stable ordering independent of loading order.

**Gate** — Verify the A/B/C diagram, different greetings, a copied middle section, identical files, one shorter endpoint, two distinct overlaps, repeated dialogue, contradictory ordering and three files linked only transitively. Every displayed message maps back to a real original position. No duplicated continuations or invented common text.

### 3. Navigate from any sibling

In `tl_view.js`, extend the existing message bubble and branch picker. Show where each continuation leads, its local message number, the active file and whether the relationship was saved or inferred. Provide a saved-links-only view for comparison. Keep long lists searchable or scrollable, keyboard accessible and usable in the dock and pop-out.

Replace calls that combine `chosenFile()` with a single `dot.depth` with the selected file's mapped position. Resolve previews, search results, swipes and the current marker from that same file. Preserve “You are here” and label only the chat actually open. Keep file-specific destructive controls scoped to the chosen file.

In `index.js` and `tl_utils.js`, verify the opened file and target message before Open, Fork, Edit or Checkpoint proceeds. If navigation fails or the target changed, stop and refresh. Retain the asynchronous history loader and its no-progress exit. Never run an action on the previously open file after a failed switch.

**Gate** — In a browser fixture, select B at A 200 and verify all four handlers receive B and index 99. Verify the first unique B reply, navigating back, an added greeting, different swipe sets, a failed open and a stale selection. Confirm the current marker, search, keyboard controls, zoom and both panel modes.

### 4. Load incrementally and verify performance

In `index.js`, paint the open chat first. Reuse the bounded file loader. Index arriving files incrementally, batch redraws and preserve the selected location by file and message. Invalidate changed entries on edits, active swipe changes, imports, renames and deletions. Discard obsolete asynchronous results on card changes. Handle same-length edits and unavailable files. Show incomplete coverage until loading finishes.

**Gate** — Extend `tests/timeline-model.test.mjs` and `tests/browser-smoke.mjs`. Run the model suite and browser checks with generated data, including a 2,000-message path, 20 files sharing a long history, many repeated short replies and fast card switching. Record first paint, total build time, memory use and displayed node and edge counts against the current baseline. Verify that 20 copies of a shared passage do not create 190 visible connections. Confirm zero background writes and no cross-card results.

## Next action

Start with the A/B/C fixture and the four-versus-five boundary in the model suite. Preserve the existing saved-link tests. Implement range discovery before changing the chart. Use synthetic data until the owner authorizes a separate live trial. The fresh CrushOn export and unresolved relinking work do not block this design.
