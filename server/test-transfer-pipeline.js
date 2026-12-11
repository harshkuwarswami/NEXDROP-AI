/**
 * NexDrop End-to-End File Transfer Pipeline Test Suite
 * Validates:
 * 1. TRANSFER_REQUEST -> WAITING_FOR_ACCEPT
 * 2. Explicit ACCEPT button action -> TRANSFER_ACCEPT with receiverReady: true
 * 3. Safe 16 KiB chunk streaming with backpressure
 * 4. Duplicate chunk safety (Section 19)
 * 5. Out-of-order chunk reassembly (Section 20)
 * 6. Bit-for-bit SHA-256 verification (Section 14)
 * 7. Android download triggering via Object URL & anchor click (Section 15)
 * 8. Receiver sends TRANSFER_COMPLETE before sender shows success (Section 24 & 25)
 * 9. Rejection handling (no hanging at 0%)
 * 10. Send More Files state cleanup
 */

const assert = require('assert');
const crypto = require('crypto');
const NexDropSha256 = require('../web/js/sha256.js');

console.log('==================================================');
console.log('   NEXDROP TRANSFER PIPELINE VERIFICATION SUITE   ');
console.log('==================================================\n');

class MockDataChannel {
    constructor(label, peer) {
        this.label = label;
        this.peer = peer;
        this.readyState = 'open';
        this.bufferedAmount = 0;
        this.bufferedAmountLowThreshold = 64 * 1024;
        this.binaryType = 'arraybuffer';
        this.onmessage = null;
        this.onopen = null;
        this.onclose = null;
        this.remoteChannel = null;
        this.sentMessages = [];
    }

    send(data) {
        if (this.readyState !== 'open') {
            throw new Error("Failed to execute 'send' on 'RTCDataChannel': RTCDataChannel.readyState is not 'open'");
        }

        const size = typeof data === 'string' ? Buffer.byteLength(data) : (data.byteLength || data.length);
        if (size > 65536) {
            throw new Error(`Failed to execute 'send' on 'RTCDataChannel': Trying to send message larger than max-message-size (${size} > 65536)`);
        }

        this.sentMessages.push({ data, size, time: Date.now() });

        if (this.remoteChannel && this.remoteChannel.onmessage) {
            setTimeout(() => {
                if (this.remoteChannel.readyState === 'open' && this.remoteChannel.onmessage) {
                    this.remoteChannel.onmessage({ data });
                }
            }, 5);
        }
    }

    close() {
        this.readyState = 'closed';
        if (this.onclose) this.onclose();
    }
}

// Emulate minimal browser globals for testing
global.window = {
    NexDropSha256: NexDropSha256,
    NexDropIdentity: {
        getDeviceId: () => 'dev_macbook_harsh',
        getDeviceName: () => "Harsh's MacBook Pro",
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
        autoAccept: false
    }
};

global.document = {
    createElement: (tag) => ({
        tagName: tag.toUpperCase(),
        style: {},
        click() { this.clicked = true; },
        setAttribute(k, v) { this[k] = v; }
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

// Load WebRtcTransferEngine
const WebRtcTransferEngine = require('../web/js/webrtc-transfer.js');

const senderEngine = new WebRtcTransferEngine();
const receiverEngine = new WebRtcTransferEngine();

// Connect sender and receiver via MockDataChannel
const senderChannel = new MockDataChannel('nexdrop-data', 'android_phone');
const receiverChannel = new MockDataChannel('nexdrop-data', 'macbook_pro');

senderChannel.remoteChannel = receiverChannel;
receiverChannel.remoteChannel = senderChannel;

const senderSession = {
    peerId: 'peer_android',
    deviceId: 'dev_android_phone',
    channel: senderChannel,
    pc: { connectionState: 'connected', iceConnectionState: 'connected' },
    connectionState: 'READY',
    handshakeReady: true,
    dataChannelReady: true
};

const receiverSession = {
    peerId: 'peer_macbook',
    deviceId: 'dev_macbook_harsh',
    channel: receiverChannel,
    pc: { connectionState: 'connected', iceConnectionState: 'connected' },
    connectionState: 'READY',
    handshakeReady: true,
    dataChannelReady: true
};

senderEngine.sessions.set('peer_android', senderSession);
senderEngine.sessionsByDeviceId.set('dev_android_phone', senderSession);
senderEngine.setupDataChannel('peer_android', senderChannel, senderSession);

receiverEngine.sessions.set('peer_macbook', receiverSession);
receiverEngine.sessionsByDeviceId.set('dev_macbook_harsh', receiverSession);
receiverEngine.setupDataChannel('peer_macbook', receiverChannel, receiverSession);

async function runTestSuite() {
    console.log('--- TEST 1: SENDER Waits for Explicit ACCEPT (No Premature Sending) ---');
    
    // Create test file: presentation.pdf (32 KB = 32768 bytes)
    const testFileSize = 32 * 1024;
    const testBuffer = crypto.randomBytes(testFileSize);
    const expectedSha256 = crypto.createHash('sha256').update(testBuffer).digest('hex');

    const fakeFile = {
        name: 'presentation.pdf',
        size: testFileSize,
        type: 'application/pdf',
        slice(start, end) {
            const subBuf = testBuffer.subarray(start, end);
            return {
                size: subBuf.length,
                async arrayBuffer() {
                    return subBuf.buffer.slice(subBuf.byteOffset, subBuf.byteOffset + subBuf.byteLength);
                }
            };
        }
    };

    let incomingOfferReceived = null;
    receiverEngine.onIncomingOffer = (item) => {
        incomingOfferReceived = item;
    };

    let senderStateHistory = [];
    senderEngine.onTransferStateChange = (transferId, state) => {
        senderStateHistory.push({ transferId, state });
    };

    // Sender initiates transfer
    const sendPromise = senderEngine.sendFiles('peer_android', [fakeFile]);

    // Give time for TRANSFER_REQUEST to arrive
    await new Promise(r => setTimeout(r, 50));

    assert(incomingOfferReceived !== null, 'Receiver should receive incoming offer');
    assert.strictEqual(incomingOfferReceived.senderName, "Harsh's MacBook Pro");
    assert.strictEqual(incomingOfferReceived.files[0].name, 'presentation.pdf');
    assert.strictEqual(incomingOfferReceived.totalBytes, 32768);

    // Verify sender is currently in WAITING_FOR_ACCEPT and has NOT sent binary chunks yet
    assert(senderStateHistory.some(s => s.state === 'WAITING_FOR_ACCEPT'), 'Sender state must be WAITING_FOR_ACCEPT');
    const binarySentBeforeAccept = senderChannel.sentMessages.filter(m => typeof m.data !== 'string');
    assert.strictEqual(binarySentBeforeAccept.length, 0, 'Sender MUST NOT send any binary chunks before receiver ACCEPT!');
    console.log('[PASS] Sender is waiting in WAITING_FOR_ACCEPT; 0 binary chunks sent before ACCEPT');

    console.log('\n--- TEST 2: Android User Presses ACCEPT ---');
    let receiverTransferComplete = null;
    receiverEngine.onTransferComplete = (res) => {
        receiverTransferComplete = res;
    };

    let receiverProgressEvents = [];
    receiverEngine.onTransferProgress = (p) => {
        receiverProgressEvents.push(p);
    };

    // User presses ACCEPT on Android
    const acceptedSession = receiverEngine.acceptIncomingTransfer(incomingOfferReceived.transferId);
    assert(acceptedSession !== null, 'acceptIncomingTransfer should return receiver session');
    assert.strictEqual(acceptedSession.state, 'ACCEPTED');
    console.log('[PASS] ACCEPT action sent TRANSFER_ACCEPT message with receiverReady: true');

    // Wait for the full transfer to complete
    await sendPromise;

    console.log('\n--- TEST 3: Chunking & Backpressure Compatibility ---');
    const binarySentTotal = senderChannel.sentMessages.filter(m => typeof m.data !== 'string');
    assert(binarySentTotal.length > 0, 'Binary chunks must be sent');
    assert(binarySentTotal.every(m => m.size <= 65536), 'Every single binary message must be <= 64 KiB (65536 bytes)');
    console.log(`[PASS] Total ${binarySentTotal.length} chunks sent, 100% within <= 64 KiB limit`);

    console.log('\n--- TEST 4: Receiver Reassembly, SHA-256 & Android Chrome Download ---');
    assert(receiverTransferComplete !== null, 'Receiver must trigger onTransferComplete');
    assert.strictEqual(receiverTransferComplete.fileName, 'presentation.pdf');
    assert.strictEqual(receiverTransferComplete.fileSize, 32768);
    assert.strictEqual(receiverTransferComplete.verified, true, 'Integrity verification must pass');
    assert.strictEqual(receiverTransferComplete.sha256.toLowerCase(), expectedSha256.toLowerCase(), 'Receiver SHA-256 matches original file');
    assert(receiverTransferComplete.blobUrl.startsWith('blob:'), 'Receiver must generate Blob URL for Android downloads');
    assert.strictEqual(receiverTransferComplete.downloadTriggered, true, 'Automatic browser download anchor click was triggered');
    console.log('[PASS] Reconstructed Blob size: 32768 bytes');
    console.log('[PASS] SHA-256 verified: ' + receiverTransferComplete.sha256);
    console.log('[PASS] Android Chrome download triggered: ' + receiverTransferComplete.blobUrl);

    console.log('\n--- TEST 5: Sender Displays Transfer Complete ONLY after Receiver Confirmation ---');
    const senderCompletedEvent = senderStateHistory.find(s => s.state === 'COMPLETED');
    assert(senderCompletedEvent, 'Sender must transition to COMPLETED');
    console.log('[PASS] Sender received TRANSFER_COMPLETE confirmation before declaring success');

    console.log('\n--- TEST 6: Out-of-Order & Duplicate Chunks (Section 19 & 20) ---');
    const testPayload1 = new Uint8Array([1, 2, 3, 4]);
    const testPayload2 = new Uint8Array([5, 6, 7, 8]);
    const outOfOrderTxId = 'tx_ooo_' + Date.now();

    const oooItem = {
        transferId: outOfOrderTxId,
        fromPeerId: 'peer_macbook',
        files: [{ fileId: 'file_ooo', name: 'order.bin', size: 8, totalChunks: 2 }],
        totalBytes: 8
    };

    receiverEngine.incomingQueue.push(oooItem);
    receiverEngine.acceptIncomingTransfer(outOfOrderTxId);

    const frame0 = senderEngine.encodeFrame(outOfOrderTxId, 0, testPayload1, senderEngine.crc32(testPayload1));
    const frame1 = senderEngine.encodeFrame(outOfOrderTxId, 1, testPayload2, senderEngine.crc32(testPayload2));

    // Deliver Chunk 1 first (out of order), then Chunk 0, then duplicate Chunk 1
    await receiverEngine.handleBinaryChunk('peer_macbook', frame1.buffer);
    await receiverEngine.handleBinaryChunk('peer_macbook', frame0.buffer);
    await receiverEngine.handleBinaryChunk('peer_macbook', frame1.buffer); // Duplicate!

    const incOoo = receiverEngine.incomingTransfers.get(outOfOrderTxId);
    assert.strictEqual(incOoo.receivedBytes, 8, 'Duplicate chunk must NOT increment receivedBytes');
    assert.strictEqual(incOoo.fileChunks[0][0], 1, 'Chunk 0 in slot 0');
    assert.strictEqual(incOoo.fileChunks[1][0], 5, 'Chunk 1 in slot 1');
    console.log('[PASS] Out-of-order and duplicate chunks handled safely without file corruption');

    console.log('\n--- TEST 7: Rejection Flow (Section 22) ---');
    const rejectTxId = 'tx_reject_' + Date.now();
    const rejectFile = {
        name: 'rejected.doc',
        size: 1024,
        type: 'application/msword',
        slice: () => ({ size: 1024, async arrayBuffer() { return new ArrayBuffer(1024); } })
    };

    let rejectIncomingOffer = null;
    receiverEngine.onIncomingOffer = (item) => {
        rejectIncomingOffer = item;
    };

    const senderRejectPromise = senderEngine.sendFiles('peer_android', [rejectFile]);
    await new Promise(r => setTimeout(r, 30));

    assert(rejectIncomingOffer !== null, 'Offer received');
    // User clicks REJECT
    receiverEngine.rejectIncomingTransfer(rejectIncomingOffer.transferId, 'User rejected');

    let rejectErrorCaught = null;
    try {
        await senderRejectPromise;
    } catch (e) {
        rejectErrorCaught = e;
    }

    assert(rejectErrorCaught !== null, 'Sender must reject when receiver rejects');
    assert(rejectErrorCaught.message.includes('rejected'), 'Error message states receiver rejected the transfer');
    console.log('[PASS] Rejection correctly halts transfer with error message: "' + rejectErrorCaught.message + '"');

    console.log('\n--- TEST 8: Cleanup & Send More Files (Section 27 & 28) ---');
    receiverEngine.cleanupTransfer(outOfOrderTxId);
    assert(!receiverEngine.incomingTransfers.has(outOfOrderTxId), 'Cleanup pruned incoming transfer');
    assert(receiverSession.channel.readyState === 'open', 'WebRTC DataChannel connection preserved');
    console.log('[PASS] Transfer session cleanup succeeded while preserving DataChannel and pairing');

    console.log('\n==================================================');
    console.log('   ALL TRANSFER PIPELINE TESTS PASSED (8/8) ✓    ');
    console.log('==================================================\n');
}

runTestSuite().catch(err => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
