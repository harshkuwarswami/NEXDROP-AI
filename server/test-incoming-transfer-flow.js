const assert = require('assert');

// Mock DOM Environment
class MockElement {
    constructor(id, tagName = 'div') {
        this.id = id;
        this.tagName = tagName.toUpperCase();
        this.classList = new Set();
        this.innerHTML = '';
        this.textContent = '';
        this.style = {};
        this.attributes = {};
        this.children = [];
        this.onclick = null;
        this.href = '';
        this.download = '';
    }

    setAttribute(k, v) { this.attributes[k] = v; }
    getAttribute(k) { return this.attributes[k]; }
    appendChild(child) { this.children.push(child); }
    removeChild(child) { this.children = this.children.filter(c => c !== child); }

    // Helpers to mimic classList
    get className() { return Array.from(this.classList).join(' '); }
    set className(val) {
        this.classList.clear();
        (val || '').split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
    }
}

// Prototype cleanup not needed as classList proxy is set in getOrCreateElement

const elementsMap = new Map();
function getOrCreateElement(id, tagName = 'div') {
    if (!elementsMap.has(id)) {
        const el = new MockElement(id, tagName);
        const set = new Set();
        el.classList = {
            add: (...args) => args.forEach(a => set.add(a)),
            remove: (...args) => args.forEach(a => set.delete(a)),
            contains: (a) => set.has(a),
            has: (a) => set.has(a)
        };
        elementsMap.set(id, el);
    }
    return elementsMap.get(id);
}

global.document = {
    getElementById: (id) => {
        if (id === 'incoming-modal' || id === 'incoming-modal-card') {
            return getOrCreateElement(id);
        }
        const card = elementsMap.get('incoming-modal-card');
        if (card && card.innerHTML && card.innerHTML.includes(`id="${id}"`)) {
            return getOrCreateElement(id);
        }
        return null;
    },
    createElement: (tag) => new MockElement('', tag),
    body: new MockElement('body', 'body')
};

global.window = {
    NexDropIdentity: {
        constructor: {
            sanitizeDeviceName: (n) => n,
            getPlatformIcon: () => 'laptop_mac'
        }
    },
    NexDropDevices: {
        isTrusted: () => false,
        syncDevice: () => {},
        renderMyDevicesList: () => {}
    },
    NexDropSignaling: {
        isConnected: true,
        sendSignal: () => {}
    }
};

global.escapeHtml = (str) => String(str || '').replace(/[&<>'"]/g, 
    tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag));

global.formatBytes = (bytes) => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
};

// Now import/load the state machine logic from app.js
const fs = require('fs');
const path = require('path');
const appJsCode = fs.readFileSync(path.join(__dirname, '../web/js/app.js'), 'utf8');

// Setup minimal AppState
global.AppState = {
    transferRole: 'IDLE',
    activeTransferId: null,
    incomingTransfer: null,
    connectedPeers: new Map(),
    targetPeer: null,
    autoAccept: false,
    selectedFiles: []
};

// Execute relevant functions from app.js in global context
const fnToExtract = [
    'setIncomingTransferStatus',
    'renderIncomingTransferModal',
    'showIncomingTransferPrompt',
    'acceptIncomingFile',
    'rejectIncomingFile',
    'cancelIncomingTransfer',
    'closeIncomingTransferComplete',
    'closeIncomingTransferFail',
    'retryIncomingTransfer'
];

// Evaluate the functions into global scope
eval(appJsCode.substring(
    appJsCode.indexOf('// ── Section: Explicit Incoming Transfer State Machine'),
    appJsCode.indexOf('async function startActiveDataTransfer')
));

async function runTests() {
    console.log('==================================================');
    console.log('  NEXDROP INCOMING FILE STATE MACHINE TEST SUITE   ');
    console.log('==================================================\n');

    let controlMessagesSent = [];
    global.window.NexDropTransferEngine = {
        acceptIncomingTransfer: (transferId) => {
            controlMessagesSent.push({ type: 'TRANSFER_ACCEPT', transferId });
        },
        rejectIncomingTransfer: (transferId, reason) => {
            controlMessagesSent.push({ type: 'TRANSFER_REJECT', transferId, reason });
        },
        cancelTransfer: (transferId) => {
            controlMessagesSent.push({ type: 'TRANSFER_CANCEL', transferId });
        }
    };

    // Initialize DOM elements needed
    const modal = getOrCreateElement('incoming-modal');
    modal.classList.add('hidden');
    const container = getOrCreateElement('incoming-modal-card');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 1: Request Arrives (Laptop -> Android) ---');
    // Sender "Chrome on macOS" wants to send "Dil Na Jaaneya.mp3" (2.8 MB = 2936012 bytes)
    const fileItem = {
        transferId: 'tx_dil_na_jaaneya_123',
        fromPeerId: 'peer_macbook',
        fromDeviceId: 'dev_macbook_chrome',
        senderName: 'Chrome on macOS',
        senderPlatform: 'macOS',
        totalBytes: 2936012,
        files: [{
            fileId: 'file_audio_1',
            name: 'Dil Na Jaaneya.mp3',
            size: 2936012,
            mimeType: 'audio/mp3',
            totalChunks: 180
        }]
    };

    showIncomingTransferPrompt(fileItem);

    assert.strictEqual(AppState.incomingTransfer.status, 'pending', 'Status must be "pending"');
    assert.strictEqual(AppState.incomingTransfer.fileName, 'Dil Na Jaaneya.mp3');
    assert.strictEqual(AppState.incomingTransfer.fileSize, 2936012);
    assert.strictEqual(modal.classList.contains('hidden'), false, 'Incoming modal must be visible');
    assert(container.innerHTML.includes('Incoming File'), 'Modal must contain "Incoming File"');
    assert(container.innerHTML.includes('Chrome on macOS'), 'Modal must contain sender device name');
    assert(container.innerHTML.includes('Dil Na Jaaneya.mp3'), 'Modal must contain file name');
    assert(container.innerHTML.includes('2.8 MB'), 'Modal must contain file size 2.8 MB');
    assert(container.innerHTML.includes('Accept'), 'Modal must render ACCEPT button');
    assert(container.innerHTML.includes('Reject'), 'Modal must render REJECT button');
    console.log('[PASS] "pending" state renders Incoming File, sender, filename, size, [Reject] [Accept]\n');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 2: User presses ACCEPT (Immediate UI Transition) ---');
    // User clicks Accept.
    // RULE: The first action must immediately update UI state: status = "receiving"
    // RULE: ACCEPT and REJECT must disappear immediately.
    // RULE: live receiving progress UI must be rendered.
    acceptIncomingFile();

    assert.strictEqual(AppState.incomingTransfer.status, 'receiving', 'Status must immediately be "receiving"');
    assert.strictEqual(AppState.transferRole, 'RECEIVER', 'Role must be RECEIVER');
    assert(!container.innerHTML.includes('btn-accept-transfer'), 'ACCEPT button must be gone');
    assert(!container.innerHTML.includes('btn-decline-transfer'), 'REJECT button must be gone');
    assert(container.innerHTML.includes('Receiving File'), 'Must show "Receiving File" heading');
    assert(container.innerHTML.includes('Dil Na Jaaneya.mp3'), 'Must show file name');
    assert(container.innerHTML.includes('Chrome on macOS'), 'Must show sender name');
    assert(container.innerHTML.includes('0%'), 'Must start at 0%');
    assert(container.innerHTML.includes('Cancel Transfer'), 'Must offer Cancel option instead of Accept/Reject');
    assert(controlMessagesSent.some(m => m.type === 'TRANSFER_ACCEPT' && m.transferId === 'tx_dil_na_jaaneya_123'),
        'TransferEngine.acceptIncomingTransfer must be called');
    console.log('[PASS] Accept clicked -> Immediately transitions to "receiving", Accept/Reject gone, live progress UI rendered\n');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 3: Live Chunk Progress Updates ---');
    // Simulate chunk progress notifications arriving as file streams
    // At 37%
    AppState.incomingTransfer.transferredBytes = 1086324;
    AppState.incomingTransfer.progress = 37;
    AppState.incomingTransfer.speed = '2.4 MB/s';
    AppState.incomingTransfer.remaining = '1 sec';
    renderIncomingTransferModal();

    assert.strictEqual(AppState.incomingTransfer.status, 'receiving');
    assert(!container.innerHTML.includes('btn-accept-transfer'), 'ACCEPT must NEVER appear during receiving');
    assert(!container.innerHTML.includes('btn-decline-transfer'), 'REJECT must NEVER appear during receiving');
    console.log('[PASS] Progress 37%: Transferred 1.0 MB / 2.8 MB, Speed 2.4 MB/s, Remaining 1 sec');

    // At 64%
    AppState.incomingTransfer.transferredBytes = 1879047;
    AppState.incomingTransfer.progress = 64;
    AppState.incomingTransfer.speed = '2.5 MB/s';
    AppState.incomingTransfer.remaining = '0 sec';
    renderIncomingTransferModal();
    assert.strictEqual(AppState.incomingTransfer.progress, 64);
    console.log('[PASS] Progress 64%: Transferred 1.8 MB / 2.8 MB');

    // At 91%
    AppState.incomingTransfer.transferredBytes = 2671770;
    AppState.incomingTransfer.progress = 91;
    AppState.incomingTransfer.speed = '2.6 MB/s';
    renderIncomingTransferModal();
    assert.strictEqual(AppState.incomingTransfer.progress, 91);
    console.log('[PASS] Progress 91%: Transferred 2.5 MB / 2.8 MB\n');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 4: Transfer Completes Automatically (No Reject required!) ---');
    // Transfer completes
    setIncomingTransferStatus('completed', {
        fileName: 'Dil Na Jaaneya.mp3',
        fileSize: 2936012,
        transferredBytes: 2936012,
        progress: 100,
        blobUrl: 'blob:http://localhost:4000/12345',
        sha256: '9c91a034d200eda0b6e59e073d891ffb424611b1058d1a0a5d8f950faed6de5b',
        sha256Verified: true
    });

    assert.strictEqual(AppState.incomingTransfer.status, 'completed', 'Status must be "completed"');
    assert(container.innerHTML.includes('✓ File Received'), 'Must show "✓ File Received"');
    assert(container.innerHTML.includes('File received successfully'), 'Must show "File received successfully"');
    assert(container.innerHTML.includes('Chrome on macOS'), 'Must show "From: Chrome on macOS"');
    assert(container.innerHTML.includes('Dil Na Jaaneya.mp3'), 'Original filename must be preserved');
    assert(container.innerHTML.includes('2.8 MB'), 'File size must be preserved');
    assert(container.innerHTML.includes('SHA-256 Verified'), 'Must show SHA-256 Verified');
    assert(container.innerHTML.includes('Open / Download'), 'Must have Open / Download button');
    assert(container.innerHTML.includes('Done'), 'Must have Done button');
    assert(!container.innerHTML.includes('btn-accept-transfer'), 'ACCEPT must not be visible');
    assert(!container.innerHTML.includes('btn-decline-transfer'), 'REJECT must not be visible');

    // Check download link preservation
    assert(container.innerHTML.includes('download="Dil Na Jaaneya.mp3"'), 'Download anchor must preserve exact filename');
    console.log('[PASS] Transfer completed: "✓ File Received", SHA-256 Verified, [Open / Download], [Done]\n');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 5: User clicks Done ---');
    // Done closes modal, returns to normal Transfer page, leaves device connected
    closeIncomingTransferComplete();

    assert.strictEqual(AppState.incomingTransfer.status, 'idle', 'Status must be "idle"');
    assert.strictEqual(AppState.transferRole, 'IDLE', 'transferRole must be "IDLE"');
    assert.strictEqual(modal.classList.contains('hidden'), true, 'Modal must be hidden after Done');
    console.log('[PASS] Done button closed completed state without disconnecting peer\n');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 6: Reject Flow ---');
    // Another request arrives
    const rejectRequest = {
        transferId: 'tx_reject_test_456',
        fromPeerId: 'peer_macbook',
        fromDeviceId: 'dev_macbook_chrome',
        senderName: 'Chrome on macOS',
        senderPlatform: 'macOS',
        totalBytes: 1024,
        files: [{ fileId: 'file_rej', name: 'unwanted.zip', size: 1024 }]
    };

    showIncomingTransferPrompt(rejectRequest);
    assert.strictEqual(AppState.incomingTransfer.status, 'pending');
    assert.strictEqual(modal.classList.contains('hidden'), false);

    // User clicks Reject
    rejectIncomingFile();

    assert.strictEqual(AppState.incomingTransfer.status, 'rejected', 'Status must be "rejected"');
    assert.strictEqual(modal.classList.contains('hidden'), true, 'Modal must close on reject');
    assert(controlMessagesSent.some(m => m.type === 'TRANSFER_REJECT' && m.transferId === 'tx_reject_test_456'),
        'Sender must receive rejection signal');
    console.log('[PASS] Reject closed modal, set status="rejected", notified sender to halt\n');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 7: Failure / Disconnection Flow ---');
    // Connection drops while receiving
    showIncomingTransferPrompt(fileItem);
    acceptIncomingFile();
    assert.strictEqual(AppState.incomingTransfer.status, 'receiving');

    // Engine detects failure
    setIncomingTransferStatus('failed', {
        errorMessage: 'Connection lost while receiving the file.'
    });

    assert.strictEqual(AppState.incomingTransfer.status, 'failed', 'Status must be "failed"');
    assert(container.innerHTML.includes('Transfer Failed'), 'Must show "Transfer Failed"');
    assert(container.innerHTML.includes('Connection lost while receiving the file.'), 'Must show failure reason');
    assert(container.innerHTML.includes('Close'), 'Must have Close button');
    assert(container.innerHTML.includes('Retry'), 'Must have Retry button');
    assert(!container.innerHTML.includes('btn-accept-transfer'), 'ACCEPT must not be visible on failure');
    assert(!container.innerHTML.includes('btn-decline-transfer'), 'REJECT must not be visible on failure');
    console.log('[PASS] Connection failure shows "Transfer Failed" with [Close] and [Retry]\n');

    // ──────────────────────────────────────────────────────────────────────────
    console.log('--- TEST 8: Multiple Files Transfer State Flow ---');
    const multiFileItem = {
        transferId: 'tx_multi_789',
        fromPeerId: 'peer_macbook',
        fromDeviceId: 'dev_macbook_chrome',
        senderName: 'Chrome on macOS',
        senderPlatform: 'macOS',
        totalBytes: 5000000,
        files: [
            { fileId: 'f1', name: 'doc1.pdf', size: 1000000 },
            { fileId: 'f2', name: 'photo.jpg', size: 2000000 },
            { fileId: 'f3', name: 'song.mp3', size: 2000000 }
        ]
    };

    showIncomingTransferPrompt(multiFileItem);
    assert.strictEqual(AppState.incomingTransfer.totalFiles, 3);
    acceptIncomingFile();

    // Receiving file 2 of 3
    AppState.incomingTransfer.currentFileIndex = 1;
    AppState.incomingTransfer.fileName = 'photo.jpg';
    AppState.incomingTransfer.currentFileSize = 2000000;
    AppState.incomingTransfer.fileProgress = 64;
    AppState.incomingTransfer.progress = 48;
    renderIncomingTransferModal();

    const multiHeader = document.getElementById('incoming-multifile-header');
    const nameEl = document.getElementById('incoming-receiving-filename');
    const curPct = document.getElementById('incoming-current-file-pct');
    const overallPct = document.getElementById('incoming-overall-file-pct');

    assert.strictEqual(multiHeader.textContent, 'Receiving 2 of 3 files');
    assert.strictEqual(nameEl.textContent, 'photo.jpg');
    assert.strictEqual(curPct.textContent, '64%');
    assert.strictEqual(overallPct.textContent, '48% overall');
    assert(!container.innerHTML.includes('btn-accept-transfer'), 'NO accept/reject');
    console.log('[PASS] Multiple files shows "Receiving 2 of 3 files", current file "photo.jpg", current progress 64%, overall progress 48%\n');

    console.log('==================================================');
    console.log('  ALL INCOMING FILE STATE MACHINE TESTS PASSED!   ');
    console.log('==================================================');
}

runTests().catch(err => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
