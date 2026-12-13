/**
 * Read-only content matching between chat files. Nothing here writes to a
 * message, a chat or its metadata.
 */

/** Consecutive non-greeting messages needed to infer a relationship. */
export const MIN_RUN = 5;
/** A window repeated more often than this in one file is too common to seed a match. */
export const MAX_REPEAT = 8;

/**
 * @param {unknown} mes
 * @returns {string}
 */
export function comparisonText(mes) {
    return String(mes ?? '').replace(/\r\n?/g, '\n').trim();
}

/** A real system event, as opposed to dialogue that was hidden from the prompt. */
function isSystemEvent(message) {
    return Boolean(message?.is_system) && (Boolean(message.extra?.type) || message.name === 'SillyTavern System');
}

function isMarkedMemory(message) {
    return message?.extra?.crushon?.memory === true;
}

/**
 * Greetings take part in a shared stretch but never count towards MIN_RUN.
 * @param {object} message
 * @param {number} index
 */
export function isGreeting(message, index) {
    if (isMarkedMemory(message)) return false;
    const extra = message?.extra;
    if (extra?.greeting === true || extra?.crushon?.greeting === true || extra?.crushon?.source === 'character_greeting') {
        return true;
    }
    return index === 0 && !message?.is_user;
}

/**
 * Tokenises chats and remembers pair results. Entries are keyed by the message
 * array, so a reloaded file is read again. Keep one cache per character card.
 */
export function createMatchCache() {
    return { ids: new Map(), files: new WeakMap(), pairs: new WeakMap() };
}

export function fileInfo(cache, messages) {
    let info = cache.files.get(messages);
    if (info && info.length === messages.length) return info;
    const length = messages.length;
    const exact = new Int32Array(length);
    const tokens = new Int32Array(length).fill(-1);
    const counted = new Uint8Array(length);
    const source = new Array(length);
    const stamp = new Array(length);
    const intern = (key) => {
        let id = cache.ids.get(key);
        if (id === undefined) {
            id = cache.ids.size;
            cache.ids.set(key, id);
        }
        return id;
    };
    for (let index = 0; index < length; index += 1) {
        const message = messages[index];
        const text = comparisonText(message?.mes);
        const role = isSystemEvent(message) ? 's' : message?.is_user ? 'u' : 'c';
        exact[index] = intern(`${role}\u0000${text}`);
        if (typeof message?.mes === 'string' && text && role !== 's') {
            tokens[index] = exact[index];
            counted[index] = isGreeting(message, index) ? 0 : 1;
        }
        source[index] = message?.extra?.crushon?.message_id ?? message?.extra?.message_id ?? null;
        stamp[index] = message?.send_date || null;
    }
    const windows = new Map();
    let usable = 0;
    for (let index = 0; index < length; index += 1) {
        usable = tokens[index] < 0 ? 0 : usable + 1;
        if (usable < MIN_RUN) continue;
        const start = index - MIN_RUN + 1;
        const key = tokens.subarray(start, index + 1).join(',');
        const list = windows.get(key);
        if (list) list.push(start);
        else windows.set(key, [start]);
    }
    info = { length, exact, tokens, counted, source, stamp, windows };
    cache.files.set(messages, info);
    return info;
}

/**
 * Maximal consecutive runs shared by two files.
 * @returns {{ runs: {a: number, b: number, length: number, score: number, agree: number}[], crowded: boolean }}
 */
export function pairRuns(cache, infoA, infoB) {
    let inner = cache.pairs.get(infoA);
    if (!inner) cache.pairs.set(infoA, inner = new WeakMap());
    const known = inner.get(infoB);
    if (known) return known;

    /** @type {Map<number, number[]>} diagonal (b - a) to seed starts in a */
    const diagonals = new Map();
    let crowded = false;
    for (const [key, startsA] of infoA.windows) {
        const startsB = infoB.windows.get(key);
        if (!startsB) continue;
        if (startsA.length > MAX_REPEAT || startsB.length > MAX_REPEAT) {
            crowded = true;
            continue;
        }
        for (const a of startsA) {
            for (const b of startsB) {
                const list = diagonals.get(b - a);
                if (list) list.push(a);
                else diagonals.set(b - a, [a]);
            }
        }
    }

    const same = (a, b) => infoA.tokens[a] >= 0 && infoA.tokens[a] === infoB.tokens[b];
    const runs = [];
    const measure = (a, b, length) => {
        let score = 0;
        let agree = 0;
        for (let k = 0; k < length; k += 1) {
            if (infoA.counted[a + k] && infoB.counted[b + k]) score += 1;
            if ((infoA.source[a + k] !== null && infoA.source[a + k] === infoB.source[b + k])
                || (infoA.stamp[a + k] !== null && infoA.stamp[a + k] === infoB.stamp[b + k])) agree += 1;
        }
        if (score >= MIN_RUN) runs.push({ a, b, length, score, agree });
    };

    // Aligned files are always compared, so a chat made of repeated lines still matches its copy.
    const limit = Math.min(infoA.length, infoB.length);
    for (let start = 0; start < limit;) {
        if (!same(start, start)) {
            start += 1;
            continue;
        }
        let end = start + 1;
        while (end < limit && same(end, end)) end += 1;
        measure(start, start, end - start);
        start = end;
    }

    for (const [offset, starts] of diagonals) {
        if (offset === 0) continue;
        starts.sort((x, y) => x - y);
        let covered = -1;
        for (const seed of starts) {
            if (seed < covered) continue;
            let start = seed;
            while (start > 0 && start + offset > 0 && same(start - 1, start - 1 + offset)) start -= 1;
            let end = seed + MIN_RUN;
            while (end < infoA.length && end + offset < infoB.length && same(end, end + offset)) end += 1;
            covered = end;
            measure(start, start + offset, end - start);
        }
    }

    const result = { runs, crowded };
    inner.set(infoB, result);
    return result;
}

/**
 * Picks the runs of one pair that can be trusted. Equally good runs that claim
 * the same messages are all reported as candidates instead of choosing one.
 */
export function resolveRuns(runs) {
    const ordered = runs.slice().sort((x, y) => y.score - x.score || y.agree - x.agree || x.a - y.a || x.b - y.b);
    const overlaps = (x, y) => (x.a < y.a + y.length && y.a < x.a + x.length)
        || (x.b < y.b + y.length && y.b < x.b + x.length);
    const chosen = [];
    const ambiguous = [];
    for (let i = 0; i < ordered.length;) {
        let end = i + 1;
        while (end < ordered.length && ordered[end].score === ordered[i].score && ordered[end].agree === ordered[i].agree) end += 1;
        const open = ordered.slice(i, end).filter(run => !chosen.some(other => overlaps(run, other))
            && !ambiguous.some(other => overlaps(run, other)));
        for (const run of open) {
            (open.some(other => other !== run && overlaps(run, other)) ? ambiguous : chosen).push(run);
        }
        i = end;
    }
    return { chosen, ambiguous };
}
