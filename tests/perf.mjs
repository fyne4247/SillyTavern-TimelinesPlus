// node --expose-gc tests/perf.mjs [path/to/older/tl_model.mjs]
// Build time, memory and drawn size on generated chats.
import * as current from '../tl_model.js';
import { pathToFileURL } from 'node:url';

const story = (label, n) => Array.from({ length: n }, (_, i) => ({ mes: `${label} ${i} ${'words '.repeat(60)}`, is_user: i % 2 === 1 }));
const long = story('long', 2000);
const scenarios = {
    '2000-message path': { 'a.jsonl': long },
    '20 files, shared history, linked': Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i}.jsonl`, long.map(m => ({ ...m })).concat(story(`tail${i}`, 20))])),
    '20 files, repeated short replies': Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i}.jsonl`,
        Array.from({ length: 2000 }, (_, n) => ({ mes: n % 2 ? 'ok' : 'mm', is_user: n % 2 === 1 })).concat(story(`tail${i}`, 5))])),
};

const models = [['current', current]];
if (process.argv[2]) models.unshift(['baseline', await import(pathToFileURL(process.argv[2]))]);
for (const [scenario, chats] of Object.entries(scenarios)) {
    const metas = Object.fromEntries(Object.keys(chats).map(name => [name, { mainChat: name === '0.jsonl' || !chats['0.jsonl'] ? null : '0' }]));
    const active = Object.keys(chats)[0];
    for (const [label, model] of models) {
        global.gc?.();
        const before = process.memoryUsage().heapUsed;
        const cache = model.createMatchCache?.();
        const start = performance.now();
        const chart = model.buildChart(chats, active, metas, { cache });
        const placed = model.layoutChart(chart, chats, [], active);
        const first = performance.now() - start;
        const again = performance.now();
        model.layoutChart(model.buildChart(chats, active, metas, { cache }), chats, [], active);
        const second = performance.now() - again;
        global.gc?.();
        const heap = (process.memoryUsage().heapUsed - before) / 1e6;
        console.log(`${scenario} | ${label} | build ${first.toFixed(0)} ms | rebuild ${second.toFixed(0)} ms | heap +${heap.toFixed(1)} MB | ${placed.dots.length} dots | ${placed.edges.length} edges`);
    }
}
