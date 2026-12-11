/**
 * Test Suite: Image file transfer & download verification
 * Tests that image files (e.g. HanjuA_Di_Last_Seen.jpg) trigger actual browser download
 * with their original filename and do NOT open in a browser tab as a raw blob URL.
 */

const assert = require('assert');
const http = require('http');
const WebSocket = require('ws');

async function getChromeWebSocketDebuggerUrl() {
    return new Promise((resolve, reject) => {
        http.get('http://127.0.0.1:9222/json', (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    const targets = JSON.parse(data);
                    const page = targets.find(t => t.type === 'page' && t.url.includes('/transfer'));
                    if (page && page.webSocketDebuggerUrl) {
                        resolve(page.webSocketDebuggerUrl);
                    } else {
                        const anyPage = targets.find(t => t.type === 'page');
                        if (anyPage) resolve(anyPage.webSocketDebuggerUrl);
                        else reject(new Error('No Chrome page target found on port 9222'));
                    }
                } catch (e) {
                    reject(e);
                }
            });
        }).on('error', reject);
    });
}

async function getChromeTargets() {
    return new Promise((resolve, reject) => {
        http.get('http://127.0.0.1:9222/json', (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                } catch (e) {
                    reject(e);
                }
            });
        }).on('error', reject);
    });
}

class CdpClient {
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.ws = null;
        this.id = 1;
        this.pending = new Map();
    }

    async connect() {
        return new Promise((resolve, reject) => {
            this.ws = new WebSocket(this.wsUrl);
            this.ws.on('open', resolve);
            this.ws.on('error', reject);
            this.ws.on('message', (raw) => {
                const msg = JSON.parse(raw);
                if (msg.id && this.pending.has(msg.id)) {
                    const { resolve, reject } = this.pending.get(msg.id);
                    this.pending.delete(msg.id);
                    if (msg.error) reject(new Error(msg.error.message));
                    else resolve(msg.result);
                }
            });
        });
    }

    async send(method, params = {}) {
        const id = this.id++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    async evaluate(expression) {
        const res = await this.send('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: true
        });
        if (res.exceptionDetails) {
            throw new Error('Evaluation exception: ' + JSON.stringify(res.exceptionDetails));
        }
        return res.result?.value;
    }

    close() {
        if (this.ws) this.ws.close();
    }
}

async function run() {
    console.log('==================================================');
    console.log('   NEXDROP IMAGE FILE DOWNLOAD TEST SUITE         ');
    console.log('==================================================\n');

    const wsUrl = await getChromeWebSocketDebuggerUrl();
    const cdp = new CdpClient(wsUrl);
    await cdp.connect();

    console.log('--- Step 1: Initialize Receiver Page ---');
    await cdp.send('Page.navigate', { url: 'http://localhost:4000/transfer?mode=receive' });
    await new Promise(r => setTimeout(r, 600));

    await cdp.evaluate(`new Promise(resolve => {
        const check = () => {
            if (window.AppState && window.NexDropTransferEngine) resolve(true);
            else setTimeout(check, 50);
        };
        check();
    })`);

    // Initial check of browser targets before image receive
    const initialTargets = await getChromeTargets();
    const initialBlobTabs = initialTargets.filter(t => t.url.startsWith('blob:'));
    assert.strictEqual(initialBlobTabs.length, 0, 'No blob URLs should be open initially');

    console.log('\n--- Step 2: Receive Image File "HanjuA_Di_Last_Seen.jpg" (4.2 MB) ---');
    await cdp.evaluate(`
        window.AppState.transferRole = 'RECEIVER';
        window.NexDropTransferEngine.onIncomingOffer({
            transferId: 'tx_image_test_404',
            fromPeerId: 'peer_macbook',
            senderName: 'Chrome on macOS',
            senderPlatform: 'macOS',
            files: [{
                fileId: 'file_img_1',
                name: 'HanjuA_Di_Last_Seen.jpg',
                fileName: 'HanjuA_Di_Last_Seen.jpg',
                size: 4404019,
                fileSize: 4404019,
                mimeType: 'image/jpeg'
            }],
            totalBytes: 4404019
        });
    `);

    await new Promise(r => setTimeout(r, 200));

    // Verify incoming prompt
    const promptState = await cdp.evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        fileName: window.AppState?.incomingTransfer?.fileName,
        hasAcceptBtn: !document.getElementById('btn-accept-transfer')?.classList.contains('hidden'),
        hasRejectBtn: !document.getElementById('btn-decline-transfer')?.classList.contains('hidden')
    })`);
    console.log('[PASS] Prompt state:', promptState);
    assert.strictEqual(promptState.status, 'pending');
    assert.strictEqual(promptState.fileName, 'HanjuA_Di_Last_Seen.jpg');
    assert.strictEqual(promptState.hasAcceptBtn, true);

    console.log('\n--- Step 3: Accept Transfer ---');
    await cdp.evaluate(`window.acceptIncomingFile('tx_image_test_404')`);
    await new Promise(r => setTimeout(r, 200));

    const acceptedState = await cdp.evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        acceptHidden: !!document.getElementById('btn-accept-transfer')
    })`);
    console.log('[PASS] After ACCEPT, status is:', acceptedState.status, '(Accept button removed)');
    assert.strictEqual(acceptedState.status, 'receiving');
    assert.strictEqual(acceptedState.acceptHidden, false);

    console.log('\n--- Step 4: Transfer Completes & Saves File ---');
    // Emulate receiver completing file download
    const completeResult = await cdp.evaluate(`(() => {
        let downloadParams = null;
        const originalDownload = window.downloadReceivedFile;
        window.downloadReceivedFile = function(args) {
            downloadParams = {
                hasBlob: !!args.blob,
                blobType: args.blob?.type,
                fileName: args.fileName,
                mimeType: args.mimeType
            };
            return originalDownload(args);
        };

        const imageBlob = new Blob(['image-content-bytes'], { type: 'image/jpeg' });
        window.NexDropTransferEngine.onTransferComplete({
            transferId: 'tx_image_test_404',
            fileId: 'file_img_1',
            fileName: 'HanjuA_Di_Last_Seen.jpg',
            fileSize: 4404019,
            mimeType: 'image/jpeg',
            blob: imageBlob,
            sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            verified: true,
            senderName: 'Chrome on macOS',
            senderPlatform: 'macOS'
        });

        window.downloadReceivedFile = originalDownload;
        return downloadParams;
    })()`);

    console.log('[PASS] downloadReceivedFile called automatically on complete with:', completeResult);
    assert.strictEqual(completeResult.hasBlob, true, 'Blob must be provided');
    assert.strictEqual(completeResult.fileName, 'HanjuA_Di_Last_Seen.jpg', 'Filename must match original');
    assert.strictEqual(completeResult.mimeType, 'image/jpeg', 'MIME type must match image/jpeg');

    await new Promise(r => setTimeout(r, 300));

    // Verify UI display
    const modalUi = await cdp.evaluate(`({
        heading: document.querySelector('#incoming-modal-card h3')?.textContent,
        fileName: document.getElementById('incoming-complete-filename')?.textContent,
        size: document.getElementById('incoming-complete-size')?.textContent,
        shaText: document.getElementById('incoming-complete-sha256')?.textContent?.trim(),
        downloadBtnTagName: document.getElementById('incoming-download-action-btn')?.tagName,
        downloadBtnHref: document.getElementById('incoming-download-action-btn')?.getAttribute('href'),
        downloadBtnAttr: document.getElementById('incoming-download-action-btn')?.getAttribute('download'),
        hasBlobInHtml: document.getElementById('incoming-modal-card')?.innerHTML.includes('blob:'),
        hasDoneBtn: !!document.getElementById('btn-done-transfer')
    })`);
    console.log('[PASS] Completed Modal UI:', modalUi);

    assert.strictEqual(modalUi.heading, '✓ File Received');
    assert.strictEqual(modalUi.fileName, 'HanjuA_Di_Last_Seen.jpg');
    assert.strictEqual(modalUi.size, '4.2 MB');
    assert(modalUi.shaText.includes('SHA-256 Verified'));
    assert.strictEqual(modalUi.downloadBtnTagName, 'BUTTON', 'Must be a BUTTON, not an anchor link!');
    assert.strictEqual(modalUi.downloadBtnHref, null, 'Must NOT have href attribute with blob URL!');
    assert.strictEqual(modalUi.downloadBtnAttr, 'HanjuA_Di_Last_Seen.jpg', 'Download attribute has original filename');
    assert.strictEqual(modalUi.hasBlobInHtml, false, 'No blob: URL allowed anywhere in modal HTML!');
    assert.strictEqual(modalUi.hasDoneBtn, true);

    console.log('\n--- Step 5: Verify NO Browser Tabs Were Opened for blob: URL ---');
    const postTargets = await getChromeTargets();
    const postBlobTabs = postTargets.filter(t => t.url.startsWith('blob:'));
    console.log(`[PASS] Number of blob: tabs open in Chrome: ${postBlobTabs.length}`);
    assert.strictEqual(postBlobTabs.length, 0, 'ZERO tabs should be navigated to blob: URLs!');

    console.log('\n--- Step 6: User Taps [ Open / Download ] Button ---');
    const userTapResult = await cdp.evaluate(`(() => {
        let tapped = false;
        let tappedFilename = null;
        const original = window.downloadReceivedFile;
        window.downloadReceivedFile = function(args) {
            tapped = true;
            tappedFilename = args.fileName;
            return original(args);
        };
        document.getElementById('incoming-download-action-btn')?.click();
        window.downloadReceivedFile = original;
        return { tapped, tappedFilename };
    })()`);
    console.log('[PASS] Open / Download button click executed:', userTapResult);
    assert.strictEqual(userTapResult.tapped, true);
    assert.strictEqual(userTapResult.tappedFilename, 'HanjuA_Di_Last_Seen.jpg');

    // Confirm again no blob tab was created after tapping button
    const postClickTargets = await getChromeTargets();
    const postClickBlobTabs = postClickTargets.filter(t => t.url.startsWith('blob:'));
    assert.strictEqual(postClickBlobTabs.length, 0, 'ZERO tabs open after clicking Open / Download button!');

    console.log('\n--- Step 7: User Clicks Done ---');
    await cdp.evaluate(`document.getElementById('btn-done-transfer')?.click()`);
    await new Promise(r => setTimeout(r, 200));

    const finalState = await cdp.evaluate(`({
        status: window.AppState?.incomingTransfer?.status,
        blob: window.AppState?.incomingTransfer?.blob,
        modalHidden: document.getElementById('incoming-modal')?.classList.contains('hidden')
    })`);
    console.log('[PASS] State after Done:', finalState);
    assert.strictEqual(finalState.status, 'idle');
    assert.strictEqual(finalState.blob, null, 'Blob reference cleaned up');
    assert.strictEqual(finalState.modalHidden, true);

    cdp.close();
    console.log('\n==================================================');
    console.log('   ALL IMAGE FILE DOWNLOAD TESTS PASSED! ✓        ');
    console.log('==================================================');
}

run().catch(err => {
    console.error('IMAGE DOWNLOAD TEST FAILED:', err);
    process.exit(1);
});
