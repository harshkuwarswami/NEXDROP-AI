/**
 * NexDrop Verification Test:
 * 1. UI ETA rendering with real DOM elements (testing the exact 'secs is not defined' condition)
 * 2. Handshake lifecycle:
 *    - Sender creates offer
 *    - Receiver receives offer
 *    - Receiver accepts transfer
 *    - Sender receives acceptance
 *    - DataChannel is open
 *    - First binary chunk sent and received
 * 3. Staged Transfers:
 *    - 1 KB
 *    - 100 KB
 *    - 1 MB
 *    - 10 MB
 *    - 206.7 MB (Reproduction test)
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

console.log('====================================================');
console.log('   NEXDROP ETA & STAGED TRANSFER VERIFICATION       ');
console.log('====================================================\n');

// 1. Simulated DOM environment
const domElements = new Map();
function getOrCreateElement(id) {
    if (!domElements.has(id)) {
        domElements.set(id, {
            id,
            textContent: '',
            style: {},
            classList: {
                classes: new Set(),
                add(c) { this.classes.add(c); },
                remove(c) { this.classes.delete(c); },
                contains(c) { return this.classes.has(c); }
            },
            dataset: {},
            innerHTML: ''
        });
    }
    return domElements.get(id);
}

global.window = {
    NexDropSha256: require('../web/js/sha256.js'),
    NexDropChunkStore: require('../web/js/chunk-store.js'),
    NexDropIdentity: {
        getDeviceId: () => 'dev_macbook_pro',
        getDeviceName: () => "MacBook Pro",
        getPlatform: () => 'macOS',
        constructor: {
            sanitizeDeviceName: (name) => name || 'Device',
            getPlatformIcon: () => 'laptop_mac'
        }
    },
    NexDropDevices: {
        isTrusted: () => false
    },
    AppState: {
        autoAccept: false,
        transferRole: 'SENDER',
        selectedFiles: [],
        connectedPeers: new Map()
    }
};

global.document = {
    getElementById: (id) => getOrCreateElement(id),
    createElement: (tag) => ({
        tagName: tag.toUpperCase(),
        style: {},
        click() { this.clicked = true; },
        setAttribute(k, v) { this[k] = v; },
        classList: { add() {}, remove() {}, contains() { return false; } }
    }),
    body: {
        appendChild: () => {},
        removeChild: () => {}
    }
};

global.URL = {
    createObjectURL: (blob) => `blob:nexdrop-test/${Date.now()}`,
    revokeObjectURL: () => {}
};

// Polyfill Node Blob
if (typeof Blob === 'undefined') {
    class NodeBlob {
        constructor(parts = [], options = {}) {
            this.type = options.type || '';
            const bufs = parts.map(p => {
                if (Buffer.isBuffer(p)) return p;
                if (p instanceof Uint8Array) return Buffer.from(p.buffer, p.byteOffset, p.byteLength);
                if (p instanceof NodeBlob) return p._buf;
                if (typeof p === 'string') return Buffer.from(p);
                return Buffer.from(p);
            });
            this._buf = Buffer.concat(bufs);
            this.size = this._buf.length;
        }
        async arrayBuffer() {
            return this._buf.buffer.slice(this._buf.byteOffset, this._buf.byteOffset + this._buf.byteLength);
        }
        slice(start = 0, end = this.size) {
            return new NodeBlob([this._buf.slice(start, end)], { type: this.type });
        }
    }
    global.Blob = NodeBlob;
}

// Load helper functions from app.js to test formatEta & renderTransferProgress
const appJsContent = fs.readFileSync(path.join(__dirname, '../web/js/app.js'), 'utf8');

// Extract and evaluate formatEta, getEstimatedCompletionTime, formatTransferSpeed, formatBytes, renderTransferProgress
const vm = require('vm');
const context = vm.createContext({
    ...global,
    window: global.window,
    document: global.document,
    formatBytes: (bytes) => `${(bytes / 1024).toFixed(1)} KB`,
    formatTransferSpeed: (bps) => bps ? `${(bps / (1024 * 1024)).toFixed(2)} MB/s` : '0 B/s',
    updateTransferDetailsPanel: () => {},
    console: console,
    Math: Math,
    Date: Date,
    isFinite: isFinite,
    isNaN: isNaN,
    Number: Number
});

// Run app.js formatters inside context
vm.runInContext(`
${appJsContent.match(/function formatEta\([\s\S]*?\n\}/)[0]}
${appJsContent.match(/function getEstimatedCompletionTime\([\s\S]*?\n\}/)[0]}
${appJsContent.match(/function renderTransferProgress\([\s\S]*?\n\}\n/)[0]}
${appJsContent.match(/function updateInPlaceTransferProgress\([\s\S]*?\n\}\n/)[0]}
`, context);

console.log('--- TEST 1: Direct Unit Test for ETA & renderTransferProgress ---');

// Test Case 1: Initial state (bytesTransferred = 0, bytesPerSec = 0) - EXACT FAILURE TRIGGER
context.renderTransferProgress({
    bytesTransferred: 0,
    totalBytes: 216740659,
    percent: 0,
    bytesPerSec: 0,
    isStalled: false
});
const etaEl = getOrCreateElement('transfer-eta-metric');
const estClockEl = getOrCreateElement('transfer-est-completion-metric');
console.log(`[PASS] Initial 0 B/s ETA Text: "${etaEl.textContent}" (Clock: "${estClockEl.textContent}")`);
assert.strictEqual(etaEl.textContent, 'Calculating...', 'Initial ETA must be Calculating...');
assert.strictEqual(estClockEl.textContent, '--:--', 'Initial clock must be --:--');

// Test Case 2: Mid-transfer (2 MB transferred, 1 MB/s)
context.renderTransferProgress({
    bytesTransferred: 2 * 1024 * 1024,
    totalBytes: 10 * 1024 * 1024,
    percent: 20,
    bytesPerSec: 1024 * 1024,
    isStalled: false
});
console.log(`[PASS] Active Transfer ETA Text: "${etaEl.textContent}" (Clock: "${estClockEl.textContent}")`);
assert(etaEl.textContent.includes('sec remaining'), 'Active ETA must include sec remaining');
assert(estClockEl.textContent !== '--:--', 'Clock time must be computed');

// Test Case 3: Stalled state
context.renderTransferProgress({
    bytesTransferred: 179 * 1024 * 1024,
    totalBytes: 206 * 1024 * 1024,
    percent: 87,
    bytesPerSec: 0,
    isStalled: true
});
console.log(`[PASS] Stalled State ETA Text: "${etaEl.textContent}"`);
assert.strictEqual(etaEl.textContent, 'Transfer stalled — attempting recovery…');

// Test Case 4: In-place progress widget test
const inPlaceEtaEl = getOrCreateElement('inplace-transfer-eta');
context.updateInPlaceTransferProgress({
    bytesTransferred: 0,
    totalBytes: 206 * 1024 * 1024,
    percent: 0,
    bytesPerSec: 0,
    isStalled: false
});
console.log(`[PASS] In-Place ETA initial text: "${inPlaceEtaEl.textContent}"`);
assert.strictEqual(inPlaceEtaEl.textContent, 'Calculating...');

console.log('[PASS] All direct ETA formatting tests succeeded without exceptions!\n');

// 2. Mock DataChannel with backpressure and message limit check
class MockDataChannel {
    constructor(label) {
        this.label = label;
        this.readyState = 'open';
        this.bufferedAmount = 0;
        this.bufferedAmountLowThreshold = 256 * 1024;
        this.binaryType = 'arraybuffer';
        this.onmessage = null;
        this.onbufferedamountlow = null;
        this.remoteChannel = null;
        this.listeners = new Map();
        this.totalMessages = 0;
        this.firstChunkReceived = false;
    }

    addEventListener(event, fn) {
        if (!this.listeners.has(event)) this.listeners.set(event, []);
        this.listeners.get(event).push(fn);
    }

    removeEventListener(event, fn) {
        if (!this.listeners.has(event)) return;
        const arr = this.listeners.get(event);
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
    }

    send(data) {
        if (this.readyState !== 'open') {
            throw new Error("DataChannel not open");
        }
        const size = typeof data === 'string' ? Buffer.byteLength(data) : (data.byteLength || data.length);
        if (size > 65535) {
            throw new Error(`Failed to execute 'send' on 'RTCDataChannel': Trying to send message larger than max-message-size (${size} > 65535)`);
        }

        this.totalMessages++;
        this.bufferedAmount += size;

        if (this.bufferedAmount > this.bufferedAmountLowThreshold) {
            setImmediate(() => {
                this.bufferedAmount = 0;
                if (typeof this.onbufferedamountlow === 'function') this.onbufferedamountlow();
                const lows = this.listeners.get('bufferedamountlow') || [];
                for (const fn of lows) fn();
            });
        }

        if (this.remoteChannel && this.remoteChannel.onmessage) {
            setImmediate(() => {
                if (this.remoteChannel.readyState === 'open' && this.remoteChannel.onmessage) {
                    this.remoteChannel.onmessage({ data });
                }
            });
        }
    }

    close() {
        this.readyState = 'closed';
    }
}

const WebRtcTransferEngine = require('../web/js/webrtc-transfer.js');

function createVirtualFile(name, sizeInBytes) {
    const pattern = Buffer.from('NexDropTransferSafeDeterministicByteStreamPayload');
    return {
        name,
        size: sizeInBytes,
        type: 'application/octet-stream',
        lastModified: Date.now(),
        slice(start, end) {
            const sliceLen = Math.max(0, Math.min(end, sizeInBytes) - start);
            const buf = Buffer.alloc(sliceLen);
            for (let i = 0; i < sliceLen; i++) {
                buf[i] = pattern[(start + i) % pattern.length] ^ ((start + i) & 0xFF);
            }
            return new global.Blob([buf], { type: 'application/octet-stream' });
        }
    };
}

async function computeExpectedSha256(vFile) {
    const hash = crypto.createHash('sha256');
    const chunkSize = 64 * 1024;
    let offset = 0;
    while (offset < vFile.size) {
        const end = Math.min(offset + chunkSize, vFile.size);
        const slice = vFile.slice(offset, end);
        const ab = await slice.arrayBuffer();
        hash.update(Buffer.from(ab));
        offset = end;
    }
    return hash.digest('hex');
}

async function runStagedTransfer({ stageName, fileSize, fileName }) {
    console.log(`====================================================`);
    console.log(`  RUNNING: ${stageName} (${(fileSize / 1024).toFixed(1)} KB)`);
    console.log(`====================================================`);

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new MockDataChannel('sender-ch');
    const receiverChannel = new MockDataChannel('receiver-ch');
    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_rec',
        deviceId: 'dev_rec',
        sessionId: 'ses_stage_s',
        channel: senderChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    senderEngine.sessions.set('peer_rec', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_rec', senderSession);
    senderEngine.setupDataChannel('peer_rec', senderChannel, senderSession);

    const receiverSession = {
        peerId: 'peer_snd',
        deviceId: 'dev_snd',
        sessionId: 'ses_stage_r',
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    receiverEngine.sessions.set('peer_snd', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_snd', receiverSession);
    receiverEngine.setupDataChannel('peer_snd', receiverChannel, receiverSession);

    const vFile = createVirtualFile(fileName, fileSize);
    const expectedSha256 = await computeExpectedSha256(vFile);

    // Track handshake milestones
    let offerReceived = false;
    let acceptanceSent = false;
    let firstBinaryChunkArrived = false;

    receiverEngine.onIncomingOffer = (item) => {
        offerReceived = true;
        console.log(`[HANDSHAKE] 1. Receiver received offer: ${item.files[0].name} (${item.totalBytes} bytes)`);
        
        // Receiver accepts
        receiverEngine.acceptIncomingTransfer(item.transferId);
        acceptanceSent = true;
        console.log(`[HANDSHAKE] 2. Receiver accepted transfer: ${item.transferId}`);
    };

    // Attach real UI progress listener (which previously failed on secs is not defined)
    senderEngine.onTransferProgress = (p) => {
        // Run context renderTransferProgress on every single progress event
        context.renderTransferProgress(p);
        context.updateInPlaceTransferProgress(p);
    };

    let receiverCompletedResult = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompletedResult = res;
    };

    // Intercept binary chunk arrival on receiver DataChannel
    const origOnMessage = receiverChannel.onmessage;
    receiverChannel.onmessage = (event) => {
        if (!firstBinaryChunkArrived && (event.data instanceof ArrayBuffer || ArrayBuffer.isView(event.data))) {
            firstBinaryChunkArrived = true;
            console.log(`[HANDSHAKE] 3. First binary chunk arrived on receiver (${event.data.byteLength || event.data.length} bytes) ✓`);
        }
        if (origOnMessage) origOnMessage(event);
    };

    const startTime = Date.now();
    await senderEngine.sendFiles('peer_rec', [vFile]);
    const duration = (Date.now() - startTime) / 1000;

    assert(offerReceived, 'Offer must be received');
    assert(acceptanceSent, 'Acceptance must be sent');
    assert(firstBinaryChunkArrived, 'First binary chunk must arrive');
    assert(receiverCompletedResult !== null, 'Transfer must complete');
    assert.strictEqual(receiverCompletedResult.fileSize, fileSize, 'File size must match');
    assert.strictEqual(receiverCompletedResult.verified, true, 'Integrity must be verified');
    assert.strictEqual(receiverCompletedResult.sha256.toLowerCase(), expectedSha256.toLowerCase(), 'SHA-256 must match');

    const mbps = (fileSize / (1024 * 1024)) / duration;
    console.log(`[PASS] ${stageName} SUCCESS in ${duration.toFixed(2)}s (${mbps.toFixed(2)} MB/s)`);
    console.log(`[PASS] Final SHA-256: ${receiverCompletedResult.sha256}`);
    console.log(`[PASS] ETA UI text during run: "${etaEl.textContent}"\n`);

    return {
        stageName,
        fileSize,
        duration,
        mbps,
        sha256: receiverCompletedResult.sha256
    };
}

async function main() {
    try {
        const results = [];

        // Stage 1: 1 KB
        results.push(await runStagedTransfer({
            stageName: 'Stage 1: 1 KB File',
            fileSize: 1024,
            fileName: 'sample_1kb.json'
        }));

        // Stage 2: 100 KB
        results.push(await runStagedTransfer({
            stageName: 'Stage 2: 100 KB File',
            fileSize: 100 * 1024,
            fileName: 'sample_100kb.png'
        }));

        // Stage 3: 1 MB
        results.push(await runStagedTransfer({
            stageName: 'Stage 3: 1 MB File',
            fileSize: 1024 * 1024,
            fileName: 'sample_1mb.pdf'
        }));

        // Stage 4: 10 MB
        results.push(await runStagedTransfer({
            stageName: 'Stage 4: 10 MB File',
            fileSize: 10 * 1024 * 1024,
            fileName: 'sample_10mb.mp3'
        }));

        // Stage 5: 206.7 MB (Reproduction Test)
        results.push(await runStagedTransfer({
            stageName: 'Stage 5: 206.7 MB Reproduction File',
            fileSize: Math.round(206.7 * 1024 * 1024),
            fileName: 'video_presentation_206.7mb.mp4'
        }));

        console.log('====================================================');
        console.log('       ALL STAGED TRANSFERS PASSED WITH ZERO ERRORS ');
        console.log('====================================================');
        console.table(results.map(r => ({
            'Stage': r.stageName,
            'Size (MB)': (r.fileSize / (1024 * 1024)).toFixed(2),
            'Time (s)': r.duration.toFixed(2),
            'Speed (MB/s)': r.mbps.toFixed(2),
            'SHA-256': r.sha256.substring(0, 16) + '...'
        })));
        process.exit(0);
    } catch (err) {
        console.error('[FATAL FAILURE]:', err);
        process.exit(1);
    }
}

main();
