import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    GRAPH_WINDOW,
    buildChart,
    createMatchCache,
    crossRoutes,
    familyOf,
    buildFlow,
    buildTimeline,
    graphElements,
    layoutChart,
    graphRangeForSegment,
    neighborBranch,
    preferActiveFile,
    queryFragments,
    relationshipOf,
    segmentAt,
    visibleSegmentIds,
} from '../tl_model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(here, '..', 'fixtures', 'chats');

/**
 * @param {string} filePath
 * @returns {object[]}
 */
function readChat(filePath) {
    const messages = [];
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\n/)) {
        if (!line.trim()) {
            continue;
        }
        const row = JSON.parse(line);
        if (row && Object.prototype.hasOwnProperty.call(row, 'mes')) {
            messages.push(row);
        }
    }
    return messages;
}

/**
 * @param {string} dir
 * @returns {Record<string, object[]>}
 */
function readDir(dir) {
    /** @type {Record<string, object[]>} */
    const chats = {};
    for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.jsonl')) {
            continue;
        }
        chats[name] = readChat(path.join(dir, name));
    }
    return chats;
}

function chain(length, label = 'a', swipes = 0) {
    return Array.from({ length }, (_, depth) => ({
        mes: `${label}-${depth}`,
        name: depth % 2 === 0 ? 'Bot' : 'User',
        is_user: depth % 2 === 1,
        swipes: swipes > 0 ? [`${label}-${depth}`, `${label}-${depth}-alt`] : undefined,
    }));
}

test('a long chain is one segment and does not throw', () => {
    const chats = { 'long.jsonl': chain(2000) };
    const timeline = buildTimeline(chats);
    assert.equal(timeline.segments.length, 1);
    assert.equal(timeline.segments[0].depthStart, 0);
    assert.equal(timeline.segments[0].depthEnd, 2000);
    const graph = graphElements(chats, 0, 2000);
    assert.equal(graph.nodes.length, 2000);
    assert.equal(graph.edges.length, 1999);
    assert.equal(new Set(graph.nodes.map(node => node.data.id)).size, 2000);
});

test('identical copies share one segment and one edge per hop', () => {
    const body = chain(100);
    /** @type {Record<string, object[]>} */
    const chats = {};
    for (let i = 0; i < 10; i += 1) {
        chats[`copy-${i}.jsonl`] = body.map(message => ({ ...message }));
    }
    const timeline = buildTimeline(chats);
    assert.equal(timeline.segments.length, 1);
    assert.equal(timeline.segments[0].files.length, 10);
    const graph = graphElements(chats, 0, 100);
    assert.equal(graph.nodes.length, 100);
    assert.equal(graph.edges.length, 99);
});

test('a fork splits into a shared stem and one tail per file', () => {
    const stem = chain(10, 'stem');
    const chats = {
        'a.jsonl': stem.concat(chain(4, 'a')),
        'b.jsonl': stem.map(message => ({ ...message })).concat(chain(2, 'b')),
    };
    const timeline = buildTimeline(chats);
    assert.equal(timeline.segments.length, 3);
    const shared = timeline.segments.find(segment => segment.files.length === 2);
    assert.ok(shared);
    assert.equal(shared.depthStart, 0);
    assert.equal(shared.depthEnd, 10);
    assert.equal(shared.childIds.length, 2);
});

test('a dead checkpoint link does not split, a live one does', () => {
    const messages = chain(6);
    messages[2] = {
        ...messages[2],
        extra: { bookmark_link: 'missing-chat' },
    };
    const dead = buildTimeline({ 'main.jsonl': messages });
    assert.equal(dead.segments.length, 1);

    const liveMessages = chain(6);
    liveMessages[2] = {
        ...liveMessages[2],
        extra: { bookmark_link: 'side.jsonl' },
    };
    const live = buildTimeline({
        'main.jsonl': liveMessages,
        'side.jsonl': chain(1, 'side'),
    });
    const mainSegments = live.segments.filter(segment => segment.files.includes('main.jsonl') && segment.files.length === 1);
    const checkpoint = live.segments.find(segment => segment.checkpoint);
    assert.ok(checkpoint);
    assert.equal(checkpoint.depthEnd, 3);
    assert.equal(checkpoint.checkpoint.name, 'side.jsonl');
    assert.ok(mainSegments.some(segment => segment.depthStart === 3));
});

test('fragment search keeps the ancestor of a hit', () => {
    const chats = {
        'a.jsonl': [
            { mes: 'hello there' },
            { mes: 'unique lantern phrase' },
        ],
    };
    const timeline = buildTimeline(chats);
    assert.deepEqual(queryFragments('  Lantern   phrase lantern '), ['lantern', 'phrase']);
    const visible = visibleSegmentIds(timeline, chats, 'lantern phrase');
    assert.equal(visible.size, 1);
    const miss = visibleSegmentIds(timeline, chats, 'lantern missing');
    assert.equal(miss.size, 0);
});

test('graph window stays inside a long segment and neighbor branch walks forks', () => {
    const stem = chain(10, 'stem');
    const chats = {
        'a.jsonl': stem.concat(chain(400, 'a')),
        'b.jsonl': stem.map(message => ({ ...message })).concat(chain(5, 'b')),
    };
    const timeline = preferActiveFile(buildTimeline(chats), 'a.jsonl');
    const current = segmentAt(timeline, 'a.jsonl', 200);
    assert.ok(current);
    const range = graphRangeForSegment(current, 200, 'a.jsonl');
    assert.equal(range.windowed, true);
    assert.equal(range.depthEnd - range.depthStart, GRAPH_WINDOW);
    assert.ok(range.depthStart <= 200 && 200 < range.depthEnd);

    const next = neighborBranch(timeline, 'a.jsonl', 0, 1);
    assert.ok(next);
    assert.ok(next.depthStart >= 10 || next.files.length === 1);
});

test('collapsed chart keeps message numbers on shared rows', () => {
    const stem = chain(10, 'stem');
    const chats = {
        'parent.jsonl': stem.concat(chain(5, 'more')),
        'branch.jsonl': stem.map(message => ({ ...message })),
    };
    const chart = buildChart(chats, 'parent.jsonl', { 'branch.jsonl': { mainChat: 'parent' } });
    const collapsed = layoutChart(chart, chats, [], 'parent.jsonl');
    const rows = new Map();
    for (const dot of collapsed.dots) {
        const list = rows.get(dot.depth) || [];
        list.push(dot);
        rows.set(dot.depth, list);
    }
    assert.ok(rows.get(0)?.length);
    assert.ok(rows.get(9)?.some(dot => dot.kind === 'end'));
    assert.ok(rows.get(9)?.some(dot => dot.kind === 'run'));
    assert.equal(rows.get(9).every(dot => dot.depth === 9), true);
    const packedStart = collapsed.dots.find(dot => dot.depth === 0).row;
    const packedShared = collapsed.dots.find(dot => dot.depth === 9 && dot.kind === 'run').row;
    assert.equal(packedShared, packedStart + 1);
    const endLane = rows.get(9).find(dot => dot.kind === 'end').lane;
    const sharedLane = rows.get(9).find(dot => dot.kind === 'run').lane;
    assert.notEqual(endLane, sharedLane);

    const tail = chart.nodes.find(node => node.kind === 'run' && node.depthStart === 10);
    const expanded = layoutChart(chart, chats, [tail.id], 'parent.jsonl');
    const endAfter = expanded.dots.find(dot => dot.kind === 'end');
    assert.equal(endAfter.depth, 9);
    assert.equal(endAfter.lane, endLane);
    assert.equal(endAfter.row, expanded.dots.find(dot => dot.depth === 9 && dot.kind === 'run').row);
    const row10 = expanded.dots.find(dot => dot.depth === 10).row;
    const row12 = expanded.dots.find(dot => dot.depth === 12).row;
    assert.equal(row12, row10 + 2);
    assert.ok(expanded.dots.some(dot => dot.depth === 12 && dot.lane === sharedLane));
    assert.equal(expanded.dots.filter(dot => dot.depth === 12).every(dot => dot.lane === sharedLane), true);
});

test('a branch that stops is still a fork on the longer chat', () => {
    const stem = chain(10, 'stem');
    const chats = {
        'parent.jsonl': stem.concat(chain(5, 'more')),
        'branch.jsonl': stem.map(message => ({ ...message })),
        'unrelated.jsonl': chain(4, 'other'),
    };
    const flow = buildFlow(chats, 'parent.jsonl', {
        'branch.jsonl': { mainChat: 'parent' },
    });
    assert.deepEqual(flow.others, ['unrelated.jsonl']);
    const ended = flow.forks.find(fork => fork.file === 'branch.jsonl');
    assert.ok(ended);
    assert.equal(ended.kind, 'ends');
    assert.equal(ended.anchor, 9);

    const fromBranch = buildFlow(chats, 'branch.jsonl', { 'branch.jsonl': { mainChat: 'parent' } });
    const cont = fromBranch.forks.find(fork => fork.file === 'parent.jsonl');
    assert.equal(cont.kind, 'continues');
    assert.equal(cont.anchor, 10);
});

test('a real split hangs off the first message that differs', () => {
    const stem = chain(4, 'stem');
    const chats = {
        'parent.jsonl': stem.concat(chain(3, 'parent')),
        'fork.jsonl': stem.map(message => ({ ...message })).concat(chain(2, 'fork')),
    };
    const flow = buildFlow(chats, 'parent.jsonl', { 'fork.jsonl': { mainChat: 'parent' } });
    const fork = flow.forks.find(item => item.file === 'fork.jsonl');
    assert.equal(fork.kind, 'diverges');
    assert.equal(fork.anchor, 4);
    assert.match(fork.preview, /^fork-0/);
});

test('Papa, Rabbit, and Luna fixtures', () => {
    if (!fs.existsSync(fixtureRoot)) {
        return;
    }
    const papa = readDir(path.join(fixtureRoot, 'Papa'));
    const papaTimeline = buildTimeline(papa);
    const papaShared = papaTimeline.segments.filter(segment => segment.files.length === 3);
    assert.equal(papaShared.length, 1);
    assert.equal(papaShared[0].depthEnd, 1009);
    assert.equal(papaShared[0].childIds.length, 2);
    const papaFiles = new Set(papaTimeline.segments.flatMap(segment => segment.files));
    assert.equal(papaFiles.size, 3);
    assert.ok(papaTimeline.segments.length < 20);

    const luna = readDir(path.join(fixtureRoot, 'Luna Walcott-Fisher'));
    const lunaTimeline = buildTimeline(luna);
    assert.equal(lunaTimeline.segments.length, 1);
    assert.ok(lunaTimeline.segments[0].depthEnd > 1400);

    const rabbit = readDir(path.join(fixtureRoot, 'Rabbit'));
    const rabbitTimeline = buildTimeline(rabbit);
    assert.ok(rabbitTimeline.segments.length > 1);
    const rabbitGraph = graphElements(rabbit, 0, 40);
    const edgeKeys = new Set(rabbitGraph.edges.map(edge => `${edge.data.source}->${edge.data.target}`));
    assert.equal(edgeKeys.size, rabbitGraph.edges.length);
});


test('shared greetings do not connect independent chats; saved links connect the whole family', () => {
    const chats = Object.fromEntries(['parent', 'branch', 'sibling', 'grandchild', 'independent'].map(name => [`${name}.jsonl`, chain(3, 'same')]));
    const metas = {
        'branch.jsonl': { mainChat: 'parent' },
        'sibling.jsonl': { mainChat: 'parent.jsonl' },
        'grandchild.jsonl': { mainChat: 'branch' },
    };
    assert.deepEqual(familyOf(chats, 'independent.jsonl', metas).related, ['independent.jsonl']);
    assert.deepEqual(new Set(familyOf(chats, 'grandchild.jsonl', metas).related), new Set(['parent.jsonl', 'branch.jsonl', 'sibling.jsonl', 'grandchild.jsonl']));
    chats['independent.jsonl'][1].extra = { bookmark_link: 'parent' };
    assert.equal(familyOf(chats, 'independent.jsonl', metas).related.length, 5);
});

test('branch lanes alternate around the main path without sharing lanes', () => {
    const chats = { 'main.jsonl': chain(10, 'stem') };
    const metas = {};
    for (let i = 0; i < 4; i += 1) {
        const file = `branch-${i}.jsonl`;
        chats[file] = chain(3 + i, 'stem').concat(chain(3, `tail-${i}`));
        metas[file] = { mainChat: 'main' };
    }
    const chart = buildChart(chats, 'main.jsonl', metas);
    const { dots } = layoutChart(chart, chats, [], 'main.jsonl');
    assert.equal(dots.find(dot => dot.depth === 0).lane, 0);
    const tails = Object.keys(metas).map(file => dots.find(dot => dot.file === file && dot.text.startsWith('tail-')));
    assert.deepEqual(tails.map(dot => dot.lane), [2, -2, 1, -1]);
});

// ---- Shared storylines (SHARED_STORYLINES.md). Synthetic data only. ----

/** Messages with distinct text; the speaker follows the label so copies keep it. */
function story(label, from, to) {
    return Array.from({ length: to - from + 1 }, (_, i) => {
        const n = from + i;
        return { mes: `${label} ${n}`, name: n % 2 ? 'User' : 'Bot', is_user: n % 2 === 1, send_date: `${label}-${n}` };
    });
}
const copy = messages => messages.map(message => ({ ...message }));
const said = (mes, extra = {}) => ({ mes, name: 'Bot', is_user: false, ...extra });
const userSaid = (mes, extra = {}) => ({ mes, name: 'User', is_user: true, ...extra });
const related = (chats, file, metas) => familyOf(chats, file, metas).related.slice().sort();
const at = (chart, file, index) => chart.locate(file, index).node;
const shared = (chart, a, i, b, j) => at(chart, a, i) === at(chart, b, j)
    && chart.locate(a, i).offset === chart.locate(b, j).offset;

/** A 1–300, B = A 101–200 then its own, C = B 1–150 then its own. */
function abc() {
    const a = story('a', 1, 300);
    const b = copy(a.slice(100, 200)).concat(story('bc', 101, 150), story('b', 151, 170));
    const c = copy(b.slice(0, 150)).concat(story('c', 151, 160));
    return { 'A.jsonl': a, 'B.jsonl': b, 'C.jsonl': c };
}

test('the A/B/C example has the same offsets from any file', () => {
    const chats = abc();
    for (const active of Object.keys(chats)) {
        const chart = buildChart(chats, active);
        assert.deepEqual(chart.related.slice().sort(), ['A.jsonl', 'B.jsonl', 'C.jsonl']);
        const first = at(chart, 'B.jsonl', 0);
        assert.deepEqual(first.files, ['A.jsonl', 'B.jsonl', 'C.jsonl']);
        assert.deepEqual(first.starts, { 'A.jsonl': 100, 'B.jsonl': 0, 'C.jsonl': 0 });
        assert.equal(first.length, 100);
        assert.ok(shared(chart, 'A.jsonl', 199, 'B.jsonl', 99));
        // A's opening is A's alone.
        assert.deepEqual(at(chart, 'A.jsonl', 0).files, ['A.jsonl']);
        assert.deepEqual(first.parentIds, [at(chart, 'A.jsonl', 0).id]);
        // At the first split B and C are one continuation, A the other.
        const next = first.childIds.map(id => chart.byId.get(id).files);
        assert.deepEqual(next, [['B.jsonl', 'C.jsonl'], ['A.jsonl']]);
        assert.deepEqual(at(chart, 'B.jsonl', 100).starts, { 'B.jsonl': 100, 'C.jsonl': 100 });
        assert.equal(at(chart, 'B.jsonl', 100).length, 50);
        assert.equal(at(chart, 'B.jsonl', 100).childIds.length, 2);
    }
});

test('the drawn structure does not depend on the open chat or on load order', () => {
    const chats = abc();
    const shape = (source, active) => {
        const chart = buildChart(source, active);
        const placed = layoutChart(chart, source, [], active);
        return placed.dots.map(dot => `${dot.key}@${dot.lane},${dot.row}`).sort();
    };
    const expected = shape(chats, 'A.jsonl');
    assert.deepEqual(shape(chats, 'B.jsonl'), expected);
    assert.deepEqual(shape(Object.fromEntries(Object.entries(chats).reverse()), 'C.jsonl'), expected);
});

test('a greeting shifts the numbers by one', () => {
    const chats = abc();
    chats['B.jsonl'] = [said('a new greeting'), ...chats['B.jsonl']];
    const chart = buildChart(chats, 'A.jsonl');
    assert.ok(shared(chart, 'A.jsonl', 199, 'B.jsonl', 100));
    assert.deepEqual(at(chart, 'B.jsonl', 0).files, ['B.jsonl']);
});

test('four consecutive matches are not enough, five are', () => {
    const build = n => ({
        'x.jsonl': [userSaid('only x'), ...story('s', 1, n), said('x end')],
        'y.jsonl': [userSaid('only y'), userSaid('more y'), ...story('s', 1, n), said('y end')],
    });
    assert.deepEqual(related(build(4), 'x.jsonl'), ['x.jsonl']);
    assert.deepEqual(related(build(5), 'x.jsonl'), ['x.jsonl', 'y.jsonl']);
    // Five scattered replies do not qualify.
    const scattered = label => story('s', 1, 5).flatMap((message, i) => [{ ...message }, userSaid(`${label} ${i}`)]);
    assert.deepEqual(related({ 'x.jsonl': scattered('x'), 'y.jsonl': scattered('y') }, 'x.jsonl'), ['x.jsonl']);
});

test('greetings do not count, marked opening memories do', () => {
    const pair = opening => ({
        'x.jsonl': [{ ...opening }, ...story('s', 1, 4), said('x end')],
        'y.jsonl': [{ ...opening }, ...story('s', 1, 4), said('y end')],
    });
    assert.equal(related(pair(said('hello')), 'x.jsonl').length, 1);
    assert.equal(related(pair(said('hello', { extra: { crushon: { greeting: true } } })), 'x.jsonl').length, 1);
    assert.equal(related(pair(said('remember', { extra: { crushon: { memory: true } } })), 'x.jsonl').length, 2);
    const chart = buildChart({
        'x.jsonl': [said('hello'), ...story('s', 1, 5), said('x end')],
        'y.jsonl': [said('hello'), ...story('s', 1, 5), said('y end')],
    }, 'x.jsonl');
    // The greeting is still drawn as part of the shared stretch.
    assert.equal(at(chart, 'x.jsonl', 0).length, 6);
});

test('copied history matches across new ids, names, dates and hidden flags', () => {
    const original = story('m', 1, 6);
    const pasted = original.map((message, i) => ({
        ...message,
        name: 'Renamed',
        send_date: 'later',
        mes: `  ${message.mes}\r\n`,
        is_system: i === 2,
        extra: { crushon: { message_id: `new-${i}`, memory: true } },
    }));
    const chats = { 'x.jsonl': original, 'y.jsonl': pasted };
    assert.equal(related(chats, 'x.jsonl').length, 2);
});

test('speaker, punctuation, system events and empty rows break a run', () => {
    const base = story('m', 1, 9);
    const changed = fn => ({ 'x.jsonl': base, 'y.jsonl': base.map((message, i) => (i === 4 ? fn(message) : { ...message })) });
    for (const fn of [
        message => ({ ...message, is_user: !message.is_user }),
        message => ({ ...message, mes: `${message.mes}!` }),
        message => ({ ...message, is_system: true, extra: { type: 'comment' } }),
        message => ({ ...message, mes: '' }),
    ]) {
        assert.equal(related(changed(fn), 'x.jsonl').length, 1);
    }
    // Never stitch across a skipped row, even when both files have it.
    const gap = [...story('g', 1, 3), said('  '), ...story('g', 4, 6)];
    assert.equal(related({ 'x.jsonl': gap, 'y.jsonl': copy(gap) }, 'x.jsonl').length, 1);
});

test('saved links hold for short chats, inherited links and cycles', () => {
    const chats = {
        'main.jsonl': story('m', 1, 3),
        'checkpoint.jsonl': story('m', 1, 2),
        'sibling.jsonl': story('m', 1, 2).concat(said('sib')),
        'listed.jsonl': story('m', 1, 2),
        'other.jsonl': story('m', 1, 3),
    };
    chats['main.jsonl'][1] = { ...chats['main.jsonl'][1], extra: { bookmark_link: 'checkpoint', branches: ['listed', 'gone'] } };
    const metas = { 'checkpoint.jsonl': { mainChat: 'main' }, 'sibling.jsonl': { mainChat: 'checkpoint' }, 'main.jsonl': { mainChat: 'sibling' } };
    assert.deepEqual(related(chats, 'sibling.jsonl', metas), ['checkpoint.jsonl', 'listed.jsonl', 'main.jsonl', 'sibling.jsonl']);
    const chart = buildChart(chats, 'main.jsonl', metas);
    assert.equal(at(chart, 'main.jsonl', 0).files.length, 4);
    assert.equal(relationshipOf(chart, 'main.jsonl', 'listed.jsonl'), 'saved');
    assert.deepEqual(chart.missing.map(item => item.target), ['gone']);
});

test('a saved link alone never draws a split', () => {
    const chart = buildChart({ 'x.jsonl': story('x', 1, 4), 'y.jsonl': story('y', 1, 4) }, 'x.jsonl', { 'y.jsonl': { mainChat: 'x' } });
    assert.equal(chart.related.length, 2);
    assert.equal(chart.roots.length, 2);
    assert.ok(chart.nodes.every(node => node.files.length === 1));
    const { dots } = layoutChart(chart, {}, [], 'x.jsonl');
    assert.equal(new Set(dots.map(dot => `${dot.lane},${dot.row}`)).size, dots.length);
});

test('saved-links-only view ignores content overlap', () => {
    const chart = buildChart(abc(), 'A.jsonl', {}, { infer: false });
    assert.deepEqual(chart.related, ['A.jsonl']);
});

test('a copied middle section keeps both lead-ins and both tails', () => {
    const mid = story('mid', 1, 8);
    const chats = {
        'x.jsonl': [...story('xin', 1, 3), ...mid, ...story('xout', 1, 2)],
        'y.jsonl': [...story('yin', 1, 6), ...copy(mid), ...story('yout', 1, 2)],
    };
    const chart = buildChart(chats, 'x.jsonl');
    const node = at(chart, 'x.jsonl', 3);
    assert.equal(node.length, 8);
    assert.equal(node.parentIds.length, 2);
    assert.equal(node.childIds.length, 2);
    const placed = layoutChart(chart, chats, [], 'x.jsonl');
    assert.equal(placed.edges.filter(edge => edge.join).length, 1);
});

test('identical files and a shorter endpoint share one path', () => {
    const body = story('same', 1, 30);
    const chart = buildChart({ 'one.jsonl': body, 'two.jsonl': copy(body), 'short.jsonl': copy(body.slice(0, 10)) }, 'two.jsonl');
    assert.deepEqual(chart.nodes.filter(node => node.kind === 'run').map(node => [node.length, node.files.length]), [[10, 3], [20, 2]]);
    assert.deepEqual(chart.nodes.filter(node => node.kind === 'end').map(node => node.files), [['short.jsonl']]);
});

test('a shared stretch between two different endings is listed, not rejoined', () => {
    const chats = {
        'x.jsonl': [...story('one', 1, 6), ...story('x', 1, 2), ...story('two', 1, 5), ...story('xend', 1, 2)],
        'y.jsonl': [...story('one', 1, 6), ...story('y', 1, 3), ...story('two', 1, 5), ...story('yend', 1, 2)],
    };
    const chart = buildChart(chats, 'x.jsonl');
    assert.ok(shared(chart, 'x.jsonl', 0, 'y.jsonl', 0));
    assert.ok(!shared(chart, 'x.jsonl', 8, 'y.jsonl', 9));
    assert.deepEqual(chart.crossLinks.map(link => [link.type, link.length, link.a.index, link.b.index]), [['apart', 5, 8, 9]]);
});

test('a copied later half joins a range two other files share, whatever the file names', () => {
    const body = story('s', 1, 12);
    for (const name of ['A.jsonl', 'Z.jsonl']) {
        const chats = { 'B.jsonl': body, 'C.jsonl': copy(body), [name]: copy(body.slice(6)) };
        const chart = buildChart(chats, 'B.jsonl');
        assert.ok(shared(chart, name, 0, 'B.jsonl', 6), name);
        assert.ok(shared(chart, name, 5, 'C.jsonl', 11), name);
        assert.deepEqual(chart.crossLinks, [], name);
    }
});

test('same text elsewhere is reachable from every file on the shared path', () => {
    const a = [...story('one', 1, 8), ...story('x', 1, 2), ...story('two', 1, 6), ...story('xend', 1, 2)];
    const c = [...story('one', 1, 8), ...story('y', 1, 2), ...story('two', 1, 6), ...story('yend', 1, 2)];
    const chart = buildChart({ 'A.jsonl': a, 'B.jsonl': copy(a), 'C.jsonl': c }, 'A.jsonl');
    assert.equal(chart.crossLinks.length, 1);
    for (const file of ['A.jsonl', 'B.jsonl']) {
        assert.deepEqual(crossRoutes(chart, file, 12), [{ type: 'apart', file: 'C.jsonl', index: 12 }], file);
        assert.deepEqual(crossRoutes(chart, file, 9), [], file);
    }
    assert.deepEqual(crossRoutes(chart, 'C.jsonl', 10).map(route => route.index), [10]);
    assert.ok(['A.jsonl', 'B.jsonl'].includes(crossRoutes(chart, 'C.jsonl', 10)[0].file));
});

test('an edited or deleted old message is a detour, not two copies of the chat', () => {
    const original = story('m', 1, 40);
    const edited = copy(original);
    edited[9] = { ...edited[9], mes: 'fixed typo' };
    const chart = buildChart({ 'a.jsonl': original, 'b.jsonl': edited }, 'a.jsonl');
    assert.ok(shared(chart, 'a.jsonl', 0, 'b.jsonl', 0));
    assert.ok(shared(chart, 'a.jsonl', 39, 'b.jsonl', 39));
    assert.deepEqual(at(chart, 'a.jsonl', 9).files, ['a.jsonl']);
    assert.deepEqual(at(chart, 'b.jsonl', 9).files, ['b.jsonl']);
    assert.equal(at(chart, 'a.jsonl', 10).parentIds.length, 2);
    assert.deepEqual(chart.crossLinks, []);

    const deleted = copy(original);
    deleted.splice(9, 1);
    const shorter = buildChart({ 'a.jsonl': original, 'b.jsonl': deleted }, 'a.jsonl');
    assert.ok(shared(shorter, 'a.jsonl', 39, 'b.jsonl', 38));
    assert.equal(at(shorter, 'a.jsonl', 0).childIds.length, 2);
});

test('several edits rejoin even when the last stretch is the shortest, and one side may continue', () => {
    const original = story('m', 1, 40);
    const edited = copy(original);
    edited[20] = { ...edited[20], mes: 'first edit' };
    edited[32] = { ...edited[32], mes: 'second edit' };
    const longer = edited.concat(story('more', 1, 3));
    const chart = buildChart({ 'a.jsonl': original, 'b.jsonl': longer }, 'a.jsonl');
    for (const index of [0, 21, 39]) assert.ok(shared(chart, 'a.jsonl', index, 'b.jsonl', index));
    assert.deepEqual(chart.crossLinks, []);
});

test('contradictory ordering never makes a cycle', () => {
    const p = story('p', 1, 6);
    const q = story('q', 1, 7);
    const chart = buildChart({ 'x.jsonl': [...p, ...q], 'y.jsonl': [...copy(q), ...copy(p)] }, 'x.jsonl');
    assert.equal(chart.crossLinks.length, 1);
    assert.equal(chart.nodes.reduce((sum, node) => sum + (node.kind === 'run' ? node.length : 0), 0), 19);
});

test('a passage repeated in one file lists candidates instead of picking one', () => {
    const passage = story('p', 1, 6).map(({ send_date, ...message }) => message);
    const chats = {
        'x.jsonl': [said('x0'), userSaid('x1'), ...passage, said('x end')],
        'y.jsonl': [userSaid('y0'), ...copy(passage), userSaid('between'), ...copy(passage), said('y end')],
    };
    const chart = buildChart(chats, 'x.jsonl');
    assert.deepEqual(chart.crossLinks.map(link => link.type), ['ambiguous', 'ambiguous']);
    assert.ok(chart.nodes.every(node => node.files.length === 1));
    // Surrounding text settles it.
    chats['x.jsonl'].splice(2, 0, userSaid('between'));
    const settled = buildChart(chats, 'x.jsonl');
    assert.ok(shared(settled, 'x.jsonl', 3, 'y.jsonl', 8));
});

test('files linked only transitively share nothing they do not contain', () => {
    const first = story('first', 1, 8);
    const second = story('second', 1, 8);
    const chart = buildChart({
        'x.jsonl': first,
        'y.jsonl': [...copy(first), ...copy(second)],
        'z.jsonl': [userSaid('z0'), ...copy(second)],
    }, 'x.jsonl');
    assert.equal(chart.related.length, 3);
    assert.ok(chart.nodes.every(node => !(node.files.includes('x.jsonl') && node.files.includes('z.jsonl'))));
});

test('repeated short replies match their copy without blowing up', () => {
    const body = Array.from({ length: 2000 }, (_, i) => (i % 2 ? userSaid('ok') : said('mm')));
    const chart = buildChart({ 'x.jsonl': body, 'y.jsonl': copy(body) }, 'x.jsonl');
    assert.equal(chart.nodes.length, 1);
    assert.equal(chart.nodes[0].length, 2000);
});

test('every drawn message is a real position in its own file', () => {
    const chats = abc();
    const chart = buildChart(chats, 'C.jsonl');
    for (const [file, messages] of Object.entries(chats)) {
        for (let index = 0; index < messages.length; index += 1) {
            const { node, offset } = chart.locate(file, index);
            assert.equal(node.starts[file] + offset, index);
            for (const other of node.files) assert.equal(chats[other][node.starts[other] + offset].mes, messages[index].mes);
        }
    }
});

test('a rebuild on the same cache reuses the chart only while no file changed', () => {
    const original = story('m', 1, 40);
    const chats = { 'a.jsonl': original, 'b.jsonl': copy(original).concat(story('b', 41, 45)) };
    const cache = createMatchCache();
    const first = buildChart(chats, 'a.jsonl', {}, { cache });
    assert.equal(buildChart(chats, 'a.jsonl', {}, { cache }).nodes, first.nodes);
    // An edit arrives as a new array, as index.js copies the open chat.
    const edited = copy(original);
    edited[9] = { ...edited[9], mes: 'fixed typo' };
    const next = { ...chats, 'a.jsonl': edited };
    const rebuilt = buildChart(next, 'a.jsonl', {}, { cache });
    assert.notEqual(rebuilt.nodes, first.nodes);
    assert.deepEqual(at(rebuilt, 'a.jsonl', 9).files, ['a.jsonl']);
    assert.deepEqual(rebuilt.nodes.map(node => [node.id, node.files, node.length]),
        buildChart(next, 'a.jsonl').nodes.map(node => [node.id, node.files, node.length]));
    // Saved links only is its own chart.
    const savedOnly = buildChart(next, 'a.jsonl', {}, { cache, infer: false });
    assert.deepEqual(savedOnly.related, ['a.jsonl']);
});

test('nested forks keep A and F adjacent without crossing earlier splits', () => {
    const c = chain(237, 'main');
    const fork = (base, shared, end, label) => base.slice(0, shared).concat(chain(end - shared, label));
    const a = fork(c, 186, 297, 'a');
    const chats = {
        'C.jsonl': c, 'A.jsonl': a, 'B.jsonl': fork(c, 159, 241, 'b'),
        'D.jsonl': fork(c, 111, 145, 'd'), 'E.jsonl': fork(c, 184, 185, 'e'),
        'F.jsonl': fork(a, 187, 197, 'f'),
    };
    const metas = Object.fromEntries(Object.keys(chats).filter(f => f !== 'C.jsonl').map(f => [f, { mainChat: 'C' }]));
    const chart = buildChart(chats, 'C.jsonl', metas);
    for (const expanded of [[], chart.nodes.map(n => n.id)]) {
        const { dots } = layoutChart(chart, chats, expanded, 'C.jsonl');
        const order = dots.filter(d => d.depth === chats[d.file].length - 1)
            .sort((a, b) => a.lane - b.lane).map(d => d.file[0]).join('');
        assert.equal([...order].sort().join(''), 'ABCDEF');
        // Each shared subtree must occupy one uninterrupted block.
        for (const group of ['AF', 'AFC', 'AFCE', 'AFCEB']) {
            const lanes = [...group].map(file => order.indexOf(file));
            assert.equal(Math.max(...lanes) - Math.min(...lanes) + 1, group.length, order);
        }
    }
});
