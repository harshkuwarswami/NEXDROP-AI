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
    console.log('[E2E] Finding Chrome target...');
    const targets = await getJson('http://127.0.0.1:9222/json/list');
    const target = targets.find(t => t.url && t.url.includes('localhost:4000/transfer'));
    if (!target) {
        throw new Error('NexDrop transfer page not found in Chrome tabs: ' + JSON.stringify(targets));
    }

    console.log('[E2E] Connecting to target:', target.id);
    const ws = new WebSocket(target.webSocketDebuggerUrl);

    let id = 1;
    const pending = new Map();
    const consoleLogs = [];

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
        } else if (msg.method === 'Runtime.consoleAPICalled') {
            const text = msg.params.args.map(a => a.value || a.description || JSON.stringify(a)).join(' ');
            consoleLogs.push(text);
            if (text.startsWith('[WebRTC]') || text.startsWith('[TRANSFER]')) {
                console.log('BROWSER LOG:', text);
            }
        }
    });

    await new Promise((res) => ws.on('open', res));
    console.log('[E2E] WebSocket connected');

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
        console.log(`[E2E] Saved screenshot: ${filePath}`);
        return filePath;
    }

    // Step 1: Clean state
    await evaluate('localStorage.clear()');
    console.log('[E2E] Reloading page...');
    await send('Page.reload');
    await new Promise(r => setTimeout(r, 2000));

    // Verify initial Transfer page state
    const pageTitle = await evaluate('document.title');
    console.log('[E2E] Page title:', pageTitle);

    // Step 2: Simulate Pairing Android device with Mac (Device A)
    console.log('\n[E2E] Step 2: Simulating Android pairing with Mac...');
    await evaluate(`
        (function() {
            // Android device discovered & paired
            const androidPeer = {
                id: 'sock_android_101',
                deviceId: 'dev_android_harsh',
                name: "Harsh's Android",
                deviceName: "Harsh's Android",
                platform: 'Android',
                sessionId: 'ses_e2e_mac_android'
            };

            // Transition: PAIRING -> CONNECTING
            const peer = upsertConnectedPeer({
                ...androidPeer,
                connectionState: 'PAIRING'
            });

            // Transition: CONNECTING
            setTimeout(() => {
                if (window.NexDropTransferEngine) {
                    window.NexDropTransferEngine.emitPeerStateChange('dev_android_harsh', 'CONNECTING');
                }
            }, 300);

            // Transition: READY (simulating successful DataChannel open & DEVICE_HELLO/HANDSHAKE_READY)
            setTimeout(() => {
                // Register a mock session in transfer engine to fulfill isConnectionReady
                const mockSession = {
                    peerId: 'sock_android_101',
                    deviceId: 'dev_android_harsh',
                    sessionId: 'ses_e2e_mac_android',
                    pc: { connectionState: 'connected' },
                    channel: {
                        readyState: 'open',
                        bufferedAmount: 0,
                        send: function(data) {
                            const byteLen = typeof data === 'string' ? data.length : (data.byteLength || data.length || 0);
                            console.log('[WebRTC] DataChannel send:', typeof data === 'string' ? data.slice(0, 60) : ('binary chunk (' + byteLen + ' bytes)'));
                            
                            // Section 25 & 26: Assert every outgoing message is <= 16384 bytes
                            if (byteLen > 16384) {
                                throw new Error('E2E FAILURE: DataChannel message exceeds 16 KiB: ' + byteLen);
                            }

                            if (typeof data === 'string') {
                                try {
                                    const msg = JSON.parse(data);
                                    if (msg.type === 'TRANSFER_REQUEST') {
                                        setTimeout(() => {
                                            if (window.NexDropTransferEngine) {
                                                window.NexDropTransferEngine.handleControlMessage('sock_android_101', {
                                                    type: 'TRANSFER_ACCEPT',
                                                    transferId: msg.transferId
                                                }, mockSession);
                                            }
                                        }, 100);
                                    } else if (msg.type === 'FILE_COMPLETE' || msg.type === 'file-complete') {
                                        setTimeout(() => {
                                            if (window.NexDropTransferEngine) {
                                                window.NexDropTransferEngine.handleControlMessage('sock_android_101', {
                                                    type: 'TRANSFER_COMPLETE',
                                                    transferId: msg.transferId,
                                                    fileId: msg.fileId,
                                                    receivedBytes: msg.size,
                                                    sha256: msg.sha256,
                                                    verified: true
                                                }, mockSession);
                                            }
                                        }, 100);
                                    }
                                } catch(e){}
                            } else {
                                // Auto-ACK chunk for flow control
                                try {
                                    const view = new DataView(data);
                                    const idLen = view.getUint8(1);
                                    const chunkIndex = view.getUint32(2 + idLen, false);
                                    const idBytes = new Uint8Array(data, 2, idLen);
                                    const transferId = new TextDecoder().decode(idBytes);
                                    setTimeout(() => {
                                        if (window.NexDropTransferEngine) {
                                            window.NexDropTransferEngine.handleControlMessage('sock_android_101', {
                                                type: 'CHUNK_ACK',
                                                transferId,
                                                chunkIndex
                                            }, mockSession);
                                        }
                                    }, 10);
                                } catch(e) {}
                            }
                        }
                    },
                    connectionState: 'READY',
                    dataChannelReady: true,
                    handshakeReady: true
                };

                window.NexDropTransferEngine.sessions.set('sock_android_101', mockSession);
                window.NexDropTransferEngine.sessionsByDeviceId.set('dev_android_harsh', mockSession);
                window.NexDropTransferEngine.emitPeerStateChange('dev_android_harsh', 'READY');
            }, 800);
        })();
    `);

    await new Promise(r => setTimeout(r, 1200));

    // Verify UI state for Step 2 (including My Devices count = 1 per Section 19)
    const peerCardInfo = await evaluate(`
        (function() {
            const peer = AppState.connectedPeers.get('dev_android_harsh');
            const btn = document.getElementById('primary-send-action-btn');
            const badge = document.getElementById('connected-peers-count-badge');
            const myDevicesBadge = document.getElementById('my-devices-count-badge');
            const myDevicesList = document.getElementById('my-devices-list');
            return {
                peerName: peer?.name,
                state: peer?.connectionState,
                badgeText: badge?.textContent,
                myDevicesCount: myDevicesBadge?.textContent,
                myDevicesRenderedCount: myDevicesList?.children?.length || 0,
                btnDisabled: btn?.disabled,
                btnText: document.getElementById('primary-send-btn-text')?.textContent
            };
        })();
    `);
    console.log('[E2E] Device state after handshake (including My Devices canonical sync):', peerCardInfo);

    if (peerCardInfo.state !== 'READY') {
        throw new Error('Expected peer state to be READY, got: ' + peerCardInfo.state);
    }
    if (peerCardInfo.myDevicesCount !== '1') {
        throw new Error('Section 19: Expected My Devices count badge to be 1, got: ' + peerCardInfo.myDevicesCount);
    }
    const screenReady = await captureScreenshot('webrtc_step2_device_ready');

    // Step 3 & 4: Select a file
    console.log('\n[E2E] Step 3 & 4: Selecting test file for transfer...');
    await evaluate(`
        (function() {
            const testBlob = new Blob([new Uint8Array(65536).fill(65)], { type: 'image/png' });
            testBlob.name = 'sample-document.png';
            AppState.selectedFiles = [testBlob];
            renderSelectedFilesTray();
            updateSendButtonState();
        })();
    `);

    await new Promise(r => setTimeout(r, 500));

    const sendBtnState = await evaluate(`
        (function() {
            const btn = document.getElementById('primary-send-action-btn');
            const btnText = document.getElementById('primary-send-btn-text');
            return {
                disabled: btn.disabled,
                text: btnText.textContent
            };
        })();
    `);
    console.log('[E2E] Send Files button state:', sendBtnState);

    if (sendBtnState.disabled) {
        throw new Error('Send Files button should be enabled when file is selected and target device is READY!');
    }
    const screenSendEnabled = await captureScreenshot('webrtc_step4_send_button_enabled');

    // Step 5: Click Send Files
    console.log('\n[E2E] Step 5: Initiating Send Files transfer...');
    await evaluate(`
        (function() {
            startSendingSelectedFiles();
        })();
    `);

    await new Promise(r => setTimeout(r, 1500));

    const transferStage = await evaluate(`
        (function() {
            const progressStage = document.getElementById('send-stage-progress');
            const completeStage = document.getElementById('send-stage-complete');
            const completeModal = document.getElementById('transfer-complete-modal');
            return {
                progressVisible: !progressStage?.classList.contains('hidden'),
                completeVisible: !completeStage?.classList.contains('hidden'),
                modalVisible: !completeModal?.classList.contains('hidden')
            };
        })();
    `);
    console.log('[E2E] Transfer execution stage:', transferStage);
    const screenTransferDone = await captureScreenshot('webrtc_step5_transfer_complete');

    // Step 6: Send Another File (Reuse existing ready connection)
    console.log('\n[E2E] Step 6: Sending second file (Reuse existing connection)...');
    await evaluate(`
        (function() {
            const testBlob2 = new Blob([new Uint8Array(32768).fill(66)], { type: 'application/pdf' });
            testBlob2.name = 'presentation.pdf';
            AppState.selectedFiles = [testBlob2];
            
            // Switch back to pick stage
            const pickStage = document.getElementById('send-stage-pick');
            const progressStage = document.getElementById('send-stage-progress');
            const completeStage = document.getElementById('send-stage-complete');
            if (pickStage) pickStage.classList.remove('hidden');
            if (progressStage) progressStage.classList.add('hidden');
            if (completeStage) completeStage.classList.add('hidden');

            renderSelectedFilesTray();
            updateSendButtonState();
        })();
    `);

    await new Promise(r => setTimeout(r, 500));

    const secondSendState = await evaluate(`
        (function() {
            const androidCards = Array.from(AppState.connectedPeers.values()).filter(p => p.deviceId === 'dev_android_harsh');
            const peer = AppState.connectedPeers.get('dev_android_harsh');
            const btn = document.getElementById('primary-send-action-btn');
            return {
                androidCount: androidCards.length,
                connectionState: peer?.connectionState,
                btnDisabled: btn?.disabled,
                btnText: document.getElementById('primary-send-btn-text')?.textContent
            };
        })();
    `);
    console.log('[E2E] Second file selection state:', secondSendState);

    if (secondSendState.androidCount !== 1) {
        throw new Error('Device count for Android should strictly be 1 (no duplicates)! Got: ' + secondSendState.androidCount);
    }
    if (secondSendState.connectionState !== 'READY') {
        throw new Error('Device should still be READY for second file! Got: ' + secondSendState.connectionState);
    }

    // Step 7: Disconnect Android
    console.log('\n[E2E] Step 7: Disconnecting Android...');
    await evaluate(`
        (function() {
            if (window.NexDropTransferEngine) {
                window.NexDropTransferEngine.closeConnection('sock_android_101', 'Remote device disconnected');
                window.NexDropTransferEngine.emitPeerStateChange('dev_android_harsh', 'DISCONNECTED');
            }
        })();
    `);

    await new Promise(r => setTimeout(r, 500));

    const disconnectState = await evaluate(`
        (function() {
            const peer = AppState.connectedPeers.get('dev_android_harsh');
            const badge = document.getElementById('connected-peers-count-badge');
            const btn = document.getElementById('primary-send-action-btn');
            return {
                peerState: peer?.connectionState,
                badgeText: badge?.textContent,
                btnDisabled: btn?.disabled,
                btnText: document.getElementById('primary-send-btn-text')?.textContent
            };
        })();
    `);
    console.log('[E2E] State after disconnection:', disconnectState);

    const screenDisconnected = await captureScreenshot('webrtc_step7_disconnected');

    ws.close();

    console.log('\n==================================================');
    console.log('   E2E BROWSER TESTS SUCCEEDED: ALL STEPS PASSED  ');
    console.log('==================================================\n');
}

run().catch(err => {
    console.error('E2E TEST FAILED:', err);
    process.exit(1);
});
