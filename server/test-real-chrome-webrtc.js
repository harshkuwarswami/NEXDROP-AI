/**
 * Real Headless Chrome Two-Context WebRTC + Socket.IO E2E Verification Test
 *
 * Uses two isolated Chrome browser contexts (separate localStorage & deviceIds)
 * communicating through the real Express + Socket.IO server and real browser
 * RTCPeerConnection + RTCDataChannel + IndexedDB ChunkStore.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TEST_PORT = 4105;
const CDP_PORT = 9229;

let passed = 0;
function pass(msg) {
    console.log(`[PASS] ${msg}`);
    passed++;
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function httpGetJson(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => {
                try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
            });
        }).on('error', reject);
    });
}

class CdpClient {
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.id = 1;
        this.pending = new Map();
        this.ws = null;
    }

    async connect() {
        this.ws = new WebSocket(this.wsUrl);
        this.ws.addEventListener('message', (evt) => {
            const msg = JSON.parse(typeof evt.data === 'string' ? evt.data : evt.data.toString());
            if (msg.id && this.pending.has(msg.id)) {
                const { resolve, reject } = this.pending.get(msg.id);
                this.pending.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                else resolve(msg.result);
            }
        });
        await new Promise((resolve, reject) => {
            this.ws.addEventListener('open', resolve, { once: true });
            this.ws.addEventListener('error', (e) => reject(new Error('CDP WebSocket error')), { once: true });
        });
    }

    send(method, params = {}, sessionId = undefined) {
        return new Promise((resolve, reject) => {
            const msgId = this.id++;
            this.pending.set(msgId, { resolve, reject });
            const payload = { id: msgId, method, params };
            if (sessionId) payload.sessionId = sessionId;
            this.ws.send(JSON.stringify(payload));
        });
    }

    async evalInPage(sessionId, expression) {
        const res = await this.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true
        }, sessionId);
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.text + ': ' + (res.exceptionDetails.exception?.description || ''));
        }
        return res.result?.value;
    }

    close() {
        try { this.ws?.close(); } catch (e) {}
    }
}

async function waitFor(fn, timeoutMs = 15000, intervalMs = 150, label = 'condition') {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const val = await fn();
        if (val) return val;
        await sleep(intervalMs);
    }
    throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`);
}

async function run() {
    console.log('======================================================================');
    console.log('   NEXDROP REAL CHROME TWO-CONTEXT WEBRTC & FILE TRANSFER E2E TEST    ');
    console.log('======================================================================\n');

    if (!fs.existsSync(CHROME_BIN)) {
        throw new Error(`Google Chrome binary not found at ${CHROME_BIN}`);
    }

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexdrop-chrome-'));
    const serverProc = spawn('node', [path.join(__dirname, 'src/index.js')], {
        env: {
            ...process.env,
            PORT: String(TEST_PORT),
            ENABLE_HTTPS: 'false',
            CORS_ORIGIN: '*'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });

    let chromeProc = null;
    let cdp = null;

    try {
        // Wait for server health
        await waitFor(async () => {
            try {
                const h = await httpGetJson(`http://127.0.0.1:${TEST_PORT}/api/health`);
                return h.status === 'healthy';
            } catch (e) { return false; }
        }, 10000, 200, 'NexDrop server startup');
        pass(`Local signaling & web server live on http://127.0.0.1:${TEST_PORT}`);

        chromeProc = spawn(CHROME_BIN, [
            '--headless=new',
            `--remote-debugging-port=${CDP_PORT}`,
            `--user-data-dir=${userDataDir}`,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-gpu',
            'about:blank'
        ], { stdio: ['ignore', 'pipe', 'pipe'] });

        const versionInfo = await waitFor(async () => {
            try {
                return await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/version`);
            } catch (e) { return null; }
        }, 10000, 200, 'Chrome CDP endpoint');

        cdp = new CdpClient(versionInfo.webSocketDebuggerUrl);
        await cdp.connect();

        // Create two isolated browser contexts (separate localStorage = two distinct devices)
        const ctxA = (await cdp.send('Target.createBrowserContext')).browserContextId;
        const ctxB = (await cdp.send('Target.createBrowserContext')).browserContextId;

        const targetA = (await cdp.send('Target.createTarget', {
            url: `http://127.0.0.1:${TEST_PORT}/transfer?mode=send`,
            browserContextId: ctxA
        })).targetId;
        const targetB = (await cdp.send('Target.createTarget', {
            url: `http://127.0.0.1:${TEST_PORT}/transfer?mode=receive`,
            browserContextId: ctxB
        })).targetId;

        const sessA = (await cdp.send('Target.attachToTarget', { targetId: targetA, flatten: true })).sessionId;
        const sessB = (await cdp.send('Target.attachToTarget', { targetId: targetB, flatten: true })).sessionId;

        await cdp.send('Runtime.enable', {}, sessA);
        await cdp.send('Runtime.enable', {}, sessB);

        // Wait for both tabs to connect to Socket.IO and register
        await waitFor(() => cdp.evalInPage(sessA, 'Boolean(window.NexDropSignaling?.isConnected && window.AppState?.activeSession?.isServerBacked)'), 12000, 150, 'Sender Socket.IO + session');
        await waitFor(() => cdp.evalInPage(sessB, 'Boolean(window.NexDropSignaling?.isConnected && window.AppState?.activeSession?.isServerBacked)'), 12000, 150, 'Receiver Socket.IO + session');

        const devA = await cdp.evalInPage(sessA, 'window.NexDropIdentity.getDeviceId()');
        const devB = await cdp.evalInPage(sessB, 'window.NexDropIdentity.getDeviceId()');
        assert.notStrictEqual(devA, devB, 'Two browser contexts must have distinct deviceIds');
        pass(`Two isolated Chrome tabs connected & registered (${devA} <-> ${devB})`);

        // Read Receiver's 6-digit PIN from UI
        const pinCode = await waitFor(async () => {
            const raw = await cdp.evalInPage(sessB, 'document.getElementById("live-panel-pin-display")?.textContent?.replace(/\\s+/g, "")');
            return raw && /^\d{6}$/.test(raw) ? raw : null;
        }, 8000, 150, 'Receiver 6-digit PIN');

        // Enter 6-digit PIN on Sender & click Join
        await cdp.evalInPage(sessA, `(() => {
            const inp = document.getElementById('live-panel-manual-pin');
            inp.value = '${pinCode}';
            submitManualPinFromPanel();
        })()`);

        // Wait for REAL WebRTC PeerConnection + DataChannel + HANDSHAKE_READY on both tabs!
        await waitFor(() => cdp.evalInPage(sessA, `window.NexDropTransferEngine.isConnectionReady('${devB}')`), 15000, 150, 'Sender WebRTC READY');
        await waitFor(() => cdp.evalInPage(sessB, `window.NexDropTransferEngine.isConnectionReady('${devA}')`), 15000, 150, 'Receiver WebRTC READY');

        const diagStageA = await cdp.evalInPage(sessA, 'document.getElementById("diag-connection-stage")?.textContent');
        assert.strictEqual(diagStageA, 'Ready to transfer', 'Diagnostics panel must show "Ready to transfer"');
        pass(`6-digit PIN (${pinCode}) paired & established REAL WebRTC DataChannel (Ready to transfer)`);

        // Hook receiver completion captures
        await cdp.evalInPage(sessB, `(() => {
            window.__e2eReceived = [];
            const origComplete = window.NexDropTransferEngine.onTransferComplete;
            const origFile = window.NexDropTransferEngine.onFileReceived;
            window.NexDropTransferEngine.onFileReceived = (res) => {
                window.__e2eReceived.push({ fileName: res.fileName, fileSize: res.fileSize, sha256: res.sha256, verified: res.verified });
                if (origFile) origFile(res);
            };
            window.NexDropTransferEngine.onTransferComplete = (res) => {
                window.__e2eReceived.push({ fileName: res.fileName, fileSize: res.fileSize, sha256: res.sha256, verified: res.verified });
                if (origComplete) origComplete(res);
            };
        })()`);

        // Test 1: Small file transfer (25 KB) with SHA-256 verification
        const smallBytes = crypto.randomBytes(25 * 1024);
        const smallSha = crypto.createHash('sha256').update(smallBytes).digest('hex');
        const smallB64 = smallBytes.toString('base64');

        await cdp.evalInPage(sessA, `(() => {
            const bin = Uint8Array.from(atob('${smallB64}'), c => c.charCodeAt(0));
            const file = new File([bin], 'photo_test.png', { type: 'image/png' });
            AppState.selectedFiles = [file];
            startSendingSelectedFiles();
        })()`);

        // Receiver sees incoming modal & clicks Accept
        await waitFor(() => cdp.evalInPage(sessB, '!document.getElementById("incoming-modal")?.classList.contains("hidden")'), 8000, 100, 'Receiver incoming modal');
        await cdp.evalInPage(sessB, 'document.getElementById("btn-accept-transfer").click()');

        await waitFor(() => cdp.evalInPage(sessB, 'window.__e2eReceived.length === 1'), 12000, 100, 'Small file completion');
        const rec1 = await cdp.evalInPage(sessB, 'window.__e2eReceived[0]');
        assert.strictEqual(rec1.fileName, 'photo_test.png');
        assert.strictEqual(rec1.fileSize, 25 * 1024);
        assert.strictEqual(rec1.sha256, smallSha);
        assert.strictEqual(rec1.verified, true);
        pass('Small file (25 KB) transferred over real Chrome WebRTC DataChannel with matching SHA-256');

        // Reset sender UI for more files & test multi-file (2 files)
        await cdp.evalInPage(sessA, 'resetForSendingMoreFiles()');
        await cdp.evalInPage(sessB, 'window.__e2eReceived = []');

        const mf1Bytes = crypto.randomBytes(45 * 1024);
        const mf2Bytes = crypto.randomBytes(90 * 1024);
        const mf1Sha = crypto.createHash('sha256').update(mf1Bytes).digest('hex');
        const mf2Sha = crypto.createHash('sha256').update(mf2Bytes).digest('hex');

        await cdp.evalInPage(sessA, `(() => {
            const b1 = Uint8Array.from(atob('${mf1Bytes.toString('base64')}'), c => c.charCodeAt(0));
            const b2 = Uint8Array.from(atob('${mf2Bytes.toString('base64')}'), c => c.charCodeAt(0));
            AppState.selectedFiles = [
                new File([b1], 'multi1.jpg', { type: 'image/jpeg' }),
                new File([b2], 'multi2.pdf', { type: 'application/pdf' })
            ];
            startSendingSelectedFiles();
        })()`);

        await waitFor(() => cdp.evalInPage(sessB, '!document.getElementById("incoming-modal")?.classList.contains("hidden")'), 8000, 100, 'Multi-file incoming modal');
        await cdp.evalInPage(sessB, 'document.getElementById("btn-accept-transfer").click()');

        await waitFor(() => cdp.evalInPage(sessB, 'window.__e2eReceived.length === 2'), 15000, 100, 'Multi-file completion');
        const recMf = await cdp.evalInPage(sessB, 'window.__e2eReceived');
        assert.strictEqual(recMf[0].sha256, mf1Sha, 'Multi-file #1 SHA-256 must match');
        assert.strictEqual(recMf[1].sha256, mf2Sha, 'Multi-file #2 SHA-256 must match');
        pass('Multi-file transfer (2 files) completed over real Chrome WebRTC with matching SHA-256');

        // Test 3: Larger file (1.5 MB)
        await cdp.evalInPage(sessA, 'resetForSendingMoreFiles()');
        await cdp.evalInPage(sessB, 'window.__e2eReceived = []');

        const largeBytes = crypto.randomBytes(1536 * 1024);
        const largeSha = crypto.createHash('sha256').update(largeBytes).digest('hex');

        await cdp.evalInPage(sessA, `(() => {
            const b = Uint8Array.from(atob('${largeBytes.toString('base64')}'), c => c.charCodeAt(0));
            AppState.selectedFiles = [new File([b], 'large_video.bin', { type: 'application/octet-stream' })];
            startSendingSelectedFiles();
        })()`);

        await waitFor(() => cdp.evalInPage(sessB, '!document.getElementById("incoming-modal")?.classList.contains("hidden")'), 8000, 100, 'Large file incoming modal');
        await cdp.evalInPage(sessB, 'document.getElementById("btn-accept-transfer").click()');

        await waitFor(() => cdp.evalInPage(sessB, 'window.__e2eReceived.length === 1'), 20000, 150, 'Large file completion');
        const recLarge = await cdp.evalInPage(sessB, 'window.__e2eReceived[0]');
        assert.strictEqual(recLarge.fileSize, 1536 * 1024);
        assert.strictEqual(recLarge.sha256, largeSha);
        pass('Large file (1.5 MB) transferred over real Chrome WebRTC + IndexedDB ChunkStore with matching SHA-256');

        // Test 4: Receiver Rejection Flow
        await cdp.evalInPage(sessA, 'resetForSendingMoreFiles()');
        await cdp.evalInPage(sessA, `(() => {
            window.__rejState = null;
            const orig = window.NexDropTransferEngine.onTransferStateChange;
            window.NexDropTransferEngine.onTransferStateChange = (id, st, r) => {
                if (st === 'FAILED') window.__rejState = { id, st, r };
                if (orig) orig(id, st, r);
            };
            AppState.selectedFiles = [new File([new Uint8Array(1024)], 'reject_me.txt', { type: 'text/plain' })];
            startSendingSelectedFiles();
        })()`);

        await waitFor(() => cdp.evalInPage(sessB, '!document.getElementById("incoming-modal")?.classList.contains("hidden")'), 8000, 100, 'Rejection incoming modal');
        await cdp.evalInPage(sessB, 'document.getElementById("btn-decline-transfer").click()');

        await waitFor(() => cdp.evalInPage(sessA, 'window.__rejState?.st === "FAILED"'), 8000, 100, 'Sender notified of rejection');
        pass('Receiver rejection properly notifies sender and stops transfer cleanly');

        // Test 5: Page reload & session cleanup
        await cdp.send('Page.reload', {}, sessB);
        await waitFor(() => cdp.evalInPage(sessA, `!window.NexDropTransferEngine.isConnectionReady('${devB}')`), 8000, 150, 'Sender detects receiver page reload');
        pass('Page refresh triggers clean peer disconnection and state cleanup');

        // Test 6: QR Code Pairing Flow after reload (pairUrl -> processScannedQrData -> confirmAddDevice -> WebRTC READY)
        await waitFor(() => cdp.evalInPage(sessB, 'Boolean(window.NexDropSignaling?.isConnected && window.AppState?.activeSession?.isServerBacked && window.AppState?.activeSession?.pairUrl)'), 10000, 150, 'Receiver refreshed QR session');
        const qrPairUrl = await cdp.evalInPage(sessB, 'window.AppState.activeSession.pairUrl');
        assert(qrPairUrl && qrPairUrl.includes('?pair='), 'QR pairUrl must contain ?pair= payload');
        assert(!qrPairUrl.includes('169.254.'), 'QR pairUrl must not leak link-local 169.254.x.x IP');

        await cdp.evalInPage(sessA, `processScannedQrData(${JSON.stringify(qrPairUrl)})`);
        await waitFor(() => cdp.evalInPage(sessA, '!document.getElementById("device-confirm-modal")?.classList.contains("hidden")'), 5000, 100, 'Device confirmation modal');
        await cdp.evalInPage(sessA, 'confirmAddDevice()');

        await waitFor(() => cdp.evalInPage(sessA, `window.NexDropTransferEngine.isConnectionReady('${devB}')`), 15000, 150, 'QR Paired Sender WebRTC READY');
        await waitFor(() => cdp.evalInPage(sessB, `window.NexDropTransferEngine.isConnectionReady('${devA}')`), 15000, 150, 'QR Paired Receiver WebRTC READY');
        pass('QR Code pairing flow established REAL WebRTC DataChannel after page refresh');

        console.log('\n======================================================================');
        console.log(`   REAL CHROME E2E SUITE PASSED: ${passed} / ${passed} (100%)`);
        console.log('======================================================================');
    } finally {
        cdp?.close();
        try { chromeProc?.kill('SIGKILL'); } catch (e) {}
        try { serverProc?.kill('SIGKILL'); } catch (e) {}
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) {}
    }
}

run().catch(err => {
    console.error('[REAL CHROME E2E FAILED]', err);
    process.exit(1);
});
