// Starts both web viewer servers as they run in production and talks to them over the network.
// Run: node --test webviewer/test/   (after npm ci in client/ and npm install in server/)
const assert = require('node:assert');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const { once } = require('node:events');
const { test } = require('node:test');

const CLIENT = path.join(__dirname, '..', 'client');
const SERVER = path.join(__dirname, '..', 'server');
const WebSocket = createRequire(path.join(SERVER, 'package.json'))('ws');

async function freePort() {
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    await once(probe, 'close');
    return port;
}

// Starts a server and resolves when it prints `ready`. It is stopped when the test ends.
async function start(t, cwd, args, env, ready) {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env } });
    t.after(() => child.kill());
    let output = '';
    await new Promise((resolve, reject) => {
        const read = chunk => { output += chunk; if (output.includes(ready)) resolve(); };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.on('exit', code => reject(new Error(`stopped with ${code} before it was ready:\n${output}`)));
    });
    return child;
}

async function startVisualiser(t) {
    const port = await freePort();
    const child = await start(t, SERVER, ['-r', path.join(__dirname, 'fake-pg.js'), 'visualiser.js'],
        { WS_PORT: String(port) }, 'WebSocket listening');
    return { child, port };
}

async function connect(t, port) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    t.after(() => ws.terminate());
    await once(ws, 'open');
    return ws;
}

test('the web client is served with its security policy', async t => {
    const port = await freePort();
    await start(t, CLIENT, ['clientserver.js'], { PORT: String(port) }, 'Listening on');
    const base = `http://127.0.0.1:${port}`;

    const page = await fetch(`${base}/`);
    assert.strictEqual(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.strictEqual((await fetch(`${base}/visualiser.js`)).status, 200);
    assert.strictEqual((await fetch(`${base}/no-such-file`)).status, 404);
});

test('a connected client receives geometry frames', { timeout: 30000 }, async t => {
    const { port } = await startVisualiser(t);
    const ws = await connect(t, port);
    const [data] = await once(ws, 'message');
    assert.deepStrictEqual(JSON.parse(data), { points: [], lines: [], glyphs: [] });
});

// Each hostile client must lose its own connection, while a client that was connected
// before keeps receiving frames and a new client can still connect.
const hostile = {
    'a frame that breaks the protocol': async socket => {
        socket.write(Buffer.from([0xf1, 0x80, 0, 0, 0, 0])); // reserved bits set
    },
    'a message in very many tiny fragments': async socket => {
        const next = Buffer.from([0x00, 0x81, 0, 0, 0, 0, 0x61]); // continuation, one byte
        socket.write(Buffer.from([0x01, 0x81, 0, 0, 0, 0, 0x61])); // text, not final
        for (let i = 0; i < 100 && !socket.destroyed; i++) {
            socket.write(Buffer.concat(Array(1000).fill(next)));
        }
    },
    'pings from a client that never reads the replies': async socket => {
        socket.pause();
        const ping = Buffer.concat([Buffer.from([0x89, 0xfd, 0, 0, 0, 0]), Buffer.alloc(125)]);
        const block = Buffer.concat(Array(1000).fill(ping));
        for (let i = 0; i < 400 && !socket.destroyed; i++) {
            if (!socket.write(block)) {
                await Promise.race([once(socket, 'drain'), once(socket, 'close')]).catch(() => {});
            }
        }
    },
};

for (const [name, attack] of Object.entries(hostile)) {
    test(`${name}: only that client is dropped`, { timeout: 60000 }, async t => {
        const { child, port } = await startVisualiser(t);
        const bystander = await connect(t, port);
        const bad = await connect(t, port);
        bad.on('error', () => {});
        const { _socket: socket } = bad;
        const closed = new Promise(resolve => socket.on('close', resolve));
        await attack(socket);
        await closed;

        assert.strictEqual(bystander.readyState, WebSocket.OPEN);
        const [frame] = await once(bystander, 'message');
        assert.deepStrictEqual(JSON.parse(frame), { points: [], lines: [], glyphs: [] });
        await connect(t, port);
        assert.strictEqual(child.exitCode, null);
    });
}
