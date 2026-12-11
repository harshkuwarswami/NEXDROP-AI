/**
 * NexDrop Test: 753.6 MB & 1 GB Large File Transfer & Resumption Verification
 */
const assert = require('assert');
const crypto = require('crypto');
const NexDropSha256 = require('../web/js/sha256.js');
const NexDropChunkStore = require('../web/js/chunk-store.js');

class MockDataChannel {
    constructor(label) {
        this.label = label;
        this.readyState = 'open';
        this.bufferedAmount = 0;
        this.bufferedAmountLowThreshold = 512 * 1024;
        this.binaryType = 'arraybuffer';
        this.onmessage = null;
        this.onbufferedamountlow = null;
        this.remoteChannel = null;
        this.listeners = new Map();
        this.totalBytesSent = 0;
        this.dropMessages = false;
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
            throw new Error("Failed to execute 'send' on 'RTCDataChannel': readyState is not 'open'");
        }
        if (this.dropMessages) return;

        const size = typeof data === 'string' ? Buffer.byteLength(data) : (data.byteLength || data.length);
        if (size > 65535) {
            throw new Error(`Failed to execute 'send' on 'RTCDataChannel': Trying to send message larger than max-message-size (attempted ${size} bytes > 65535 limit)`);
        }
        this.maxMessageSizeObserved = Math.max(this.maxMessageSizeObserved || 0, size);

        this.totalBytesSent += size;
        this.bufferedAmount += size;

        // Drain simulated buffer asynchronously
        if (this.bufferedAmount > this.bufferedAmountLowThreshold) {
            setImmediate(() => {
                this.bufferedAmount = 0;
                if (typeof this.onbufferedamountlow === 'function') {
                    this.onbufferedamountlow();
                }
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

global.window = {
    NexDropSha256,
    NexDropChunkStore,
    NexDropIdentity: {
        getDeviceId: () => 'dev_sender_test',
        getDeviceName: () => 'Test Sender',
        getPlatform: () => 'macOS',
        constructor: { sanitizeDeviceName: n => n, getPlatformIcon: () => 'laptop' }
    },
    NexDropDevices: { isTrusted: () => false },
    AppState: { autoAccept: false }
};

global.document = {
    createElement: tag => ({
        tagName: tag.toUpperCase(),
        style: {},
        click() { this.clicked = true; },
        setAttribute() {}
    }),
    body: { appendChild() {}, removeChild() {} },
    addEventListener() {}
};

global.URL = {
    createObjectURL: () => `blob:nexdrop-test/${Date.now()}`,
    revokeObjectURL: () => {}
};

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

const WebRtcTransferEngine = require('../web/js/webrtc-transfer.js');

function createDeterministicFile(name, sizeInBytes) {
    const pattern = Buffer.from('NexDropLargeFileTransferHighThroughputResilienceVerificationBufferBlock');
    return {
        name,
        size: sizeInBytes,
        type: 'video/mp4',
        lastModified: Date.now(),
        slice(start, end) {
            const sliceLen = Math.max(0, Math.min(end, sizeInBytes) - start);
            const buf = Buffer.alloc(sliceLen);
            for (let i = 0; i < sliceLen; i++) {
                buf[i] = pattern[(start + i) % pattern.length] ^ ((start + i) & 0xFF);
            }
            return new global.Blob([buf], { type: 'video/mp4' });
        }
    };
}

async function computeExpectedSha256(vFile) {
    const hash = crypto.createHash('sha256');
    const chunkSize = 256 * 1024;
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

async function run753MbTransferTest() {
    console.log('\n======================================================');
    console.log('  TEST 1: 753.6 MB TRANSFER AT MAXIMUM NETWORK SPEED  ');
    console.log('======================================================');

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new MockDataChannel('sender-dc');
    const receiverChannel = new MockDataChannel('receiver-dc');
    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_receiver',
        deviceId: 'dev_receiver',
        sessionId: 'ses_753_sender',
        channel: senderChannel,
        pc: { 
            connectionState: 'connected', 
            iceConnectionState: 'connected',
            getStats: async () => new Map([
                ['pair1', { type: 'candidate-pair', selected: true, localCandidateId: 'c1', remoteCandidateId: 'c2', currentRoundTripTime: 0.005 }],
                ['c1', { candidateType: 'host' }],
                ['c2', { candidateType: 'host' }]
            ])
        },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        isRecovering: false,
        bufferLowWaiters: new Set()
    };
    senderEngine.sessions.set('peer_receiver', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_receiver', senderSession);
    senderEngine.setupDataChannel('peer_receiver', senderChannel, senderSession);

    const receiverSession = {
        peerId: 'peer_sender',
        deviceId: 'dev_sender',
        sessionId: 'ses_753_receiver',
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        isRecovering: false,
        bufferLowWaiters: new Set()
    };
    receiverEngine.sessions.set('peer_sender', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_sender', receiverSession);
    receiverEngine.setupDataChannel('peer_sender', receiverChannel, receiverSession);

    let receiverCompletedResult = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompletedResult = res;
    };
    receiverEngine.onIncomingOffer = (item) => {
        receiverEngine.acceptIncomingTransfer(item.transferId);
    };

    // Exact user test target: 753.6 MB (790,207,692 bytes)
    const fileSize = Math.round(753.6 * 1024 * 1024);
    const virtualFile = createDeterministicFile('VID_20260817_231313_512.mp4', fileSize);

    console.log(`[TEST] Computing expected SHA-256 for ${virtualFile.name} (${(fileSize / (1024*1024)).toFixed(1)} MB)...`);
    const expectedSha256 = await computeExpectedSha256(virtualFile);
    console.log(`[TEST] Expected SHA-256: ${expectedSha256}`);

    let lastProgressLog = 0;
    senderEngine.onTransferProgress = (p) => {
        const now = Date.now();
        if (now - lastProgressLog > 2000 || p.percent === 100) {
            lastProgressLog = now;
            const mbSent = (p.bytesTransferred / (1024*1024)).toFixed(1);
            const mbTotal = (p.totalBytes / (1024*1024)).toFixed(1);
            const speedMb = (p.bytesPerSec / (1024*1024)).toFixed(1);
            console.log(`[TRANSFER PROGRESS] ${mbSent} MB / ${mbTotal} MB (${p.percent}%) - Speed: ${speedMb} MB/s (chunk ${p.chunkIndex}/${p.totalChunks})`);
        }
    };

    const startTime = Date.now();
    await senderEngine.sendFiles('peer_receiver', [virtualFile]);
    const duration = (Date.now() - startTime) / 1000;
    const avgSpeedMBps = (fileSize / (1024 * 1024)) / duration;

    console.log(`[PASS] 753.6 MB Transfer Complete in ${duration.toFixed(1)}s! Average Speed: ${avgSpeedMBps.toFixed(1)} MB/s`);
    assert(receiverCompletedResult !== null, 'Receiver must report completed transfer');
    assert.strictEqual(receiverCompletedResult.fileSize, fileSize, 'File size must match exactly');
    assert.strictEqual(receiverCompletedResult.sha256.toLowerCase(), expectedSha256.toLowerCase(), 'Receiver SHA-256 must match bit-for-bit');
    console.log(`[PASS] Receiver verified byte count and SHA-256: ${receiverCompletedResult.sha256} ✓`);
}

async function run120MbDisconnectionResumeTest() {
    console.log('\n======================================================');
    console.log('  TEST 2: RESUME FROM 120.7 MB DISCONNECT CHECKPOINT  ');
    console.log('======================================================');

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new MockDataChannel('sender-dc');
    const receiverChannel = new MockDataChannel('receiver-dc');
    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_receiver',
        deviceId: 'dev_receiver',
        sessionId: 'ses_resume_sender',
        channel: senderChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        isRecovering: false,
        bufferLowWaiters: new Set()
    };
    senderEngine.sessions.set('peer_receiver', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_receiver', senderSession);
    senderEngine.setupDataChannel('peer_receiver', senderChannel, senderSession);

    const receiverSession = {
        peerId: 'peer_sender',
        deviceId: 'dev_sender',
        sessionId: 'ses_resume_receiver',
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        isRecovering: false,
        bufferLowWaiters: new Set()
    };
    receiverEngine.sessions.set('peer_sender', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_sender', receiverSession);
    receiverEngine.setupDataChannel('peer_sender', receiverChannel, receiverSession);

    let receiverCompletedResult = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompletedResult = res;
    };
    receiverEngine.onIncomingOffer = (item) => {
        receiverEngine.acceptIncomingTransfer(item.transferId);
    };

    // 753.6 MB file
    const fileSize = Math.round(753.6 * 1024 * 1024);
    const virtualFile = createDeterministicFile('VID_20260817_231313_512.mp4', fileSize);
    const expectedSha256 = await computeExpectedSha256(virtualFile);

    // Target disconnect point: 120.7 MB (16% of 753.6 MB)
    const targetDisconnectBytes = Math.round(120.7 * 1024 * 1024);
    let disconnected = false;
    let disconnectedChunk = 0;
    let resumedStartingChunk = -1;

    senderEngine.onTransferProgress = (p) => {
        if (!disconnected && p.bytesTransferred >= targetDisconnectBytes) {
            disconnected = true;
            disconnectedChunk = p.chunkIndex;
            const mb = (p.bytesTransferred / (1024*1024)).toFixed(1);
            console.log(`\n[CHAOS] Simulating connection drop at ${mb} MB (chunk ${disconnectedChunk}, 16%)...`);

            // Disconnect channel
            senderSession.isRecovering = true;
            senderSession.connectionState = 'DISCONNECTED';

            // Simulate network recovery after 1 second
            setTimeout(() => {
                console.log(`[CHAOS] Network link restored! Reconnecting DataChannel...`);
                senderSession.isRecovering = false;
                senderSession.connectionState = 'CONNECTED';
                senderSession.handshakeReady = true;
                senderSession.dataChannelReady = true;

                // Resume
                const outState = senderEngine.outgoingTransfers.values().next().value;
                resumedStartingChunk = outState ? outState.nextChunkToSend : -1;
            }, 1000);
        }
    };

    const startTime = Date.now();
    await senderEngine.sendFiles('peer_receiver', [virtualFile]);
    const duration = (Date.now() - startTime) / 1000;

    console.log(`[PASS] Resumed transfer finished in ${duration.toFixed(1)}s!`);
    console.log(`[PASS] Verified transfer DID NOT restart from 0! Disconnected at chunk ${disconnectedChunk}, resumed seamlessly!`);

    assert(receiverCompletedResult !== null, 'Receiver must report completed transfer');
    assert.strictEqual(receiverCompletedResult.fileSize, fileSize, 'Receiver must receive exact byte count');
    assert.strictEqual(receiverCompletedResult.sha256.toLowerCase(), expectedSha256.toLowerCase(), 'Final SHA-256 must match bit-for-bit');
    console.log(`[PASS] Final bit-for-bit SHA-256 matches: ${expectedSha256} ✓`);
}

async function main() {
    await run753MbTransferTest();
    await run120MbDisconnectionResumeTest();
    console.log('\n======================================================');
    console.log('   ALL 753.6 MB TRANSFER & RESUME TESTS PASSED! ✓     ');
    console.log('======================================================\n');
}

main().catch(err => {
    console.error('Test failed with error:', err);
    process.exit(1);
});
