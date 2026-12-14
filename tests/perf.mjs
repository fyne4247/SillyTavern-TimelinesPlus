// node --expose-gc tests/perf.mjs [path/to/older/tl_model.mjs] [name filter]
// Build time, memory and drawn size on generated chats.
// "build" is a first build with an empty cache, "rebuild" the same chats again,
// "new message" a rebuild after one more message in the open chat.
import * as current from '../tl_model.js';
import { pathToFileURL } from 'node:url';

const story = (label, n) => Array.from({ length: n }, (_, i) => ({ mes: `${label} ${i} ${'words '.repeat(60)}`, is_user: i % 2 === 1 }));
const long = story('long', 2000);

/**
 * Branches of one chat, each a copy of its history up to a different message
 * plus a short continuation of its own. `edits` old messages of each copy are
 * changed, as after fixing a typo and branching again.
 */
function branches(length, count, edits = 0) {
    const base = story('main', length);
    const chats = { '0.jsonl': base };
    for (let i = 1; i < count; i += 1) {
        const cut = length - ((i * 7) % Math.floor(length / 2));
        const copy = base.slice(0, cut).map(m => ({ ...m }));
        for (let e = 0; e < edits; e += 1) {
            const at = 10 + ((i * 37 + e * 131) % (cut - 20));
            copy[at] = { ...copy[at], mes: `edited ${i} ${e}` };
        }
        chats[`${i}.jsonl`] = copy.concat(story(`tail${i}`, 10));
    }
    return chats;
}

// Linked: every other file names the first as its parent chat, as SillyTavern's own branches do.
const scenarios = {
    '2000-message path': [{ 'a.jsonl': long }, true],
    '20 files, shared history, linked': [Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i}.jsonl`, long.map(m => ({ ...m })).concat(story(`tail${i}`, 20))])), true],
    '20 files, repeated short replies': [Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i}.jsonl`,
        Array.from({ length: 2000 }, (_, n) => ({ mes: n % 2 ? 'ok' : 'mm', is_user: n % 2 === 1 })).concat(story(`tail${i}`, 5))])), true],
    // Many branches
    '100 branches of 1000, linked': [branches(1000, 100), true],
    '100 branches of 1000, unlinked copies': [branches(1000, 100), false],
    '40 branches of 2000, unlinked copies': [branches(2000, 40), false],
    '40 branches of 2000, one old edit each, linked': [branches(2000, 40, 1), true],
    '20 copies of 2000, 10 old edits each, unlinked': [branches(2000, 20, 10), false],
};

const models = [['current', current]];
if (process.argv[2]) models.unshift(['baseline', await import(pathToFileURL(process.argv[2]))]);
const filter = process.argv[3] || '';
for (const [scenario, [chats, linked]] of Object.entries(scenarios)) {
    if (!scenario.includes(filter)) continue;
    const active = Object.keys(chats)[0];
    const metas = Object.fromEntries(Object.keys(chats).map(name => [name, { mainChat: !linked || name === active ? null : active.replace(/\.jsonl$/, '') }]));
    for (const [label, model] of models) {
        global.gc?.();
        const before = process.memoryUsage().heapUsed;
        const cache = model.createMatchCache?.();
        const start = performance.now();
        const chart = model.buildChart(chats, active, metas, { cache });
        const placed = model.layoutChart(chart, chats, [], active);
        const build = performance.now() - start;
        const again = performance.now();
        model.layoutChart(model.buildChart(chats, active, metas, { cache }), chats, [], active);
        const rebuild = performance.now() - again;
        const grown = { ...chats, [active]: chats[active].concat(story('new', 1)) };
        const added = performance.now();
        model.layoutChart(model.buildChart(grown, active, metas, { cache }), grown, [], active);
        const message = performance.now() - added;
        global.gc?.();
        const heap = (process.memoryUsage().heapUsed - before) / 1e6;
        console.log(`${scenario} | ${label} | build ${build.toFixed(0)} ms | rebuild ${rebuild.toFixed(0)} ms | new message ${message.toFixed(0)} ms | heap +${heap.toFixed(1)} MB | ${placed.dots.length} dots | ${placed.edges.length} edges`);
    }
}
