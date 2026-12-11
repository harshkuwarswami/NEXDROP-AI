/**
 * NexDrop 1 GB Large File Transfer Verification Test
 */

const assert = require('assert');
const crypto = require('crypto');
const NexDropSha256 = require('../web/js/sha256.js');
const NexDropChunkStore = require('../web/js/chunk-store.js');

console.log('====================================================');
console.log('   NEXDROP 1 GB LARGE FILE TRANSFER TEST            ');
console.log('====================================================\n');

class DirectMockDataChannel {
    constructor(label) {
        this.label = label;
        this.readyState = 'open';
        this.bufferedAmount = 0;
        this.bufferedAmountLowThreshold = 256 * 1024;
        this.binaryType = 'arraybuffer';
        this.onmessage = null;
        this.onbufferedamountlow = null;
        this.remoteChannel = null;
        this.totalBytesSent = 0;
    }

    send(data) {
        if (this.readyState !== 'open') throw new Error('DataChannel not open');
        const size = typeof data === 'string' ? Buffer.byteLength(data) : (data.byteLength || data.length);
        if (size > 65536) throw new Error(`Message size ${size} > 65536 bytes`);
        this.totalBytesSent += size;
        this.bufferedAmount += size;

        if (this.bufferedAmount > this.bufferedAmountLowThreshold) {
            setImmediate(() => {
                this.bufferedAmount = 0;
                if (typeof this.onbufferedamountlow === 'function') this.onbufferedamountlow();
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
    NexDropSha256: NexDropSha256,
    NexDropChunkStore: NexDropChunkStore,
    NexDropIdentity: {
        getDeviceId: () => 'dev_macbook_test',
        getDeviceName: () => "MacBook Test",
        getPlatform: () => 'macOS',
        constructor: {
            sanitizeDeviceName: (name) => name || 'Device',
            getPlatformIcon: () => 'laptop_mac'
        }
    },
    NexDropDevices: { isTrusted: () => false },
    AppState: { autoAccept: false }
};

global.document = {
    createElement: () => ({ style: {}, click: () => {}, setAttribute: () => {} }),
    body: { appendChild: () => {}, removeChild: () => {} }
};
global.URL = { createObjectURL: () => 'blob:test/1gb', revokeObjectURL: () => {} };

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

function createVirtual1GBFile(name, sizeInBytes) {
    const pattern = Buffer.from('NexDrop1GBTransferBenchmarkStreamingBlockChunk');
    return {
        name,
        size: sizeInBytes,
        type: 'application/octet-stream',
        lastModified: Date.now(),
        slice(start, end) {
            const sliceLen = Math.max(0, Math.min(end, sizeInBytes) - start);
            const buf = Buffer.alloc(sliceLen);
            for (let i = 0; i < sliceLen; i++) {
                buf[i] = pattern[(start + i) % pattern.length];
            }
            return new global.Blob([buf], { type: 'application/octet-stream' });
        }
    };
}

async function main() {
    const oneGB = 1024 * 1024 * 1024; // 1,073,741,824 bytes
    console.log(`[TEST] Setting up 1 GB (${(oneGB / (1024 * 1024)).toFixed(0)} MB) transfer...`);

    const senderEngine = new WebRtcTransferEngine();
    const receiverEngine = new WebRtcTransferEngine();

    const senderChannel = new DirectMockDataChannel('sender-dc');
    const receiverChannel = new DirectMockDataChannel('receiver-dc');
    senderChannel.remoteChannel = receiverChannel;
    receiverChannel.remoteChannel = senderChannel;

    const senderSession = {
        peerId: 'peer_1gb_rec',
        deviceId: 'dev_1gb_rec',
        sessionId: 'ses_1gb_tx',
        channel: senderChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    senderEngine.sessions.set('peer_1gb_rec', senderSession);
    senderEngine.sessionsByDeviceId.set('dev_1gb_rec', senderSession);
    senderEngine.setupDataChannel('peer_1gb_rec', senderChannel, senderSession);

    const receiverSession = {
        peerId: 'peer_1gb_snd',
        deviceId: 'dev_1gb_snd',
        sessionId: 'ses_1gb_rx',
        channel: receiverChannel,
        pc: { connectionState: 'connected', iceConnectionState: 'connected' },
        connectionState: 'READY',
        dataChannelReady: true,
        handshakeReady: true,
        bufferLowWaiters: new Set()
    };
    receiverEngine.sessions.set('peer_1gb_snd', receiverSession);
    receiverEngine.sessionsByDeviceId.set('dev_1gb_snd', receiverSession);
    receiverEngine.setupDataChannel('peer_1gb_snd', receiverChannel, receiverSession);

    receiverEngine.onIncomingOffer = (item) => {
        receiverEngine.acceptIncomingTransfer(item.transferId);
    };

    let receiverCompleted = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverCompleted = res;
    };

    let lastLoggedPct = 0;
    receiverEngine.onTransferProgress = (p) => {
        if (p.percent - lastLoggedPct >= 20 || p.percent === 100) {
            console.log(`[1GB PROGRESS] ${(p.bytesTransferred / (1024 * 1024)).toFixed(1)} MB / 1024 MB (${p.percent}%) - Speed: ${(p.bytesPerSec / 1024).toFixed(1)} KB/s`);
            lastLoggedPct = p.percent;
        }
    };

    const vFile = createVirtual1GBFile('huge_dataset_1gb.iso', oneGB);
    console.log('[TEST] Starting 1 GB transfer...');
    const t0 = Date.now();
    await senderEngine.sendFiles('peer_1gb_rec', [vFile]);
    const duration = (Date.now() - t0) / 1000;

    assert(receiverCompleted !== null, 'Transfer must complete');
    assert.strictEqual(receiverCompleted.fileSize, oneGB, 'File size must be 1 GB');
    assert.strictEqual(receiverCompleted.verified, true, 'SHA-256 must be verified');

    console.log(`\n[PASS] 1 GB Transfer completed in ${duration.toFixed(2)}s!`);
    console.log(`[PASS] Average throughput: ${(1024 / duration).toFixed(2)} MB/s`);
    console.log(`[PASS] Verified SHA-256: ${receiverCompleted.sha256}`);
    process.exit(0);
}

main().catch(err => {
    console.error('[FATAL 1GB TEST ERROR]:', err);
    process.exit(1);
});
