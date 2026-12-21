/**
 * Branch index and preset graph geometry for the timeline.
 * No SillyTavern imports, no Cytoscape, no Dagre.
 * `buildChart` and `layoutChart` draw shared ranges, where one range can sit at
 * a different message index in each file.
 */

import { createMatchCache, fileInfo, pairRuns, resolveRuns } from './tl_match.js';

export { createMatchCache };

export const GRAPH_WINDOW = 80;
export const GRAPH_SEGMENT_LIMIT = 250;
export const PAGE_SIZE = 40;

/**
 * @param {unknown} mes
 * @returns {string}
 */
export function normalizeMessageText(mes) {
    return String(mes ?? '').replace(/\r\n/g, '\n');
}

/**
 * @param {string} query
 * @returns {string[]}
 */
export function queryFragments(query) {
    const parts = String(query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    return [...new Set(parts)];
}

/**
 * @param {string} text
 * @param {string[]} fragments lowercased
 * @returns {boolean}
 */
export function textMatchesFragments(text, fragments) {
    if (!fragments.length) {
        return true;
    }
    const hay = String(text ?? '').toLowerCase();
    return fragments.every(fragment => hay.includes(fragment));
}

/**
 * @param {string} fileName
 * @returns {string}
 */
export function displayFileName(fileName) {
    return String(fileName ?? '').replace(/\.jsonl$/i, '');
}

/**
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function previewText(text, max = 90) {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (flat.length <= max) {
        return flat;
    }
    return `${flat.slice(0, max - 1).trimEnd()}…`;
}

/**
 * @param {object|null|undefined} message
 * @param {Set<string>} fileSet
 * @returns {string|null}
 */
function liveBookmarkName(message, fileSet) {
    const link = message?.extra?.bookmark_link;
    if (!link || typeof link !== 'string') {
        return null;
    }
    const asFile = link.endsWith('.jsonl') ? link : `${link}.jsonl`;
    if (!fileSet.has(asFile) && !fileSet.has(link)) {
        return null;
    }
    return link;
}

/**
 * @param {Record<string, object[]>} chats
 * @returns {{ segments: object[], byId: Map<string, object>, roots: object[] }}
 */
export function buildTimeline(chats) {
    const source = chats && typeof chats === 'object' ? chats : {};
    const fileSet = new Set(
        Object.keys(source).filter(name => Array.isArray(source[name]) && source[name].length > 0),
    );
    /** @type {object[]} */
    const segments = [];
    let nextId = 0;

    /** @type {{ files: string[], depth: number, parentId: string|null }[]} */
    const queue = [];
    if (fileSet.size > 0) {
        queue.push({ files: [...fileSet], depth: 0, parentId: null });
    }

    while (queue.length > 0) {
        const job = queue.shift();
        const alive = job.files.filter(file => job.depth < source[file].length);
        if (alive.length === 0) {
            continue;
        }

        /** @type {Map<string, string[]>} */
        const groups = new Map();
        for (const file of alive) {
            const key = normalizeMessageText(source[file][job.depth]?.mes);
            const list = groups.get(key);
            if (list) {
                list.push(file);
            } else {
                groups.set(key, [file]);
            }
        }

        for (const group of groups.values()) {
            let end = job.depth + 1;
            const bookmarkAtStart = liveBookmarkName(source[group[0]][job.depth], fileSet);
            if (!bookmarkAtStart) {
                while (group.every(file => end < source[file].length)) {
                    const text = normalizeMessageText(source[group[0]][end]?.mes);
                    const agreed = group.every(file => normalizeMessageText(source[file][end]?.mes) === text);
                    if (!agreed) {
                        break;
                    }
                    end += 1;
                    if (liveBookmarkName(source[group[0]][end - 1], fileSet)) {
                        break;
                    }
                }
            }

            const head = source[group[0]][job.depth];
            const tail = source[group[0]][end - 1];
            const checkpointName = liveBookmarkName(tail, fileSet);
            let swipeMessages = 0;
            for (let depth = job.depth; depth < end; depth += 1) {
                const anySwipe = group.some(file => {
                    const swipes = source[file][depth]?.swipes;
                    return Array.isArray(swipes) && swipes.length > 1;
                });
                if (anySwipe) {
                    swipeMessages += 1;
                }
            }

            const segment = {
                id: `s${nextId}`,
                parentId: job.parentId,
                childIds: [],
                files: group.slice(),
                depthStart: job.depth,
                depthEnd: end,
                lane: 0,
                preview: previewText(head?.mes),
                tailPreview: previewText(tail?.mes),
                headName: head?.name || '',
                checkpoint: checkpointName
                    ? { name: checkpointName, depth: end - 1, sourceFile: group[0] }
                    : null,
                swipeMessages,
            };
            nextId += 1;
            segments.push(segment);

            const cont = group.filter(file => end < source[file].length);
            if (cont.length > 0) {
                queue.push({ files: cont, depth: end, parentId: segment.id });
            }
        }
    }

    const roots = assignLanes(segments, null);
    const byId = new Map(segments.map(segment => [segment.id, segment]));
    return { segments, byId, roots };
}

/**
 * @param {object[]} segments
 * @param {string|null} activeFile
 * @returns {object[]} roots, active file first
 */
function assignLanes(segments, activeFile) {
    const children = new Map();
    const roots = [];
    for (const segment of segments) {
        if (!segment.parentId) {
            roots.push(segment);
        } else {
            const list = children.get(segment.parentId);
            if (list) {
                list.push(segment);
            } else {
                children.set(segment.parentId, [segment]);
            }
        }
    }

    const rank = (segment) => {
        const current = activeFile && segment.files.includes(activeFile) ? 0 : 1;
        return [current, segment.files[0] || ''];
    };
    const byRank = (a, b) => {
        const [aCurrent, aName] = rank(a);
        const [bCurrent, bName] = rank(b);
        if (aCurrent !== bCurrent) {
            return aCurrent - bCurrent;
        }
        return aName.localeCompare(bName);
    };
    for (const list of children.values()) {
        list.sort(byRank);
    }
    roots.sort(byRank);

    let cursor = 0;
    const place = (segment) => {
        const kids = children.get(segment.id) || [];
        segment.childIds = kids.map(kid => kid.id);
        if (kids.length === 0) {
            segment.lane = cursor;
            cursor += 1;
            return;
        }
        for (const kid of kids) {
            place(kid);
        }
        segment.lane = kids[0].lane;
    };
    for (const root of roots) {
        place(root);
    }
    return roots;
}

/**
 * Re-rank with the open chat on the spine. `buildTimeline` does not know
 * which file is open, so the view calls this before painting.
 * @param {{ segments: object[] }} timeline
 * @param {string|null} activeFile
 */
export function preferActiveFile(timeline, activeFile) {
    if (!timeline) {
        return timeline;
    }
    timeline.roots = assignLanes(timeline.segments, activeFile);
    return timeline;
}

/**
 * @param {object} segment
 * @returns {string}
 */
export function segmentKey(segment) {
    return `${segment.depthStart}|${segment.files.slice().sort().join('|')}`;
}

/**
 * @param {{ segments: object[], byId: Map<string, object> }} timeline
 * @param {string|null} file
 * @param {number} depth
 * @returns {object|null}
 */
export function segmentAt(timeline, file, depth) {
    if (!timeline || !file) {
        return null;
    }
    let found = null;
    for (const segment of timeline.segments) {
        if (segment.files.includes(file) && depth >= segment.depthStart && depth < segment.depthEnd) {
            if (!found || segment.depthStart >= found.depthStart) {
                found = segment;
            }
        }
    }
    return found;
}

/**
 * @param {{ segments: object[], byId: Map<string, object> }} timeline
 * @returns {object[]}
 */
export function preorder(timeline) {
    if (!timeline) {
        return [];
    }
    /** @type {object[]} */
    const out = [];
    const walk = (segment) => {
        out.push(segment);
        for (const childId of segment.childIds) {
            const child = timeline.byId.get(childId);
            if (child) {
                walk(child);
            }
        }
    };
    for (const root of timeline.roots) {
        walk(root);
    }
    return out;
}

/**
 * Branch points: a segment whose parent has another child, or a checkpoint.
 * @param {{ segments: object[], byId: Map<string, object> }} timeline
 * @returns {object[]}
 */
export function branchPoints(timeline) {
    return preorder(timeline).filter(segment => {
        if (segment.checkpoint) {
            return true;
        }
        if (!segment.parentId) {
            return timeline.roots.length > 1;
        }
        const parent = timeline.byId.get(segment.parentId);
        return Boolean(parent && parent.childIds.length > 1);
    });
}

/**
 * @param {{ segments: object[], byId: Map<string, object> }} timeline
 * @param {string|null} file
 * @param {number} depth
 * @param {number} direction -1 or 1
 * @returns {object|null}
 */
export function neighborBranch(timeline, file, depth, direction) {
    const points = branchPoints(timeline);
    if (points.length === 0) {
        return null;
    }
    const here = segmentAt(timeline, file, depth);
    const index = here ? points.findIndex(point => point.id === here.id) : -1;
    if (index === -1) {
        if (direction > 0) {
            return points.find(point => point.depthStart > depth) || null;
        }
        for (let i = points.length - 1; i >= 0; i -= 1) {
            if (points[i].depthEnd <= depth) {
                return points[i];
            }
        }
        return null;
    }
    const next = index + direction;
    if (next < 0 || next >= points.length) {
        return null;
    }
    return points[next];
}

/**
 * @param {object} segment
 * @param {Record<string, object[]>} chats
 * @param {string[]} fragments
 * @returns {number[]}
 */
export function matchingDepths(segment, chats, fragments) {
    if (!fragments.length) {
        return [];
    }
    /** @type {number[]} */
    const hits = [];
    const file = segment.files[0];
    const messages = chats[file] || [];
    for (let depth = segment.depthStart; depth < segment.depthEnd; depth += 1) {
        const message = messages[depth];
        if (!message) {
            continue;
        }
        const parts = [normalizeMessageText(message.mes)];
        if (Array.isArray(message.swipes)) {
            for (const swipe of message.swipes) {
                parts.push(normalizeMessageText(swipe));
            }
        }
        if (parts.some(part => textMatchesFragments(part, fragments))) {
            hits.push(depth);
        }
    }
    return hits;
}

/**
 * @param {{ segments: object[], byId: Map<string, object>, roots: object[] }} timeline
 * @param {Record<string, object[]>} chats
 * @param {string} query
 * @returns {Set<string>|null} segment ids to show, or null when the query is empty
 */
export function visibleSegmentIds(timeline, chats, query) {
    const fragments = queryFragments(query);
    if (!fragments.length || !timeline) {
        return null;
    }
    /** @type {Set<string>} */
    const visible = new Set();
    for (const segment of timeline.segments) {
        if (matchingDepths(segment, chats, fragments).length > 0) {
            let current = segment;
            while (current) {
                visible.add(current.id);
                current = current.parentId ? timeline.byId.get(current.parentId) : null;
            }
        }
    }
    return visible;
}

/**
 * File to act on for a shared segment: the open chat when it is one of them.
 * @param {object} segment
 * @param {string|null} activeFile
 * @returns {string}
 */
export function actionFile(segment, activeFile) {
    if (activeFile && segment.files.includes(activeFile)) {
        return activeFile;
    }
    return segment.files[0];
}

/**
 * Preset Cytoscape elements for a depth window. One node per distinct text
 * at a depth, one edge per distinct hop. Positions are the layout.
 *
 * @param {Record<string, object[]>} chats
 * @param {number} depthStart inclusive
 * @param {number} depthEnd exclusive
 * @param {{ xGap?: number, yGap?: number }} [options]
 * @returns {{ nodes: object[], edges: object[], depthStart: number, depthEnd: number }}
 */
export function graphElements(chats, depthStart, depthEnd, options = {}) {
    const xGap = options.xGap ?? 72;
    const yGap = options.yGap ?? 36;
    const source = chats && typeof chats === 'object' ? chats : {};
    const start = Math.max(0, depthStart | 0);
    const end = Math.max(start, depthEnd | 0);

    /** @type {Map<string, string>} */
    const nodeAt = new Map();
    /** @type {object[]} */
    const nodes = [];
    /** @type {Map<string, object>} */
    const edges = new Map();
    /** @type {Map<number, Map<string, number>>} */
    const laneAtDepth = new Map();

    const files = Object.keys(source).filter(name => Array.isArray(source[name]));

    for (let depth = start; depth < end; depth += 1) {
        for (const file of files) {
            const message = source[file][depth];
            if (!message) {
                continue;
            }
            const text = normalizeMessageText(message.mes);
            const nodeKey = `${depth}\u0000${text}`;
            if (!nodeAt.has(nodeKey)) {
                const lanes = laneAtDepth.get(depth) || new Map();
                laneAtDepth.set(depth, lanes);
                const lane = lanes.size;
                lanes.set(nodeKey, lane);
                const id = `n${nodes.length}`;
                nodeAt.set(nodeKey, id);
                nodes.push({
                    group: 'nodes',
                    data: {
                        id,
                        depth,
                        msg: text,
                        name: message.name || '',
                        is_user: Boolean(message.is_user),
                        is_system: Boolean(message.is_system),
                        files: [file],
                    },
                    position: {
                        x: lane * xGap,
                        y: (depth - start) * yGap,
                    },
                });
            } else {
                const id = nodeAt.get(nodeKey);
                const node = nodes.find(item => item.data.id === id);
                if (node && !node.data.files.includes(file)) {
                    node.data.files.push(file);
                }
            }

            if (depth === start) {
                continue;
            }
            const previous = source[file][depth - 1];
            if (!previous) {
                continue;
            }
            const previousKey = `${depth - 1}\u0000${normalizeMessageText(previous.mes)}`;
            const sourceId = nodeAt.get(previousKey);
            const targetId = nodeAt.get(nodeKey);
            if (!sourceId || !targetId) {
                continue;
            }
            const edgeKey = `${sourceId}->${targetId}`;
            if (!edges.has(edgeKey)) {
                edges.set(edgeKey, {
                    group: 'edges',
                    data: {
                        id: `e${edges.size}`,
                        source: sourceId,
                        target: targetId,
                    },
                });
            }
        }
    }

    return {
        nodes,
        edges: [...edges.values()],
        depthStart: start,
        depthEnd: end,
    };
}

/**
 * @param {object} segment
 * @param {number} activeDepth
 * @param {string|null} activeFile
 * @returns {{ depthStart: number, depthEnd: number, windowed: boolean }}
 */
export function graphRangeForSegment(segment, activeDepth, activeFile) {
    const length = segment.depthEnd - segment.depthStart;
    if (length <= GRAPH_SEGMENT_LIMIT) {
        return { depthStart: segment.depthStart, depthEnd: segment.depthEnd, windowed: false };
    }
    const inside = activeFile
        && segment.files.includes(activeFile)
        && activeDepth >= segment.depthStart
        && activeDepth < segment.depthEnd;
    const anchor = inside ? activeDepth : segment.depthEnd - 1;
    let depthEnd = Math.min(segment.depthEnd, anchor + 1);
    let depthStart = Math.max(segment.depthStart, depthEnd - GRAPH_WINDOW);
    depthEnd = Math.min(segment.depthEnd, depthStart + GRAPH_WINDOW);
    return { depthStart, depthEnd, windowed: true };
}

/**
 * @param {{ depthStart: number, depthEnd: number }} range
 * @param {number} direction
 * @param {number} boundStart
 * @param {number} boundEnd
 * @returns {{ depthStart: number, depthEnd: number }}
 */
/**
 * One chat drawn as a spine, with the other chats that actually belong to it
 * hanging off the turn where they split. A file that shares a prefix and then
 * stops is a fork, even though it has no messages of its own after the split.
 * Unrelated chats are returned in `others` and are not drawn on the spine.
 *
 * @param {Record<string, object[]>} chats
 * @param {string|null} activeFile
 * @param {Record<string, {mainChat?: string|null}>} [metas]
 * @returns {{ spine: object[], forks: object[], others: string[], related: string[] }}
 */
/**
 * Saved links and content overlaps between chats, kept as separate evidence.
 * @param {Record<string, object[]>} source
 * @param {string[]} names
 * @param {Record<string, {mainChat?: string|null}>} metas
 */
function savedLinks(source, names, metas) {
    const stemToFile = new Map(names.map(name => [displayFileName(name), name]));
    const known = new Set(names);
    const resolveFile = (raw) => {
        if (!raw || typeof raw !== 'string') return null;
        if (known.has(raw)) return raw;
        const withExt = raw.endsWith('.jsonl') ? raw : `${raw}.jsonl`;
        if (known.has(withExt)) return withExt;
        return stemToFile.get(raw) || stemToFile.get(displayFileName(raw)) || null;
    };
    const links = new Map(names.map(file => [file, new Set()]));
    /** Links that name a chat which is not loaded. */
    const missing = [];
    for (const file of names) {
        const targets = [[metas?.[file]?.mainChat, null]];
        source[file].forEach((message, index) => {
            const extra = message?.extra;
            if (!extra) return;
            targets.push([extra.bookmark_link, index]);
            if (Array.isArray(extra.branches)) {
                for (const branch of extra.branches) targets.push([branch, index]);
            }
        });
        for (const [target, index] of targets) {
            if (!target || typeof target !== 'string') continue;
            const other = resolveFile(target);
            if (!other) {
                missing.push({ file, index, target });
                continue;
            }
            if (other === file) continue;
            links.get(file).add(other);
            links.get(other).add(file);
        }
    }
    return { links, missing };
}

const pairKey = (a, b) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * The connected family of one chat, with the evidence that connects it.
 */
function relate(source, activeFile, metas, options) {
    const names = Object.keys(source).filter(name => Array.isArray(source[name]) && source[name].length > 0).sort();
    if (!activeFile || !source[activeFile]?.length) {
        return { names, related: [], others: names, links: new Map(), missing: [], pairs: new Map(), crowded: false };
    }
    const cache = options.cache || createMatchCache();
    const infer = options.infer !== false;
    const { links, missing } = savedLinks(source, names, metas);
    const info = new Map(infer ? names.map(file => [file, fileInfo(cache, source[file])]) : []);
    /** @type {Map<string, {a: string, b: string, chosen: object[], ambiguous: object[]}>} */
    const pairs = new Map();
    let crowded = false;
    const compare = (x, y) => {
        const [a, b] = x < y ? [x, y] : [y, x];
        const key = pairKey(a, b);
        if (!pairs.has(key)) {
            const found = pairRuns(cache, info.get(a), info.get(b));
            crowded = crowded || found.crowded;
            pairs.set(key, { a, b, ...resolveRuns(found.runs) });
        }
        const pair = pairs.get(key);
        return pair.chosen.length + pair.ambiguous.length > 0;
    };
    const related = new Set([activeFile]);
    for (const file of related) {
        for (const other of links.get(file) || []) related.add(other);
        if (!infer) continue;
        for (const other of names) {
            if (other !== file && compare(file, other)) related.add(other);
        }
    }
    if (infer) {
        // Every pair inside the family can share a range, whichever file led to it.
        const members = [...related].sort();
        for (let i = 0; i < members.length; i += 1) {
            for (let j = i + 1; j < members.length; j += 1) compare(members[i], members[j]);
        }
    }
    return {
        names,
        cache,
        related: [...related],
        others: names.filter(name => !related.has(name)),
        links,
        missing: missing.filter(item => related.has(item.file)),
        pairs,
        crowded,
    };
}

/**
 * Files that belong on this chat's flowchart, and files that are a different story.
 * @param {Record<string, object[]>} chats
 * @param {string|null} activeFile
 * @param {Record<string, {mainChat?: string|null}>} [metas]
 * @param {{ cache?: object, infer?: boolean }} [options]
 * @returns {{ related: string[], others: string[] }}
 */
export function familyOf(chats, activeFile, metas = {}, options = {}) {
    const source = chats && typeof chats === 'object' ? chats : {};
    const { related, others } = relate(source, activeFile, metas, options);
    return { related, others };
}

/**
 * Union-find over every (file, message) position of the family. A union is kept
 * only while the result still reads as one ordered story for every file:
 * 1. no group holds two messages of one file,
 * 2. two files that part and meet again agree up to the end of one of them,
 * 3. the groups, ordered by each file's message order, have no cycle.
 *
 * Every accepted state meets all three, so a candidate stretch is checked
 * against only what it changes: the two groups of each union, the file pairs
 * those unions touch, and a cycle search bounded by a topological order of the
 * groups that is kept up to date as they merge. A refused stretch is undone
 * from a write log.
 */
function mergePositions(source, files, relation) {
    const offset = new Map();
    let total = 0;
    for (const file of files) {
        offset.set(file, total);
        total += source[file].length;
    }
    const count = files.length;
    const fileOf = new Int32Array(total);
    const fileStart = new Int32Array(count);
    const fileEnd = new Int32Array(count);
    files.forEach((file, n) => {
        fileStart[n] = offset.get(file);
        fileEnd[n] = fileStart[n] + source[file].length;
        fileOf.fill(n, fileStart[n], fileEnd[n]);
    });
    const atEnd = x => x + 1 === fileEnd[fileOf[x]];

    // Writes made while a candidate is on trial, so a refusal can undo them.
    const logArray = [];
    const logIndex = [];
    const logValue = [];
    let logging = false;
    const write = (array, index, value) => {
        if (logging) {
            logArray.push(array);
            logIndex.push(index);
            logValue.push(array[index]);
        }
        array[index] = value;
    };
    const undo = () => {
        for (let i = logArray.length - 1; i >= 0; i -= 1) logArray[i][logIndex[i]] = logValue[i];
        logArray.length = logIndex.length = logValue.length = 0;
    };
    const commit = () => {
        logArray.length = logIndex.length = logValue.length = 0;
    };

    // Groups: union by size, members kept as a linked list from the root.
    const parent = new Int32Array(total);
    const size = new Int32Array(total).fill(1);
    const memberNext = new Int32Array(total).fill(-1);
    const memberTail = new Int32Array(total);
    for (let i = 0; i < total; i += 1) parent[i] = memberTail[i] = i;
    const find = (x) => {
        while (parent[x] !== x) x = parent[x];
        return x;
    };
    /** Joins two roots and returns the surviving one. */
    const link = (x, y) => {
        const [big, small] = size[x] > size[y] || (size[x] === size[y] && x < y) ? [x, y] : [y, x];
        write(parent, small, big);
        write(size, big, size[big] + size[small]);
        write(memberNext, memberTail[big], small);
        write(memberTail, big, memberTail[small]);
        return big;
    };

    // Saved relationships share their opening, however short.
    const seen = new Set();
    const exact = new Map(files.map(file => [file, fileInfo(relation.cache, source[file]).exact]));
    for (const start of files) {
        if (seen.has(start)) continue;
        const group = new Set([start]);
        for (const file of group) {
            for (const other of relation.links.get(file) || []) group.add(other);
        }
        group.forEach(file => seen.add(file));
        const queue = [[[...group].sort(), 0]];
        while (queue.length) {
            const [members, depth] = queue.pop();
            const next = new Map();
            for (const file of members) {
                if (depth >= source[file].length) continue;
                const key = exact.get(file)[depth];
                if (next.has(key)) next.get(key).push(file);
                else next.set(key, [file]);
            }
            for (const same of next.values()) {
                if (same.length < 2) continue;
                for (const file of same) {
                    const x = find(offset.get(same[0]) + depth);
                    const y = find(offset.get(file) + depth);
                    if (x !== y) link(x, y);
                }
                queue.push([same, depth + 1]);
            }
        }
    }

    // Shared stretch of every file pair: count, first and last position in each.
    const pairIndex = (f, g) => f * count - ((f * (f + 1)) >> 1) + (g - f - 1);
    const pairs = Math.max(0, (count * (count - 1)) >> 1);
    let shared;
    let firstLow;
    let firstHigh;
    let lastLow;
    let lastHigh;
    // Scratch copies for working out a stretch before trying it.
    let dryStamp;
    let dryShared;
    let dryFirstLow;
    let dryFirstHigh;
    let dryLastLow;
    let dryLastHigh;
    let dryTrial = 0;
    const addShared = (x, y) => {
        let low = x;
        let high = y;
        if (fileOf[x] > fileOf[y]) {
            low = y;
            high = x;
        }
        const k = pairIndex(fileOf[low], fileOf[high]);
        if (shared[k] === 0) {
            firstLow[k] = lastLow[k] = low;
            firstHigh[k] = lastHigh[k] = high;
        } else {
            if (low < firstLow[k]) firstLow[k] = low;
            if (high < firstHigh[k]) firstHigh[k] = high;
            if (low > lastLow[k]) lastLow[k] = low;
            if (high > lastHigh[k]) lastHigh[k] = high;
        }
        shared[k] += 1;
    };
    // Two files may part and meet again only when they then agree up to
    // the end of one of them, as after an edited or deleted message.
    // Otherwise a rejoin would draw a route into an ending neither has.
    const stretchOk = (n, low, high, lastL, lastH) => (lastL - low + 1 === n && lastH - high + 1 === n)
        || atEnd(lastL) || atEnd(lastH);

    // Topological order of the groups: a linked list with increasing labels.
    const SPACING = 1024;
    let label;
    let before;
    let after;
    let head;
    let forwardSeen;
    let backwardSeen;
    /** Null until the first candidate needs a trial; most rebuilds never do. */
    let broken = null;
    const prepare = () => {
        shared = new Int32Array(pairs);
        firstLow = new Int32Array(pairs);
        firstHigh = new Int32Array(pairs);
        lastLow = new Int32Array(pairs);
        lastHigh = new Int32Array(pairs);
        dryStamp = new Int32Array(pairs);
        dryShared = new Int32Array(pairs);
        dryFirstLow = new Int32Array(pairs);
        dryFirstHigh = new Int32Array(pairs);
        dryLastLow = new Int32Array(pairs);
        dryLastHigh = new Int32Array(pairs);
        const roots = [];
        for (let x = 0; x < total; x += 1) {
            if (parent[x] !== x) continue;
            roots.push(x);
            for (let p = x; p !== -1; p = memberNext[p]) {
                for (let q = memberNext[p]; q !== -1; q = memberNext[q]) addShared(p, q);
            }
        }
        broken = false;
        for (let k = 0; k < pairs; k += 1) {
            if (shared[k] && !stretchOk(shared[k], firstLow[k], firstHigh[k], lastLow[k], lastHigh[k])) broken = true;
        }
        label = new Float64Array(total);
        before = new Int32Array(total).fill(-1);
        after = new Int32Array(total).fill(-1);
        head = new Int32Array(1).fill(-1);
        forwardSeen = new Int32Array(total);
        backwardSeen = new Int32Array(total);
        const incoming = new Int32Array(total);
        for (let x = 0; x + 1 < total; x += 1) {
            if (fileOf[x] === fileOf[x + 1]) incoming[find(x + 1)] += 1;
        }
        const ready = roots.filter(root => incoming[root] === 0);
        let last = -1;
        let placed = 0;
        while (ready.length) {
            const root = ready.pop();
            label[root] = placed * SPACING;
            placed += 1;
            before[root] = last;
            if (last === -1) head[0] = root;
            else after[last] = root;
            last = root;
            for (let p = root; p !== -1; p = memberNext[p]) {
                if (p + 1 < fileEnd[fileOf[p]]) {
                    const to = find(p + 1);
                    incoming[to] -= 1;
                    if (incoming[to] === 0) ready.push(to);
                }
            }
        }
        if (placed !== roots.length) broken = true;
    };
    const unlink = (x) => {
        if (before[x] === -1) write(head, 0, after[x]);
        else write(after, before[x], after[x]);
        if (after[x] !== -1) write(before, after[x], before[x]);
        write(before, x, -1);
        write(after, x, -1);
    };
    const relabel = () => {
        let placed = 0;
        for (let x = head[0]; x !== -1; x = after[x]) {
            write(label, x, placed * SPACING);
            placed += 1;
        }
    };
    /** Moves `block` (in order) so that it sits between `left` and `right`, which are neighbours or -1. */
    const place = (block, left, right) => {
        for (const x of block) unlink(x);
        let prev = left;
        for (const x of block) {
            write(before, x, prev);
            if (prev === -1) write(head, 0, x);
            else write(after, prev, x);
            prev = x;
        }
        write(after, prev, right);
        if (right !== -1) write(before, right, prev);
        const lo = left === -1 ? label[right] - (block.length + 1) * SPACING : label[left];
        const hi = right === -1 ? label[left] + (block.length + 1) * SPACING : label[right];
        const step = (hi - lo) / (block.length + 1);
        let previous = lo;
        let fits = true;
        block.forEach((x, i) => {
            const value = lo + step * (i + 1);
            if (!(value > previous && value < hi)) fits = false;
            write(label, x, value);
            previous = value;
        });
        if (!fits) relabel();
    };

    // Cycle search, both ways at once, within the labels between the two groups.
    let search = 0;
    /**
     * Whether `low` and `high` (label[low] < label[high]) can merge without a
     * cycle. If so, moves the groups found so that the two become neighbours.
     */
    const reorderForMerge = (low, high) => {
        search += 1;
        const forward = [low];
        const backward = [high];
        const forwardFound = [low];
        const backwardFound = [high];
        forwardSeen[low] = search;
        backwardSeen[high] = search;
        const top = label[high];
        const bottom = label[low];
        for (;;) {
            if (!forward.length) {
                // Everything after `low` that comes before `high` moves after it.
                forwardFound.sort((x, y) => label[x] - label[y]);
                place(forwardFound, high, after[high]);
                return true;
            }
            if (!backward.length) {
                backwardFound.sort((x, y) => label[x] - label[y]);
                const left = before[low];
                place(backwardFound, left, low);
                return true;
            }
            const u = forward.pop();
            for (let p = u; p !== -1; p = memberNext[p]) {
                if (p + 1 >= fileEnd[fileOf[p]]) continue;
                const to = find(p + 1);
                if (to === high || backwardSeen[to] === search) return false;
                if (label[to] < top && forwardSeen[to] !== search) {
                    forwardSeen[to] = search;
                    forward.push(to);
                    forwardFound.push(to);
                }
            }
            const v = backward.pop();
            for (let p = v; p !== -1; p = memberNext[p]) {
                if (p - 1 < fileStart[fileOf[p]]) continue;
                const from = find(p - 1);
                if (from === low || forwardSeen[from] === search) return false;
                if (label[from] > bottom && backwardSeen[from] !== search) {
                    backwardSeen[from] = search;
                    backward.push(from);
                    backwardFound.push(from);
                }
            }
        }
    };

    const fileMark = new Int32Array(count);
    let markStamp = 0;
    /** Merges the groups of x and y if all three rules still hold for the result so far. */
    const merge = (x, y) => {
        const a = find(x);
        const b = find(y);
        if (a === b) return true;
        markStamp += 1;
        for (let p = a; p !== -1; p = memberNext[p]) fileMark[fileOf[p]] = markStamp;
        for (let p = b; p !== -1; p = memberNext[p]) if (fileMark[fileOf[p]] === markStamp) return false;
        const [low, high] = label[a] < label[b] ? [a, b] : [b, a];
        if (!reorderForMerge(low, high)) return false;
        // The two are now neighbours; the survivor keeps its place.
        const root = link(a, b);
        unlink(root === a ? b : a);
        return true;
    };

    /** Stretches accepted so far. */
    let accepted = 0;
    /** Tries one stretch. Leaves the state as it was if any rule fails. */
    const attempt = (pair, run) => {
        if (broken === null) prepare();
        if (broken) return false;
        const a = offset.get(pair.a) + run.a;
        const b = offset.get(pair.b) + run.b;
        // The pair's own stretch after this run is known in advance.
        const [lowFile, highFile, lowStart, highStart] = fileOf[a] < fileOf[b]
            ? [fileOf[a], fileOf[b], a, b] : [fileOf[b], fileOf[a], b, a];
        const k = pairIndex(lowFile, highFile);
        let n = shared[k];
        let firstL = n ? firstLow[k] : Infinity;
        let firstH = n ? firstHigh[k] : Infinity;
        let lastL = n ? lastLow[k] : -1;
        let lastH = n ? lastHigh[k] : -1;
        for (let i = 0; i < run.length; i += 1) {
            if (find(lowStart + i) === find(highStart + i)) continue;
            n += 1;
            firstL = Math.min(firstL, lowStart + i);
            firstH = Math.min(firstH, highStart + i);
            lastL = Math.max(lastL, lowStart + i);
            lastH = Math.max(lastH, highStart + i);
        }
        if (!stretchOk(n, firstL, firstH, lastL, lastH)) return false;
        // So is every other pair's: as long as rule 1 holds, each union joins
        // two groups as they are now. Most refusals end here, before any union,
        // and an accepted stretch takes these figures as they are.
        dryTrial += 1;
        const dryList = [];
        for (let i = 0; i < run.length; i += 1) {
            const x = find(a + i);
            const y = find(b + i);
            if (x === y) continue;
            for (let p = x; p !== -1; p = memberNext[p]) {
                for (let q = y; q !== -1; q = memberNext[q]) {
                    const low = fileOf[p] < fileOf[q] ? p : q;
                    const high = low === p ? q : p;
                    const j = pairIndex(fileOf[low], fileOf[high]);
                    if (dryStamp[j] !== dryTrial) {
                        dryStamp[j] = dryTrial;
                        dryList.push(j);
                        dryShared[j] = shared[j];
                        dryFirstLow[j] = firstLow[j];
                        dryFirstHigh[j] = firstHigh[j];
                        dryLastLow[j] = lastLow[j];
                        dryLastHigh[j] = lastHigh[j];
                    }
                    if (dryShared[j] === 0) {
                        dryFirstLow[j] = dryLastLow[j] = low;
                        dryFirstHigh[j] = dryLastHigh[j] = high;
                    } else {
                        if (low < dryFirstLow[j]) dryFirstLow[j] = low;
                        if (high < dryFirstHigh[j]) dryFirstHigh[j] = high;
                        if (low > dryLastLow[j]) dryLastLow[j] = low;
                        if (high > dryLastHigh[j]) dryLastHigh[j] = high;
                    }
                    dryShared[j] += 1;
                }
            }
        }
        for (const j of dryList) {
            if (!stretchOk(dryShared[j], dryFirstLow[j], dryFirstHigh[j], dryLastLow[j], dryLastHigh[j])) return false;
        }

        logging = true;
        let ok = true;
        for (let i = 0; i < run.length && ok; i += 1) ok = merge(a + i, b + i);
        logging = false;
        if (!ok) {
            undo();
            return false;
        }
        commit();
        for (const j of dryList) {
            shared[j] = dryShared[j];
            firstLow[j] = dryFirstLow[j];
            firstHigh[j] = dryFirstHigh[j];
            lastLow[j] = dryLastLow[j];
            lastHigh[j] = dryLastHigh[j];
        }
        accepted += 1;
        return true;
    };

    const crossLinks = [];
    const noted = new Set();
    const note = (type, a, b, run) => {
        const key = `${find(offset.get(a) + run.a)}:${find(offset.get(b) + run.b)}`;
        if (noted.has(key)) return;
        noted.add(key);
        crossLinks.push({ type, length: run.length, a: { file: a, index: run.a }, b: { file: b, index: run.b } });
    };
    const candidates = [];
    for (const pair of relation.pairs.values()) {
        if (!offset.has(pair.a) || !offset.has(pair.b)) continue;
        for (const run of pair.chosen) candidates.push({ pair, run });
    }
    candidates.sort((x, y) => y.run.score - x.run.score || y.run.agree - x.run.agree
        || x.pair.a.localeCompare(y.pair.a) || x.pair.b.localeCompare(y.pair.b) || x.run.a - y.run.a);
    // A stretch refused on one pass can become valid once a later one reaches
    // the end of a file, so retry until nothing changes. A refused stretch is
    // tried again only if something was merged since; otherwise its answer
    // would be the same.
    let waiting = candidates;
    for (let progress = true; progress;) {
        progress = false;
        const refused = [];
        for (const candidate of waiting) {
            if (candidate.refusedAt === accepted) {
                refused.push(candidate);
                continue;
            }
            const { pair, run } = candidate;
            const a = offset.get(pair.a) + run.a;
            const b = offset.get(pair.b) + run.b;
            let merged = true;
            for (let k = 0; k < run.length && merged; k += 1) merged = find(a + k) === find(b + k);
            if (merged) continue;
            if (attempt(pair, run)) {
                progress = true;
            } else {
                candidate.refusedAt = accepted;
                refused.push(candidate);
            }
        }
        waiting = refused;
    }
    for (const { pair, run } of waiting) note('apart', pair.a, pair.b, run);
    for (const pair of relation.pairs.values()) {
        if (!offset.has(pair.a) || !offset.has(pair.b)) continue;
        for (const run of pair.ambiguous) note('ambiguous', pair.a, pair.b, run);
    }
    const rootOf = new Int32Array(total);
    for (let x = 0; x < total; x += 1) rootOf[x] = find(x);
    return { offset, find: x => rootOf[x], crossLinks };
}

/**
 * Flowchart for one family. Each node is a run of messages shared by the same
 * files, with its own start index in every one of them.
 *
 * @param {Record<string, object[]>} chats
 * @param {string|null} activeFile
 * @param {Record<string, {mainChat?: string|null}>} [metas]
 * @param {{ cache?: object, infer?: boolean }} [options] infer: false gives the saved-links-only view
 */
export function buildChart(chats, activeFile, metas = {}, options = {}) {
    const source = chats && typeof chats === 'object' ? chats : {};
    const relation = relate(source, activeFile, metas, options);
    const { others, related, missing } = relation;
    const empty = {
        nodes: [], roots: [], byId: new Map(), others, related, missing, crossLinks: [],
        links: relation.links, pairs: relation.pairs, crowded: relation.crowded, locate: () => null,
    };
    if (!related.length) {
        return empty;
    }
    const files = related.slice().sort();
    return { ...empty, ...familyChart(source, files, relation, options.infer !== false) };
}

/**
 * The drawn part of one family's chart. SillyTavern asks for a new chart on
 * every message and while other chats load, so the last one is kept in the
 * match cache and reused while every file in the family is the same array
 * (a changed file is a new array, and so has a new `fileInfo`).
 */
function familyChart(source, files, relation, infer) {
    const infos = files.map(file => fileInfo(relation.cache, source[file]));
    const links = files.map(file => [...(relation.links.get(file) || [])].sort().join('\u0001')).join('\u0002');
    const last = relation.cache.chart;
    if (last && last.infer === infer && last.links === links && last.files.length === files.length
        && last.files.every((file, i) => file === files[i] && last.infos[i] === infos[i])) {
        return last.body;
    }
    const body = drawFamily(source, files, relation);
    relation.cache.chart = { files, infos, links, infer, body };
    return body;
}

function drawFamily(source, files, relation) {
    const { offset, find, crossLinks } = mergePositions(source, files, relation);

    /** @type {Map<number, {members: [string, number][], next: Set<number>, prev: Set<number>}>} */
    const points = new Map();
    for (const file of files) {
        let previous = null;
        for (let index = 0; index < source[file].length; index += 1) {
            const id = find(offset.get(file) + index);
            let point = points.get(id);
            if (!point) points.set(id, point = { members: [], next: new Set(), prev: new Set() });
            point.members.push([file, index]);
            if (previous !== null) {
                points.get(previous).next.add(id);
                point.prev.add(previous);
            }
            previous = id;
        }
    }

    const fileKey = point => point.members.map(([file]) => file).join('\u0000');
    const only = set => set.values().next().value;
    const continues = (from, to) => from.next.size === 1 && to.prev.size === 1 && fileKey(from) === fileKey(to);

    const nodes = [];
    const nodeOfPoint = new Map();
    const spans = new Map(files.map(file => [file, []]));
    for (const [id, point] of points) {
        if (point.prev.size === 1 && continues(points.get(only(point.prev)), point)) continue;
        const chain = [id];
        let tail = point;
        while (tail.next.size === 1) {
            const nextId = only(tail.next);
            if (!continues(tail, points.get(nextId))) break;
            chain.push(nextId);
            tail = points.get(nextId);
        }
        const starts = Object.fromEntries(point.members);
        const names = point.members.map(([file]) => file);
        const first = names[0];
        const head = source[first][starts[first]];
        const last = source[first][starts[first] + chain.length - 1];
        const node = {
            id: `${first}:${starts[first]}`,
            kind: 'run',
            parentId: null,
            parentIds: [],
            childIds: [],
            files: names,
            starts,
            length: chain.length,
            depthStart: starts[first],
            depthEnd: starts[first] + chain.length,
            vstart: 0,
            preview: previewText(head?.mes, 220),
            tailPreview: previewText(last?.mes, 220),
            headName: head?.name || '',
            tailName: last?.name || '',
            lastPoint: chain[chain.length - 1],
            firstPoint: id,
        };
        nodes.push(node);
        for (const member of chain) nodeOfPoint.set(member, node);
        for (const name of names) spans.get(name).push({ start: starts[name], end: starts[name] + chain.length, node });
    }

    const byId = new Map(nodes.map(node => [node.id, node]));
    for (const node of nodes) {
        for (const id of points.get(node.firstPoint).prev) node.parentIds.push(nodeOfPoint.get(id).id);
        for (const id of points.get(node.lastPoint).next) node.childIds.push(nodeOfPoint.get(id).id);
    }

    // Longest path places every node; `order` is topological.
    const waiting = new Map(nodes.map(node => [node.id, node.parentIds.length]));
    const order = nodes.filter(node => !node.parentIds.length);
    for (let i = 0; i < order.length; i += 1) {
        const node = order[i];
        for (const id of node.childIds) {
            const child = byId.get(id);
            child.vstart = Math.max(child.vstart, node.vstart + node.length);
            waiting.set(id, waiting.get(id) - 1);
            if (waiting.get(id) === 0) order.push(child);
        }
    }
    const reach = new Map();
    for (let i = order.length - 1; i >= 0; i -= 1) {
        const node = order[i];
        reach.set(node.id, node.length + Math.max(0, ...node.childIds.map(id => reach.get(id))));
    }
    // The order never depends on which chat is open.
    const rank = (a, b) => (b.files.length - a.files.length)
        || (reach.get(b.id) - reach.get(a.id))
        || a.files[0].localeCompare(b.files[0])
        || a.depthStart - b.depthStart;
    for (const node of nodes.slice()) {
        node.childIds.sort((a, b) => rank(byId.get(a), byId.get(b)));
        node.parentIds.sort((a, b) => rank(byId.get(a), byId.get(b)));
        node.parentId = node.parentIds[0] || null;
        if (!node.childIds.length) continue;
        for (const file of node.files) {
            const end = node.starts[file] + node.length;
            if (source[file].length !== end) continue;
            const stop = {
                id: `end:${file}`,
                kind: 'end',
                parentId: node.id,
                parentIds: [node.id],
                childIds: [],
                files: [file],
                starts: { [file]: end - 1 },
                length: 1,
                depthStart: end - 1,
                depthEnd: end,
                vstart: node.vstart + node.length - 1,
                preview: previewText(source[file][end - 1]?.mes, 220),
                tailPreview: '',
                headName: source[file][end - 1]?.name || '',
                tailName: '',
            };
            nodes.push(stop);
            byId.set(stop.id, stop);
            node.childIds.push(stop.id);
        }
    }
    const roots = nodes.filter(node => !node.parentIds.length).sort(rank);

    const locate = (file, index) => {
        const list = spans.get(file) || [];
        let low = 0;
        let high = list.length - 1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            const span = list[middle];
            if (index < span.start) high = middle - 1;
            else if (index >= span.end) low = middle + 1;
            else return { node: span.node, offset: index - span.start };
        }
        return null;
    };
    for (const list of spans.values()) list.sort((a, b) => a.start - b.start);

    return { nodes, roots, byId, crossLinks, locate };
}

/**
 * How two chats are connected, for labelling a continuation.
 * @returns {'saved'|'inferred'|'family'}
 */
export function relationshipOf(chart, fileA, fileB) {
    if (chart.links?.get(fileA)?.has(fileB)) return 'saved';
    const pair = chart.pairs?.get(pairKey(fileA, fileB));
    return pair && pair.chosen.length + pair.ambiguous.length > 0 ? 'inferred' : 'family';
}

/**
 * Where the text at (file, index) also appears, by cross-link. A link is kept
 * once per shared path, so it is read through whichever file sharing this
 * message it was recorded on.
 * @returns {{type: string, file: string, index: number}[]}
 */
export function crossRoutes(chart, file, index) {
    const spot = chart.locate(file, index);
    if (!spot) return [];
    const { node, offset } = spot;
    const routes = [];
    for (const link of chart.crossLinks) {
        for (const [here, there] of [[link.a, link.b], [link.b, link.a]]) {
            if (!node.files.includes(here.file)) continue;
            const ahead = node.starts[here.file] + offset - here.index;
            if (ahead < 0 || ahead >= link.length) continue;
            if (chart.locate(there.file, there.index + ahead)?.node === node) continue;
            routes.push({ type: link.type, file: there.file, index: there.index + ahead });
        }
    }
    return routes;
}

/**
 * Places the collapsed (or partly expanded) chart on a shared grid. Rows follow
 * the merged story, the printed number is the message's zero-based ID in its
 * own file, and x is the branch column.
 *
 * @param {object} chart
 * @param {Record<string, object[]>} chats
 * @param {Iterable<string>} [expanded]
 * @param {string|null} [activeFile]
 */
export function layoutChart(chart, chats, expanded = [], activeFile = null) {
    const expandedSet = expanded instanceof Set ? expanded : new Set(expanded || []);
    const laneOf = new Map();
    // Reserve sides at each fork, but assign columns from the inside out.
    // Finish the straight path first so later forks fit inside earlier ones.
    let left = 0;
    let right = 0;
    let nextSide = 1;
    const stack = (chart.roots || []).map((node, index) => ({
        node, side: index ? (index % 2 ? 1 : -1) : 0,
    })).reverse();
    while (stack.length) {
        const { node, side } = stack.pop();
        const lane = side === 0 ? 0 : side > 0 ? ++right : --left;
        let current = node;
        while (current) {
            laneOf.set(current.id, lane);
            let continuation = null;
            for (const id of current.childIds || []) {
                const child = chart.byId.get(id);
                // Secondary parents draw joins but do not position the child.
                if (!child || child.parentId !== current.id) continue;
                if (!continuation && child.kind === 'run') {
                    continuation = child;
                } else {
                    // Keep every descendant on its parent's side of the trunk.
                    stack.push({ node: child, side: side || nextSide });
                    if (!side) nextSide *= -1;
                }
            }
            current = continuation;
        }
    }

    /** @type {Map<string, object>} */
    const dotAt = new Map();
    const dots = [];
    const addDot = (segment, offset) => {
        const key = `${segment.id}:${offset}`;
        if (dotAt.has(key)) return dotAt.get(key);
        const file = activeFile && segment.files.includes(activeFile) ? activeFile : segment.files[0];
        const depth = segment.starts[file] + offset;
        const message = chats?.[file]?.[depth];
        const dot = {
            key,
            segmentId: segment.id,
            offset,
            depth,
            vpos: segment.vstart + offset,
            lane: laneOf.get(segment.id) || 0,
            file,
            name: message?.name || segment.headName || '',
            isUser: Boolean(message?.is_user),
            preview: previewText(message?.mes ?? segment.preview, 140),
            text: message?.mes || '',
            kind: segment.kind,
            files: segment.files,
            joins: offset === 0 && segment.parentIds.length > 1,
        };
        dotAt.set(key, dot);
        dots.push(dot);
        return dot;
    };

    /** @type {{from: string, to: string, join?: boolean}[]} */
    const edges = [];
    for (const segment of chart.nodes || []) {
        const offsets = new Set([0, segment.length - 1]);
        if (expandedSet.has(segment.id)) {
            for (let offset = 0; offset < segment.length; offset += 1) offsets.add(offset);
        }
        let previous = null;
        for (const offset of [...offsets].sort((a, b) => a - b)) {
            const dot = addDot(segment, offset);
            if (previous) edges.push({ from: previous.key, to: dot.key });
            previous = dot;
        }
    }
    for (const segment of chart.nodes || []) {
        for (const id of segment.parentIds) {
            const parent = chart.byId.get(id);
            const edge = { from: `${id}:${parent.length - 1}`, to: `${segment.id}:0` };
            if (id !== segment.parentId) edge.join = true;
            edges.push(edge);
        }
    }

    const positions = [...new Set(dots.map(dot => dot.vpos))].sort((a, b) => a - b);
    const rowOf = new Map(positions.map((position, index) => [position, index]));
    for (const dot of dots) {
        dot.row = rowOf.get(dot.vpos);
    }

    return { dots, edges, laneCount: right - left + 1, rowCount: positions.length };
}

export function buildFlow(chats, activeFile, metas = {}) {
    const source = chats && typeof chats === 'object' ? chats : {};
    const names = Object.keys(source).filter(name => Array.isArray(source[name]) && source[name].length > 0);
    const { related: relatedList, others } = familyOf(source, activeFile, metas);
    if (!activeFile || !source[activeFile]?.length) {
        return { spine: [], forks: [], others: names, related: [] };
    }
    const related = new Set(relatedList);
    const active = source[activeFile];
    const textAt = (file, depth) => normalizeMessageText(source[file][depth]?.mes);

    const spine = active.map((message, depth) => ({
        depth,
        name: message?.name || (message?.is_user ? 'You' : 'Character'),
        isUser: Boolean(message?.is_user),
        preview: previewText(message?.mes, 280),
        swipeCount: Array.isArray(message?.swipes)
            ? message.swipes.filter(swipe => normalizeMessageText(swipe) !== normalizeMessageText(message?.mes)).length
            : 0,
    }));

    /** @type {object[]} */
    const forks = [];
    for (const file of related) {
        if (file === activeFile) {
            continue;
        }
        const messages = source[file];
        let shared = 0;
        const limit = Math.min(active.length, messages.length);
        while (shared < limit && textAt(activeFile, shared) === textAt(file, shared)) {
            shared += 1;
        }
        if (shared === 0) {
            forks.push({
                anchor: 0,
                file,
                kind: 'linked',
                preview: previewText(messages[0]?.mes, 160),
                otherLength: messages.length,
            });
            continue;
        }
        if (shared < messages.length && shared < active.length) {
            forks.push({
                anchor: shared,
                file,
                kind: 'diverges',
                preview: previewText(messages[shared]?.mes, 160),
                otherLength: messages.length,
            });
        } else if (shared === messages.length && messages.length < active.length) {
            forks.push({
                anchor: messages.length - 1,
                file,
                kind: 'ends',
                preview: '',
                otherLength: messages.length,
            });
        } else if (shared === active.length && messages.length > active.length) {
            forks.push({
                anchor: active.length,
                file,
                kind: 'continues',
                preview: previewText(messages[active.length]?.mes, 160),
                otherLength: messages.length,
            });
        } else {
            forks.push({
                anchor: Math.max(0, active.length - 1),
                file,
                kind: 'same',
                preview: '',
                otherLength: messages.length,
            });
        }
    }

    forks.sort((a, b) => a.anchor - b.anchor || a.file.localeCompare(b.file));
    return { spine, forks, others, related: [...related] };
}

export function shiftGraphRange(range, direction, boundStart, boundEnd) {
    const span = Math.max(1, range.depthEnd - range.depthStart);
    let depthStart = range.depthStart + (direction * span);
    if (depthStart < boundStart) {
        depthStart = boundStart;
    }
    let depthEnd = depthStart + span;
    if (depthEnd > boundEnd) {
        depthEnd = boundEnd;
        depthStart = Math.max(boundStart, depthEnd - span);
    }
    return { depthStart, depthEnd };
}
