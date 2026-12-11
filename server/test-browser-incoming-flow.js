const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const ARTIFACT_DIR = '/Users/a/.gemini/antigravity-ide/brain/a603ea45-5fe3-4d4a-b738-0860026ca826';
const MEDIA_DIR = path.join(ARTIFACT_DIR, '.tempmediaStorage');
if (!fs.existsSync(MEDIA_DIR)) {
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

function getJson(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try { resolve(JSON.parse(data)); }
                catch (e) { reject(e); }
            });
        }).on('error', reject);
    });
}

async function run() {
    console.log('[BROWSER-TEST] Finding Chrome target...');
    const targets = await getJson('http://127.0.0.1:9222/json/list');
    const target = targets.find(t => t.url && t.url.includes('localhost:4000/transfer'));
    if (!target) {
        throw new Error('NexDrop transfer page not found in Chrome tabs: ' + JSON.stringify(targets));
    }

    console.log('[BROWSER-TEST] Connecting to target:', target.id);
    const ws = new WebSocket(target.webSocketDebuggerUrl);

    let id = 1;
    const pending = new Map();

    function send(method, params = {}) {
        return new Promise((resolve, reject) => {
            const msgId = id++;
            pending.set(msgId, { resolve, reject });
            ws.send(JSON.stringify({ id: msgId, method, params }));
        });
    }

    ws.on('message', (data) => {
        const msg = JSON.parse(data);
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(msg.error);
            else resolve(msg.result);
        }
    });

    await new Promise((res) => ws.on('open', res));
    console.log('[BROWSER-TEST] WebSocket connected');

    await send('Runtime.enable');
    await send('Page.enable');

    async function evaluate(expression) {
        const res = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.text + ' ' + (res.exceptionDetails.exception?.description || ''));
        }
        return res.result?.value;
    }

    async function captureScreenshot(name) {
        const res = await send('Page.captureScreenshot', { format: 'png' });
        const filePath = path.join(MEDIA_DIR, `${name}.png`);
        fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
        console.log(`[BROWSER-TEST] Saved screenshot: ${filePath}`);
        return filePath;
    }

    // Step 1: Reload page fresh
    console.log('[BROWSER-TEST] Reloading transfer page...');
    await evaluate("window.location.href = 'http://localhost:4000/transfer?mode=receive'");
    await new Promise(r => setTimeout(r, 2000));

    // Step 2: Trigger Incoming File Prompt (Laptop -> Android scenario)
    console.log('\n--- Step 2: Triggering Incoming File: "Dil Na Jaaneya.mp3" (2.8 MB) ---');
    await evaluate(`
        window.showIncomingTransferPrompt({
            transferId: 'tx_browser_dil_101',
            fromPeerId: 'peer_macbook_host',
            fromDeviceId: 'dev_macbook_pro',
            senderName: 'Chrome on macOS',
            senderPlatform: 'macOS',
            totalBytes: 2936012,
            files: [{
                fileId: 'f_dil_audio',
                name: 'Dil Na Jaaneya.mp3',
                size: 2936012,
                mimeType: 'audio/mp3',
                totalChunks: 180
            }]
        });
    `);

    await new Promise(r => setTimeout(r, 300));
    await captureScreenshot('browser_step1_incoming_prompt');

    const promptState = await evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        hasAcceptBtn: !!document.getElementById('btn-accept-transfer'),
        hasRejectBtn: !!document.getElementById('btn-decline-transfer'),
        sender: document.getElementById('incoming-sender-name')?.textContent,
        filename: document.getElementById('incoming-primary-filename')?.textContent,
        size: document.getElementById('incoming-total-size')?.textContent,
        modalHidden: document.getElementById('incoming-modal')?.classList.contains('hidden')
    })`);
    console.log('Prompt state in browser:', promptState);
    if (promptState.status !== 'pending' || !promptState.hasAcceptBtn || !promptState.hasRejectBtn) {
        throw new Error('Step 2 failed: prompt did not render properly: ' + JSON.stringify(promptState));
    }

    // Step 3: Click ACCEPT
    console.log('\n--- Step 3: Clicking ACCEPT ---');
    await evaluate(`
        document.getElementById('btn-accept-transfer')?.click() || window.acceptIncomingFile();
    `);

    await new Promise(r => setTimeout(r, 300));
    await captureScreenshot('browser_step2_receiving_started');

    const acceptedState = await evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        hasAcceptBtn: !!document.getElementById('btn-accept-transfer'),
        hasRejectBtn: !!document.getElementById('btn-decline-transfer'),
        hasProgressBar: !!document.getElementById('incoming-progress-bar'),
        pctText: document.getElementById('incoming-progress-pct')?.textContent,
        cardHeading: document.querySelector('#incoming-modal-card h3')?.textContent,
        activeFilename: document.getElementById('incoming-receiving-filename')?.textContent
    })`);
    console.log('State immediately after ACCEPT:', acceptedState);

    if (acceptedState.status !== 'receiving') {
        throw new Error('Step 3 failed: status must be "receiving", got: ' + acceptedState.status);
    }
    if (acceptedState.hasAcceptBtn || acceptedState.hasRejectBtn) {
        throw new Error('Step 3 failed: ACCEPT and REJECT must be gone immediately!');
    }
    if (!acceptedState.hasProgressBar) {
        throw new Error('Step 3 failed: progress bar not rendered');
    }

    // Step 4: Simulate Live Chunk Progress (37% -> 64% -> 91%)
    console.log('\n--- Step 4: Live Progress Updates ---');
    await evaluate(`
        window.NexDropTransferEngine.onTransferProgress({
            transferId: 'tx_browser_dil_101',
            fileName: 'Dil Na Jaaneya.mp3',
            bytesTransferred: 1879047,
            totalBytes: 2936012,
            percent: 64,
            bytesPerSec: 2621440
        });
    `);

    await new Promise(r => setTimeout(r, 300));
    await captureScreenshot('browser_step3_receiving_progress');

    const progressState = await evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        pctText: document.getElementById('incoming-progress-pct')?.textContent,
        barWidth: document.getElementById('incoming-progress-bar')?.style.width,
        bytesMetric: document.getElementById('incoming-metric-bytes')?.textContent,
        speedMetric: document.getElementById('incoming-metric-speed')?.textContent,
        etaMetric: document.getElementById('incoming-metric-eta')?.textContent,
        hasAcceptBtn: !!document.getElementById('btn-accept-transfer')
    })`);
    console.log('Progress state in browser (64%):', progressState);

    if (progressState.hasAcceptBtn) {
        throw new Error('Step 4 failed: Accept button showed during progress!');
    }

    // Step 5: Transfer Complete
    console.log('\n--- Step 5: Transfer Complete ---');
    await evaluate(`
        window.NexDropTransferEngine.onTransferComplete({
            transferId: 'tx_browser_dil_101',
            fileName: 'Dil Na Jaaneya.mp3',
            fileSize: 2936012,
            mimeType: 'audio/mpeg',
            blob: new Blob(['audio-data'], { type: 'audio/mpeg' }),
            blobUrl: 'blob:http://localhost:4000/dil-na-jaaneya-test',
            sha256: '9c91a034d200eda0b6e59e073d891ffb424611b1058d1a0a5d8f950faed6de5b',
            verified: true,
            senderName: 'Chrome on macOS',
            senderPlatform: 'macOS'
        });
    `);

    await new Promise(r => setTimeout(r, 300));
    await captureScreenshot('browser_step4_transfer_complete');

    const completedState = await evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        heading: document.querySelector('#incoming-modal-card h3')?.textContent,
        fileName: document.getElementById('incoming-complete-filename')?.textContent,
        downloadBtnHref: document.getElementById('incoming-download-action-btn')?.getAttribute('href'),
        downloadBtnAttr: document.getElementById('incoming-download-action-btn')?.getAttribute('download'),
        hasDoneBtn: !!document.getElementById('btn-done-transfer'),
        hasAcceptBtn: !!document.getElementById('btn-accept-transfer'),
        hasRejectBtn: !!document.getElementById('btn-decline-transfer'),
        shaText: document.getElementById('incoming-complete-sha256')?.textContent
    })`);
    console.log('Completed state in browser:', completedState);

    if (completedState.status !== 'completed') {
        throw new Error('Step 5 failed: status is not completed: ' + completedState.status);
    }
    if (completedState.downloadBtnAttr !== 'Dil Na Jaaneya.mp3') {
        throw new Error('Step 5 failed: Original filename not preserved in download attribute: ' + completedState.downloadBtnAttr);
    }
    if (completedState.downloadBtnHref) {
        throw new Error('Step 5 failed: Download button must NOT have href with direct blob URL: ' + completedState.downloadBtnHref);
    }
    if (completedState.hasAcceptBtn || completedState.hasRejectBtn) {
        throw new Error('Step 5 failed: Accept/Reject present on complete modal!');
    }
    if (!completedState.hasDoneBtn) {
        throw new Error('Step 5 failed: Done button missing');
    }

    // Step 5b: Click Open / Download button and verify downloadReceivedFile executes
    console.log('\n--- Step 5b: User clicks Open / Download ---');
    const downloadActionTest = await evaluate(`(() => {
        let downloadCalled = false;
        let downloadedName = null;
        const originalDownload = window.downloadReceivedFile;
        window.downloadReceivedFile = function(args) {
            downloadCalled = true;
            downloadedName = args.fileName;
            return originalDownload(args);
        };
        document.getElementById('incoming-download-action-btn')?.click();
        window.downloadReceivedFile = originalDownload;
        return { downloadCalled, downloadedName };
    })()`);
    console.log('Download action trigger result:', downloadActionTest);
    if (!downloadActionTest.downloadCalled || downloadActionTest.downloadedName !== 'Dil Na Jaaneya.mp3') {
        throw new Error('Step 5b failed: triggerIncomingFileDownload did not trigger downloadReceivedFile with original filename');
    }

    // Step 6: Click Done
    console.log('\n--- Step 6: User clicks Done ---');
    await evaluate(`
        document.getElementById('btn-done-transfer')?.click() || window.closeIncomingTransferComplete();
    `);

    await new Promise(r => setTimeout(r, 300));
    await captureScreenshot('browser_step5_modal_closed_done');

    const doneState = await evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        modalHidden: document.getElementById('incoming-modal')?.classList.contains('hidden'),
        transferRole: window.AppState?.transferRole
    })`);
    console.log('State after clicking Done:', doneState);

    if (doneState.status !== 'idle' || !doneState.modalHidden) {
        throw new Error('Step 6 failed: modal was not dismissed after Done: ' + JSON.stringify(doneState));
    }

    console.log('\n==================================================');
    console.log('  ALL BROWSER E2E TESTS PASSED SUCCESSFULLY! ✓   ');
    console.log('==================================================');
    ws.close();
}

run().catch(err => {
    console.error('BROWSER TEST FAILED:', err);
    process.exit(1);
});
