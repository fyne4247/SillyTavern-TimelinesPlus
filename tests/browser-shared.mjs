// Run with Playwright and a jQuery file:
//   JQUERY_PATH=/path/to/jquery.min.js node tests/browser-shared.mjs
// Loads index.js against stand-ins for SillyTavern. Generated messages only.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
assert.ok(process.env.JQUERY_PATH, 'Set JQUERY_PATH to a jQuery build');
const root = '/scripts/extensions/third-party/tl/';
const extensionFiles = new Set(['index.js', 'tl_view.js', 'tl_model.js', 'tl_match.js', 'tl_utils.js', 'tl_style.css', 'timeline.html']);

const story = (label, from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({
    mes: `${label} ${from + i}`, name: (from + i) % 2 ? 'You' : 'Character', is_user: (from + i) % 2 === 1, send_date: `${label}-${from + i}`,
}));
const a = story('a', 1, 300);
const b = a.slice(100, 200).concat(story('bc', 101, 150), story('b', 151, 170));
const c = b.slice(0, 150).concat(story('c', 151, 160));
b[120] = { ...b[120], swipes: ['bc 121', 'another reply'], swipe_id: 0 };
const library = () => structuredClone({ A: a, B: b, C: c });

let files = library();
const requests = [];
const stubs = {
    '/script.js': `
        const listeners = {};
        export const event_types = { CHAT_CHANGED: 'chat', MESSAGE_EDITED: 'edited', MESSAGE_SWIPED: 'swiped', APP_READY: 'ready', CHAT_DELETED: 'deleted' };
        export const eventSource = { on(n, f) { (listeners[n] ||= []).push(f); }, async emit(n, x) { for (const f of listeners[n] || []) f(x); } };
        export const getThumbnailUrl = () => '';
        export const user_avatar = '';
        export async function openCharacterChat(name) {
            st.opens.push(name);
            if (st.failOpen) return;
            await st.load(name);
            await eventSource.emit('chat');
        }
        export function addOneMessage() {}
        export async function showMoreMessages() {}`,
    '/scripts/extensions.js': `export const getContext = () => ({
        chatId: st.chatId, chat: st.chat, characterId: st.characterId, chatMetadata: {},
        characters: { 0: { avatar: 'card.png', name: 'Card' }, 1: { avatar: 'two.png', name: 'Two' } },
        extensionSettings: st.settings, getRequestHeaders: () => ({}), saveSettingsDebounced() {}, saveChat() {} });`,
    '/scripts/power-user.js': 'export const power_user = { lazy_load: 100 };',
    '/scripts/bookmarks.js': `
        export async function createBranch(id) { st.calls.push(['branch', st.chatId, id]); return st.chatId; }
        export async function createNewBookmark(id, o) { st.calls.push(['checkpoint', st.chatId, id, o.forceName]); }`,
    '/scripts/slash-commands.js': 'export function registerSlashCommand(name, handler) { st.slash = handler; }',
    '/scripts/tokenizers.js': 'export const getTokenCount = () => 0;',
    '/scripts/utils.js': 'export const debounce = fn => fn;',
};
const page0 = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${root}tl_style.css">
<style>body{margin:0;background:#1e2235;color:#ddd;font:16px Arial}button{color:inherit;background:transparent;border:1px solid #454d68}#chat{width:600px;height:800px;overflow:auto}</style>
<div id="chat"></div><div id="extensionsMenu"></div><div id="extensions_settings"></div>
<script src="/jquery.js"></script>
<script>
window.st = { chatId: 'A', chat: [], characterId: '0', settings: {}, opens: [], calls: [], warnings: [], failOpen: false };
window.toastr = { warning: m => st.warnings.push(m), success() {}, error() {} };
window.prompt = () => 'mark';
st.load = async name => {
    const rows = await (await fetch('/api/chats/get', { method: 'POST', body: JSON.stringify({ file_name: name, peek: true }) })).json();
    st.chatId = name; st.chat = rows.slice(1);
    const chat = document.querySelector('#chat');
    chat.replaceChildren(...st.chat.map((m, i) => {
        const div = document.createElement('div'); div.className = 'mes'; div.setAttribute('mesid', i); div.textContent = m.mes;
        const edit = document.createElement('div'); edit.className = 'mes_edit';
        edit.addEventListener('click', () => st.calls.push(['edit', st.chatId, i]));
        div.append(edit); return div;
    }));
    if (Number.isInteger(st.omitMessageId)) {
        chat.querySelector('[mesid="' + st.omitMessageId + '"]')?.remove();
        const more = document.createElement('button');
        more.id = 'show_more_messages';
        chat.append(more);
    }
};
</script>
<script type="module">await st.load('A'); await import('${root}index.js'); st.ready = true;</script>`;

const server = createServer(async (req, res) => {
    const send = (type, body) => { res.setHeader('Content-Type', type); res.end(body); };
    if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        requests.push(req.url);
        const body = JSON.parse(raw || '{}');
        if (req.url === '/api/characters/chats') {
            return send('application/json', JSON.stringify(Object.keys(files).map(name => ({ file_name: `${name}.jsonl`, file_size: `${files[name].length}`, last_mes: 'x' }))));
        }
        if (req.url === '/api/chats/get') return send('application/json', JSON.stringify([{ chat_metadata: {} }, ...files[body.file_name]]));
        res.writeHead(500).end();
        return;
    }
    if (req.url === '/') return send('text/html', page0);
    if (req.url === '/jquery.js') return send('text/javascript', await readFile(process.env.JQUERY_PATH));
    if (stubs[req.url]) return send('text/javascript', stubs[req.url]);
    const name = req.url.startsWith(root) ? req.url.slice(root.length) : '';
    if (!extensionFiles.has(name)) { res.writeHead(404).end(); return; }
    send(name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html', await readFile(new URL(`../${name}`, import.meta.url)));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE } : {}) });

try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.st?.ready && st.slash);

    const who = page.locator('.tlp-bubble > .tlp-who');
    const picker = page.locator('.tlp-branch-picker select');
    const act = name => page.locator('.tlp-actions').getByRole('button', { name, exact: true });
    const openTimeline = async () => {
        await page.evaluate(() => st.slash(null, ''));
        await page.waitForFunction(() => /3|forks/.test(document.querySelector('.tlp-status')?.textContent || '')
            && !/Load/.test(document.querySelector('.tlp-status').textContent));
    };
    const dot = (number, file = 'A') => page.getByRole('button', { name: new RegExp(`message ${number} of ${file}(,|$)`) });
    const pickB = async () => {
        await dot(199).first().click();
        await who.waitFor();
        assert.match(await who.textContent(), /· 199$/);
        assert.deepEqual(await picker.locator('option').allTextContents(), ['A · 199 (open)', 'B · 99', 'C · 99']);
        await picker.selectOption('B.jsonl');
        assert.match(await who.textContent(), /· 99$/);
    };
    const reset = async () => {
        await page.evaluate(async () => { await st.load('A'); st.calls.length = 0; });
        await openTimeline();
    };

    await openTimeline();
    // Current marker sits on A's last message only.
    assert.equal(await page.locator('.tlp-dot.is-current').count(), 1);
    assert.match(await page.locator('.tlp-dot.is-current').getAttribute('aria-label'), /message 299 of A/);
    assert.equal(await page.locator('.tlp-dot.is-current .tlp-num').textContent(), '299');

    // At A 100, the copied history begins at message 0 in B and C.
    await dot(100).first().click();
    await who.waitFor();
    assert.deepEqual(await picker.locator('option').allTextContents(), ['A · 100 (open)', 'B · 0', 'C · 0']);
    await picker.selectOption('B.jsonl');
    assert.match(await who.textContent(), /· 0$/);
    await act('Close').click();

    // The first split offers both continuations; choosing B's selects B 100.
    await pickB();
    assert.equal(await page.locator('.tlp-route').count(), 2);
    assert.match(await page.locator('.tlp-route', { hasText: 'A · message' }).textContent(), /^A · message 200 · /);
    const bRoute = page.locator('.tlp-route', { hasText: 'B, C' });
    assert.match(await bRoute.textContent(), /^B, C · message 100 — bc 101/);
    await bRoute.click();
    assert.match(await who.textContent(), /· 100$/);
    assert.equal(await picker.inputValue(), 'B.jsonl');
    await act('Open').click();
    await page.waitForFunction(() => st.chatId === 'B' && !document.body.classList.contains('tlp-dock-open'));
    assert.equal(await page.evaluate(() => st.chat[100].mes), 'bc 101');

    // Reopening on B keeps the structure and moves the marker; then back to A.
    await openTimeline();
    assert.match(await page.locator('.tlp-dot.is-current').getAttribute('aria-label'), /message 169 of B/);
    assert.equal(await dot(99, 'B').first().locator('.tlp-num').textContent(), '99');
    await reset();

    // All four actions receive B and index 99.
    for (const [name, expected] of [['Open', null], ['Fork', 'branch'], ['Edit', 'edit'], ['Checkpoint', 'checkpoint']]) {
        await reset();
        await pickB();
        await act(name).click();
        await page.waitForFunction(kind => st.chatId === 'B' && (!kind || st.calls.some(call => call[0] === kind)), expected);
        assert.equal(await page.evaluate(() => st.opens.at(-1)), 'B');
        if (expected) assert.deepEqual((await page.evaluate(() => st.calls))[0].slice(1, 3), ['B', 99]);
    }

    // A failed switch runs nothing on the open chat.
    for (const name of ['Open', 'Fork', 'Edit', 'Checkpoint']) {
        await reset();
        await pickB();
        await page.evaluate(() => { st.failOpen = true; st.warnings.length = 0; });
        await act(name).click();
        await page.waitForFunction(() => st.warnings.length === 1);
        await page.locator('#tlpDock .tlp-dot').first().waitFor();
        assert.deepEqual(await page.evaluate(() => st.calls), []);
        assert.equal(await page.evaluate(() => st.chatId), 'A');
        await page.evaluate(() => { st.failOpen = false; });
    }

    // The history loader could not reveal the selected message; the warning uses its ID.
    await reset();
    await pickB();
    await page.evaluate(() => { st.omitMessageId = 99; st.warnings.length = 0; });
    await act('Open').click();
    await page.waitForFunction(() => st.warnings.length === 1);
    assert.deepEqual(await page.evaluate(() => st.warnings), ["Couldn't scroll to message 99."]);
    await page.locator('#tlpDock .tlp-dot').first().waitFor();
    await page.evaluate(() => { delete st.omitMessageId; });

    // A message that changed since it was selected is refused.
    await reset();
    await pickB();
    files.B[99].mes = 'rewritten';
    await page.evaluate(() => { st.warnings.length = 0; });
    await act('Fork').click();
    await page.waitForFunction(() => st.warnings.length === 1);
    assert.deepEqual(await page.evaluate(() => st.calls), []);

    // A greeting in B shifts its numbers by one.
    files = library();
    files.B.unshift({ mes: 'hello', name: 'Character', is_user: false });
    await reset();
    await dot(199).first().click();
    await who.waitFor();
    assert.deepEqual(await picker.locator('option').allTextContents(), ['A · 199 (open)', 'B · 100', 'C · 99']);
    await picker.selectOption('B.jsonl');
    assert.match(await who.textContent(), /· 100$/);

    // Keyboard, saved-links-only, zoom and both panel modes.
    files = library();
    await reset();
    await page.keyboard.press('Escape');
    await dot(199).first().focus();
    await page.keyboard.press('Enter');
    await who.waitFor();
    await page.locator('.tlp-route').first().focus();
    await page.keyboard.press('Enter');
    await who.waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
    const full = await page.locator('.tlp-dot').count();
    const toggle = page.getByRole('button', { name: 'Saved links only', exact: true });
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.ok(await page.locator('.tlp-dot').count() < full);
    await toggle.click();
    assert.equal(await page.locator('.tlp-dot').count(), full);
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    assert.equal(await page.locator('.tlp-board').evaluate(e => e.style.transform), 'scale(1.2)');
    await page.getByRole('button', { name: 'Pop out', exact: true }).click();
    await dot(199).first().click();
    await who.waitFor();
    assert.equal(await page.locator('#networkContainer .tlp-route').count(), 2);
    if (process.env.TIMELINE_SCREENSHOT) await page.screenshot({ path: process.env.TIMELINE_SCREENSHOT });
    await page.getByRole('button', { name: 'Dock', exact: true }).click();
    assert.equal(await page.locator('#tlpDock .tlp-route').count(), 2);

    // Fast card switching: nothing from the first card survives.
    files = { X: story('x', 1, 20), Y: story('y', 1, 20) };
    await page.evaluate(async () => { st.characterId = '1'; await st.load('X'); st.slash(null, ''); });
    await page.waitForFunction(() => /^X/.test(document.querySelector('.tlp-status').textContent));
    await page.waitForTimeout(600);
    assert.equal(await page.locator('.tlp-bubble').count(), 0);
    assert.deepEqual(await page.locator('.tlp-file option').allTextContents(), ['X', 'Y']);

    // Twenty chats sharing a long history: one shared path, not every pair.
    const long = story('long', 1, 2000);
    files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`L${String(i).padStart(2, '0')}`, long.concat(story(`tail${i}`, 1, 10))]));
    await page.evaluate(async () => { st.characterId = '0'; await st.load('L00'); });
    const timing = await page.evaluate(async () => {
        const start = performance.now();
        st.slash(null, 'r');
        await new Promise(requestAnimationFrame);
        const paint = performance.now() - start;
        while (!/forks/.test(document.querySelector('.tlp-status').textContent) || /Load/.test(document.querySelector('.tlp-status').textContent)) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        return { firstPaint: Math.round(paint), total: Math.round(performance.now() - start) };
    });
    const drawn = { dots: await page.locator('.tlp-dot').count(), lines: await page.locator('.tlp-wires line').count() };
    assert.equal(drawn.dots, 42);
    assert.equal(drawn.lines, 41);
    console.log(JSON.stringify({ ...timing, ...drawn }));

    // Read only: the only requests were the two reads.
    assert.deepEqual([...new Set(requests)].sort(), ['/api/characters/chats', '/api/chats/get']);
    assert.deepEqual(errors, []);
    console.log('PASS: zero-based branch and continuation labels, B at A 199 reaches all four actions as index 99, failed and stale opens do nothing, missing-message warning, greeting offset, keyboard, saved-links view, zoom, dock and pop-out, card switch, 20-file history, reads only');
} finally {
    await browser.close();
    server.close();
}
