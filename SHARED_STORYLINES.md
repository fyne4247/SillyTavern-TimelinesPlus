# Shared storylines in TimelinesPlus

**Status** — Implemented on this branch; results are at the end. The plan is for the owner's fork, based on `master` at `c200047`. This document covers discovery, display and navigation. No live library migration is required.

## Experience

Open any conversation and see the other ways its story continues. A split belongs to the last shared message. Each continuation gets equal standing, regardless of which file was created first. Opening another continuation changes the current marker and the default action target. It should leave the same story structure visible.

A user may save 100 messages as a CrushOn memory and load them into a new storyline. The new file can have a different title, conversation ID, greeting and timestamps. Those copied messages count as shared history.

### Example with different message numbers

Assume B starts directly with copied history. Numbers below start at 0, matching SillyTavern's message IDs in each file.

```text
A 0–99
   │
A 100–199  =  B 0–99  =  C 0–99
   ├── A 200–299
   └── B 100–149  =  C 100–149
          ├── B 150 onward
          └── C 150 onward
```

At the first split show two different next replies, with filenames and short previews. B and C share one continuation until their next split. The shared-message picker still lists A, B and C individually. Choosing B on A's message 199 opens B's message 99. Choosing B's next reply opens B's message 100. Never invent B's participation in A's first 100 messages. A separate greeting in B shifts its numbers by one.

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

**Gate** — In a browser fixture, select B at A 199 and verify all four handlers receive B and index 99. Verify the first unique B reply, navigating back, an added greeting, different swipe sets, a failed open and a stale selection. Confirm the current marker, search, keyboard controls, zoom and both panel modes.

### 4. Load incrementally and verify performance

In `index.js`, paint the open chat first. Reuse the bounded file loader. Index arriving files incrementally, batch redraws and preserve the selected location by file and message. Invalidate changed entries on edits, active swipe changes, imports, renames and deletions. Discard obsolete asynchronous results on card changes. Handle same-length edits and unavailable files. Show incomplete coverage until loading finishes.

**Gate** — Extend `tests/timeline-model.test.mjs` and `tests/browser-smoke.mjs`. Run the model suite and browser checks with generated data, including a 2,000-message path, 20 files sharing a long history, many repeated short replies and fast card switching. Record first paint, total build time, memory use and displayed node and edge counts against the current baseline. Verify that 20 copies of a shared passage do not create 190 visible connections. Confirm zero background writes and no cross-card results.

## Results (2026-12-13)

Checked by the implementer against generated data. No independent review, and no trial in a real SillyTavern install or library.

### Phase 1 and 2

`node --test tests/timeline-model.test.mjs`: 32 passed, 0 failed. The matcher is in `tl_match.js`; the shared-range chart is in `tl_model.js`.

Choices the plan left open:

- A greeting is an opening character message without `extra.crushon.memory`, or any message marked `extra.greeting`, `extra.crushon.greeting` or `source: character_greeting`.
- A window of five messages that occurs more than eight times in one file does not start a match. Files aligned from their first message are always compared. The status line says when repeats were left unmatched.
- Two files that part and meet again are drawn rejoining only when the last shared stretch runs to the end of one of them, which covers an edited or deleted old message. Each stretch still needs five messages. Other repeat meetings, and any that would create a cycle, are listed as "Same text elsewhere".
- Lane order goes by number of files, then remaining length, then filename. The open chat does not affect it.

### Phase 3

`node tests/browser-smoke.mjs` and `node tests/browser-shared.mjs`: passed in headless Chrome. The second runs `index.js` against stand-ins for SillyTavern, so it does not prove behaviour inside a real install.

- The view has no search box or delete button (it had none before this work), so those checks did not apply.
- `buildTimeline`, `buildFlow` and `graphElements` still assume equal depth. The view does not use them.

### Phase 4

`node --expose-gc tests/perf.mjs <baseline tl_model.mjs>`, baseline `c200047`, one run on the owner's Mac (repeat runs after the rejoin change put the 20-file build between 150 and 220 ms):

| Scenario | Build: baseline → now | Rebuild: baseline → now | Dots / edges (both) |
| --- | --- | --- | --- |
| 2,000-message path | 2 → 9 ms | 1 → 3 ms | 2 / 1 |
| 20 linked files, long shared history | 39 → 149 ms | 8 → 37 ms | 42 / 41 |
| 20 files, repeated short replies | 11 → 65 ms | 6 → 31 ms | 42 / 41 |

Retained heap grew by at most about 6 MB (the baseline figures were noise around zero). In the browser, 20 files of 2,010 messages painted the open chat in 19 ms and finished in 448 ms from a local stand-in server. Twenty copies of a shared passage draw one path. Only the chat list and chat read endpoints were called.

#### Many branches (2026-12-14)

A review found the chart builder slow on families with many branches: every candidate stretch re-scanned every position, every file pair and the whole graph for cycles, and refused stretches were retried on every pass. `mergePositions` now checks a stretch against only what it changes. It works out every touched file pair's shared stretch before any union, keeps a topological order of the merged groups and searches for a cycle only between the two groups being joined, undoes a refused stretch from a write log, and retries a refused stretch only after something else merged. The last family chart is kept in the match cache and reused while every file in it is the same array, so the second and third rebuilds after a message cost almost nothing. Output is unchanged: the model tests pass, and a randomized comparison against the previous `tl_model.js` (13,600 generated families, each with and without inference, plus 1,100 sequences of edits rebuilt on one cache) found no difference in nodes, edges, cross-links or layout.

`node --expose-gc tests/perf.mjs <8376284 tl_model.js>`, one run in a Linux container, not the owner's Mac. "New message" is the rebuild after one more message in the open chat; the rebuild with no change is now 1–20 ms in every scenario.

| Scenario | Build: before → now | New message: before → now |
| --- | --- | --- |
| 100 branches of 1,000, unlinked copies | 7.5 s → 0.76 s | 6.7 s → 0.50 s |
| 40 branches of 2,000, unlinked copies | 2.1 s → 0.59 s | 1.9 s → 0.23 s |
| 40 branches of 2,000, one old edit each, linked | 24.4 s → 0.40 s | 26.0 s → 0.20 s |
| 20 copies of 2,000, 10 old edits each, unlinked | 40.4 s → 0.30 s | 38.8 s → 0.15 s |

What is left of a first build in these cases is mostly `pairRuns`, which compares every pair of files once and is cached per pair.
