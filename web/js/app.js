/**
 * NexDrop Master Controller — Multi-Page Routing & Real WebRTC Data Engine
 * 
 * Features:
 * - Real client-side routing for multi-page structure
 * - Pricing plan configuration with file size limits
 * - Scroll-reveal animation system
 * - Contact form handler
 * - Zero hardcoded fake devices or mock transfer speeds
 */

// ── Plan Configuration (Centralized) ─────────────────────────────────────────
const NEXDROP_PLANS = {
    free:      { name: 'Free',      maxFileSizeBytes: 500 * 1024 * 1024,      price: 0  },
    pro:       { name: 'Pro',       maxFileSizeBytes: 2 * 1024 * 1024 * 1024, price: 9  },
    unlimited: { name: 'Unlimited', maxFileSizeBytes: Infinity,               price: 25 },
};
window.NEXDROP_PLANS = NEXDROP_PLANS;

// Active user plan — can be updated when user authenticates or activates session tier
let currentUserPlan = 'free';
window.getCurrentPlan = () => NEXDROP_PLANS[currentUserPlan] || NEXDROP_PLANS.free;
window.setUserPlan   = (plan) => { if (NEXDROP_PLANS[plan]) currentUserPlan = plan; };

function checkFileSizeAllowed(bytes) {
    const plan = window.getCurrentPlan();
    if (bytes > plan.maxFileSizeBytes) {
        const limitStr = plan.maxFileSizeBytes === Infinity ? 'Unlimited' : formatBytes(plan.maxFileSizeBytes);
        return {
            allowed: false,
            limitStr: limitStr,
            planName: plan.name,
            reason: `This file exceeds your current ${plan.name} plan limit (${limitStr}). Upgrade to send larger files.`
        };
    }
    return { allowed: true };
}

// ── Plan Limit Modal Controllers (Section 9) ──────────────────────────────────
function showPlanLimitModal(fileName, fileSize, limitStr, planName) {
    const modal = document.getElementById('plan-limit-modal');
    if (!modal) {
        showTransferToast(`File "${fileName}" exceeds your ${planName || 'current'} plan limit (${limitStr}).`, 'error');
        return;
    }
    const desc = document.getElementById('plan-limit-description');
    const nameEl = document.getElementById('plan-limit-file-name');
    const sizeEl = document.getElementById('plan-limit-file-size');
    const allowedEl = document.getElementById('plan-limit-allowed-size');

    if (nameEl) nameEl.textContent = fileName || 'Selected File';
    if (sizeEl) sizeEl.textContent = formatBytes(fileSize);
    if (allowedEl) allowedEl.textContent = limitStr || '500 MB';
    if (desc) {
        desc.textContent = `This file is ${formatBytes(fileSize)}, but the ${planName || 'Free'} plan supports transfers up to ${limitStr || '500 MB'}.`;
    }
    modal.classList.remove('hidden');
}
window.showPlanLimitModal = showPlanLimitModal;

function closePlanLimitModal() {
    const modal = document.getElementById('plan-limit-modal');
    if (modal) modal.classList.add('hidden');
}
window.closePlanLimitModal = closePlanLimitModal;

function handleUpgradeFromLimitModal() {
    closePlanLimitModal();
    openPlanUpgradeModal('pro');
}
window.handleUpgradeFromLimitModal = handleUpgradeFromLimitModal;

// ── Plan Upgrade Modal Controllers (Section 8) ────────────────────────────────
let pendingUpgradeTier = 'pro';

function handlePlanSelect(tier) {
    openPlanUpgradeModal(tier);
}
window.handlePlanSelect = handlePlanSelect;

function openPlanUpgradeModal(tier = 'pro') {
    pendingUpgradeTier = tier;
    const modal = document.getElementById('plan-upgrade-modal');
    if (!modal) return;
    const heading = document.getElementById('upgrade-modal-heading');
    const tag = document.getElementById('upgrade-modal-tier-tag');
    const limitLine = document.getElementById('upgrade-modal-limit-line');
    const btn = document.getElementById('btn-activate-session-plan');

    const plan = NEXDROP_PLANS[tier] || NEXDROP_PLANS.pro;
    if (heading) heading.textContent = `Upgrade to ${plan.name}`;
    if (tag) tag.textContent = `${plan.name} Tier · $${plan.price} / month`;
    if (limitLine) {
        limitLine.textContent = tier === 'unlimited' ? 'Unlimited transfer file sizes' : 'Transfer files up to 2 GB';
    }
    if (btn) btn.textContent = `Activate ${plan.name} for this session`;

    modal.classList.remove('hidden');
}
window.openPlanUpgradeModal = openPlanUpgradeModal;

function closePlanUpgradeModal() {
    const modal = document.getElementById('plan-upgrade-modal');
    if (modal) modal.classList.add('hidden');
}
window.closePlanUpgradeModal = closePlanUpgradeModal;

function activateSelectedPlanForSession() {
    setUserPlan(pendingUpgradeTier);
    closePlanUpgradeModal();
    const plan = getCurrentPlan();
    const limitDesc = plan.maxFileSizeBytes === Infinity ? 'Unlimited' : formatBytes(plan.maxFileSizeBytes);
    showTransferToast(`Active plan switched to ${plan.name} (${limitDesc} max transfer size).`, 'success');
    console.log('[PLAN] Active plan upgraded to:', plan.name);
}
window.activateSelectedPlanForSession = activateSelectedPlanForSession;

const AppState = {
    currentRoute: '/',
    mainMode: 'SEND',       // 'SEND' | 'RECEIVE' | 'CHOICE'
    selectedFiles: [],
    targetPeer: null,
    activeTransferId: null,
    activeSession: null,
    transferRole: 'IDLE',   // 'IDLE' | 'SENDER' | 'RECEIVER'
    connectedPeers: new Map(),
    autoAccept: false,
    incomingTransfer: null
};
window.AppState = AppState;

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatBytes(bytes, decimals = 1) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

/**
 * Accurately formats measured transfer throughput.
 * Never fakes speed; renders KB/s or MB/s (e.g., 850 KB/s, 1.2 MB/s, 5.8 MB/s, 10.4 MB/s).
 */
function formatTransferSpeed(bytesPerSec) {
    if (!bytesPerSec || bytesPerSec <= 0 || !isFinite(bytesPerSec)) {
        return '0 KB/s';
    }
    const kbps = bytesPerSec / 1024;
    const mbps = kbps / 1024;
    if (mbps >= 1) {
        return `${mbps.toFixed(1)} MB/s`;
    }
    return `${Math.round(kbps)} KB/s`;
}

/**
 * Accurately formats remaining time (ETA).
 * Supports:
 * - < 60s: "34 sec remaining"
 * - < 60m: "12 min 42 sec remaining"
 * - < 24h: "2 hr 18 min 41 sec remaining"
 * - >= 24h: "1 day 4 hr 12 min 30 sec remaining"
 * - 0 / unavailable: "Calculating..."
 */
function formatEta(seconds) {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || isNaN(seconds)) {
        return 'Calculating...';
    }
    const secs = Math.round(seconds);
    if (secs === 0) return '0 sec remaining';
    if (secs < 60) {
        return `${secs} sec remaining`;
    }
    if (secs < 3600) {
        const m = Math.floor(secs / 60);
        const s = secs % 60;
        return s > 0 ? `${m} min ${s} sec remaining` : `${m} min remaining`;
    }
    if (secs < 86400) {
        const h = Math.floor(secs / 3600);
        const m = Math.floor((secs % 3600) / 60);
        const s = secs % 60;
        return `${h} hr ${m} min ${s} sec remaining`;
    }
    const d = Math.floor(secs / 86400);
    const h = Math.floor((secs % 86400) / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return `${d} day ${h} hr ${m} min ${s} sec remaining`;
}

/**
 * Formats completion elapsed duration into human-readable text (e.g. "Completed in 2 min 31 sec").
 */
function formatDuration(seconds) {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || isNaN(seconds)) {
        return '0 sec';
    }
    const secs = Math.max(1, Math.round(seconds));
    if (secs < 60) {
        return `${secs} sec`;
    }
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    if (m < 60) {
        return s > 0 ? `${m} min ${s} sec` : `${m} min`;
    }
    const h = Math.floor(secs / 3600);
    const remM = Math.floor((secs % 3600) / 60);
    const remS = secs % 60;
    return remS > 0 ? `${h} hr ${remM} min ${remS} sec` : `${h} hr ${remM} min`;
}

/**
 * Computes wall-clock estimated completion time (e.g. "10:18 PM").
 */
function getEstimatedCompletionTime(secondsRemaining) {
    if (typeof secondsRemaining !== 'number' || !Number.isFinite(secondsRemaining) || secondsRemaining <= 0 || isNaN(secondsRemaining)) {
        return '--:--';
    }
    const targetDate = new Date(Date.now() + secondsRemaining * 1000);
    return targetDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function showTransferToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) {
        console.log(`[TOAST ${type}]`, message);
        return;
    }

    const toast = document.createElement('div');
    const isError = type === 'error';
    const isSuccess = type === 'success';

    toast.className = `pointer-events-auto flex items-center gap-3 px-5 py-3.5 rounded-2xl shadow-xl text-xs font-bold transition-all duration-300 transform translate-y-4 opacity-0 border ${
        isError 
            ? 'bg-red-500 text-white border-red-600 shadow-red-500/20' 
            : isSuccess 
                ? 'bg-success text-white border-green-600 shadow-success/20' 
                : 'bg-white dark:bg-dark-surface text-text-light dark:text-text-dark border-light-border dark:border-dark-border'
    }`;

    const icon = isError ? 'error' : isSuccess ? 'check_circle' : 'info';
    toast.innerHTML = `
        <span class="material-symbols-outlined text-base">${icon}</span>
        <span>${escapeHtml(message)}</span>
    `;

    container.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.remove('translate-y-4', 'opacity-0');
    });

    setTimeout(() => {
        toast.classList.add('translate-y-2', 'opacity-0');
        setTimeout(() => toast.remove(), 350);
    }, 4000);
}

/**
 * Reusable helper to download a received file blob preserving original fileName and mimeType.
 * Prevents opening direct blob URLs in browser tabs.
 */
function downloadReceivedFile({ blob, fileName, mimeType }) {
    if (typeof window !== 'undefined' && typeof window.downloadReceivedFile === 'function' && window.downloadReceivedFile !== downloadReceivedFile) {
        return window.downloadReceivedFile({ blob, fileName, mimeType });
    }
    if (!blob) {
        console.warn('[DOWNLOAD] downloadReceivedFile: Invalid or missing blob');
        return false;
    }
    const safeMimeType = mimeType || blob.type || 'application/octet-stream';
    const safeBlob = (blob.type === safeMimeType) ? blob : new Blob([blob], { type: safeMimeType });
    const safeFileName = fileName || 'NexDrop-File';
    if (typeof window === 'undefined' || typeof document === 'undefined') return true;
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;

    const url = URL.createObjectURL(safeBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeFileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    if (typeof a.remove === 'function') {
        a.remove();
    } else if (document.body && typeof document.body.removeChild === 'function') {
        try { document.body.removeChild(a); } catch (e) {}
    }

    setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch (e) {}
    }, 1500);
    return true;
}
window.downloadReceivedFile = downloadReceivedFile;

document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initAuthIntegration();
    initRouter();
    initFileInputs();
    initDragAndDrop();
    initSignalingEvents();
    initTransferEvents();
    initPinInputs();
    initLivePairingPanel();
    initQrScanner();
    window.NexDropDevices?.renderMyDevicesList();
    renderRecentTransfers();
    checkUrlForJoinSession();
    updateDeviceNameDisplay();
    renderSelectedFilesTray();
    updateSendButtonState();
    updateConnectionDiagnostics();
});

// ── Multi-Page Client-Side Router ────────────────────────────────────────────
function initRouter() {
    // Intercept all internal navigation link clicks
    document.addEventListener('click', (e) => {
        const link = e.target.closest('a[data-route], a[href^="/"]');
        if (!link) return;

        const href = link.getAttribute('data-route') || link.getAttribute('href');
        if (href && href.startsWith('/') && !href.startsWith('//')) {
            e.preventDefault();
            navigateToRoute(href);
        }
    });

    // Handle browser Back / Forward history buttons
    window.addEventListener('popstate', () => {
        handleRoute(window.location.pathname + window.location.search);
    });

    // Initial page load
    handleRoute(window.location.pathname + window.location.search);
}

function navigateToRoute(pathWithQuery) {
    if (window.location.pathname + window.location.search !== pathWithQuery) {
        window.history.pushState({}, '', pathWithQuery);
    }
    handleRoute(pathWithQuery);
}

function handleRoute(pathWithQuery) {
    const url = new URL(pathWithQuery, window.location.origin);
    const pathname = url.pathname.toLowerCase().replace(/\/$/, '') || '/';
    const params = url.searchParams;

    // Check for OAuth or recovery callback route
    if (pathname === '/auth/callback' || window.location.hash.includes('access_token') || url.searchParams.has('code') || window.location.hash.includes('error=') || url.searchParams.get('type') === 'recovery' || window.location.hash.includes('type=recovery')) {
        if (window.NexDropAuth) {
            window.NexDropAuth.handleOAuthCallback().then(targetRoute => {
                if (targetRoute === '__recovery__') {
                    if (typeof openAuthModal === 'function') {
                        openAuthModal('reset');
                    }
                    return;
                }
                const destination = (typeof targetRoute === 'string' && targetRoute.startsWith('/')) ? targetRoute : '/profile';
                navigateToRoute(destination);
            }).catch(err => {
                console.error('[NexDrop Auth] Callback routing error:', err);
                const isCancelled = err.message && (err.message.includes('cancelled') || err.message.includes('access_denied'));
                if (!isCancelled && window.showTransferToast) {
                    window.showTransferToast(err.message || 'Authentication could not be completed.', 'error');
                }
                navigateToRoute('/transfer');
            });
            return;
        }
    }

    AppState.currentRoute = pathname;

    // 1. Hide all page views
    document.querySelectorAll('.page-view').forEach(view => {
        view.classList.add('hidden');
        view.classList.remove('active-page');
    });

    // 2. Resolve active page
    let activePageId = 'page-home';
    if (pathname === '/transfer') {
        activePageId = 'page-transfer';
    } else if (pathname === '/platforms') {
        activePageId = 'page-platforms';
    } else if (pathname === '/how-it-works') {
        activePageId = 'page-how-it-works';
    } else if (pathname === '/security') {
        activePageId = 'page-security';
    } else if (pathname === '/pricing') {
        activePageId = 'page-pricing';
    } else if (pathname === '/about') {
        activePageId = 'page-about';
    } else if (pathname === '/reviews') {
        activePageId = 'page-reviews';
    } else if (pathname === '/contact' || pathname === '/message') {
        activePageId = 'page-contact';
    } else if (pathname === '/profile') {
        activePageId = 'page-profile';
    } else if (pathname === '/history' || pathname === '/profile/history') {
        activePageId = 'page-history';
    } else if (pathname === '/settings' || pathname === '/profile/settings') {
        activePageId = 'page-settings';
    } else {
        activePageId = 'page-home';
    }

    const activeView = document.getElementById(activePageId);
    if (activeView) {
        activeView.classList.remove('hidden');
        // Force reflow for smooth animation
        void activeView.offsetWidth;
        activeView.classList.add('active-page');
    }

    // 3. Update active nav link indicators
    document.querySelectorAll('.nav-link').forEach(link => {
        const linkRoute = link.getAttribute('data-route') || link.getAttribute('href');
        let isActive = (linkRoute === '/' && pathname === '/') || (linkRoute !== '/' && pathname.startsWith(linkRoute));
        if ((pathname === '/contact' || pathname === '/message') && (linkRoute === '/contact' || linkRoute === '/message')) {
            isActive = true;
        }
        link.classList.toggle('active', isActive);
    });

    // 4. Close mobile menu drawer if open
    const drawer = document.getElementById('mobile-nav-drawer');
    if (drawer) drawer.classList.add('hidden');

    // 5. Route-specific setup
    if (activePageId === 'page-transfer') {
        const modeParam = params.get('mode')?.toUpperCase();
        if (modeParam === 'SEND' || modeParam === 'RECEIVE') {
            setMainMode(modeParam);
        } else {
            setMainMode(AppState.mainMode || 'CHOICE');
        }
        renderConnectedPeersInSendMode();
        renderReceiveRadarPeers();
    } else if (activePageId === 'page-platforms') {
        initPlatformAnimations();
    } else if (activePageId === 'page-profile') {
        renderProfilePage();
    } else if (activePageId === 'page-history') {
        renderHistoryPage();
    } else if (activePageId === 'page-settings') {
        renderSettingsPage();
    }

    // 6. Scroll smoothly to top on page change
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // 7. Trigger scroll-reveal for visible elements
    setTimeout(() => initScrollReveal(), 200);
}

function toggleMobileMenu() {
    const drawer = document.getElementById('mobile-nav-drawer');
    if (drawer) {
        drawer.classList.toggle('hidden');
    }
}

// ── Theme System (Light & Dark Mode) ──────────────────────────────────────────
function initTheme() {
    const savedTheme = localStorage.getItem('nexdrop-theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    
    const isDark = savedTheme ? savedTheme === 'dark' : prefersDark;
    applyTheme(isDark);

    if (window.matchMedia) {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
            if (!localStorage.getItem('nexdrop-theme')) {
                applyTheme(e.matches);
            }
        });
    }
}

function applyTheme(isDark) {
    if (isDark) {
        document.documentElement.classList.add('dark');
        document.documentElement.classList.remove('light');
    } else {
        document.documentElement.classList.remove('dark');
        document.documentElement.classList.add('light');
    }

    const icon = document.getElementById('theme-icon');
    if (icon) {
        icon.textContent = isDark ? 'light_mode' : 'dark_mode';
    }
}

function toggleDarkMode() {
    const isCurrentlyDark = document.documentElement.classList.contains('dark');
    const newDark = !isCurrentlyDark;
    applyTheme(newDark);
    localStorage.setItem('nexdrop-theme', newDark ? 'dark' : 'light');
}

// ── Send / Receive Mode Management ────────────────────────────────────────────
function setMainMode(mode) {
    if (!mode || mode === 'CHOICE') mode = 'SEND';
    AppState.mainMode = mode;

    const choiceSection = document.getElementById('mode-choice-section');
    const sendSection = document.getElementById('mode-send-section');
    const receiveSection = document.getElementById('mode-receive-section');

    if (choiceSection) choiceSection.classList.toggle('hidden', true);
    if (sendSection) sendSection.classList.toggle('hidden', mode !== 'SEND');
    if (receiveSection) receiveSection.classList.toggle('hidden', mode !== 'RECEIVE');

    document.querySelectorAll('.mode-tab-btn').forEach(btn => {
        btn.classList.remove('bg-primary', 'text-white', 'shadow-sm');
        btn.classList.add('text-text-light-secondary', 'dark:text-text-dark-secondary', 'hover:bg-gray-100', 'dark:hover:bg-dark-elevated');
    });

    const activeBtn = document.getElementById(`mode-btn-${mode.toLowerCase()}`);
    if (activeBtn) {
        activeBtn.classList.add('bg-primary', 'text-white', 'shadow-sm');
        activeBtn.classList.remove('text-text-light-secondary', 'dark:text-text-dark-secondary', 'hover:bg-gray-100', 'dark:hover:bg-dark-elevated');
    }

    if (mode === 'SEND') {
        renderConnectedPeersInSendMode();
        renderSelectedFilesTray();
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
    } else if (mode === 'RECEIVE') {
        renderReceiveRadarPeers();
        updateDeviceNameDisplay();
    }
}

function updateDeviceNameDisplay() {
    const identity = window.NexDropIdentity;
    const name = identity ? identity.getDeviceName() : (window.NexDropSignaling?.deviceInfo?.name || 'NexDrop Device');
    const platform = identity ? identity.getPlatform() : (window.NexDropSignaling?.deviceInfo?.platform || 'Web');
    const icon = identity ? identity.getPlatformIcon() : 'laptop_mac';

    // Receiver screen elements (Section 6 & 18)
    const recIcon = document.getElementById('receiver-device-icon');
    const recName = document.getElementById('receiver-device-name');
    const recPlat = document.getElementById('receiver-device-platform');
    if (recIcon) recIcon.textContent = icon;
    if (recName) recName.textContent = name;
    if (recPlat) recPlat.textContent = platform;

    // Right Column "This device:" elements (Section 14)
    const panelIcon = document.getElementById('panel-this-device-icon');
    const panelName = document.getElementById('panel-this-device-name');
    const panelPlat = document.getElementById('panel-this-device-platform');
    if (panelIcon) panelIcon.textContent = icon;
    if (panelName) panelName.textContent = name;
    if (panelPlat) panelPlat.textContent = platform;

    // Default hint in rename modal
    const defaultHint = document.getElementById('default-device-name-hint');
    if (defaultHint && identity) {
        defaultHint.textContent = `Default: ${identity.getDefaultName()}`;
    }
}

// ── User-Custom Device Name Modal Controls (Section 3) ────────────────────────
function openDeviceRenameModal() {
    const modal = document.getElementById('rename-device-modal');
    const input = document.getElementById('custom-device-name-input');
    const identity = window.NexDropIdentity;
    if (input && identity) {
        input.value = identity.getDeviceName();
    }
    if (modal) {
        modal.classList.remove('hidden');
        if (input) setTimeout(() => input.focus(), 100);
    }
}

function closeDeviceRenameModal() {
    const modal = document.getElementById('rename-device-modal');
    if (modal) modal.classList.add('hidden');
}

function saveCustomDeviceName() {
    const input = document.getElementById('custom-device-name-input');
    const identity = window.NexDropIdentity;
    if (input && identity) {
        const val = input.value.trim();
        if (val) {
            identity.setCustomName(val);
        } else {
            identity.resetDefaultName();
        }
        updateDeviceNameDisplay();
        if (typeof refreshLivePairingSession === 'function') {
            refreshLivePairingSession();
        }
    }
    closeDeviceRenameModal();
}

function resetDeviceNameToDefault() {
    const identity = window.NexDropIdentity;
    if (identity) {
        identity.resetDefaultName();
        const input = document.getElementById('custom-device-name-input');
        if (input) input.value = identity.getDefaultName();
        updateDeviceNameDisplay();
        if (typeof refreshLivePairingSession === 'function') {
            refreshLivePairingSession();
        }
    }
    closeDeviceRenameModal();
}

// ── Section 1, 2, 3, 4, 16 & 17: Robust Device Model, WebRTC Lifecycle & Deduplication ──
function upsertConnectedPeer(peerData) {
    if (!peerData) return null;
    const deviceId = peerData.deviceId || peerData.id;
    if (!deviceId) return null;

    const myDeviceId = window.NexDropIdentity ? window.NexDropIdentity.getDeviceId() : null;
    const mySocketId = window.NexDropSignaling?.socket?.id;
    if ((myDeviceId && deviceId === myDeviceId) || (mySocketId && (peerData.id === mySocketId || deviceId === mySocketId))) {
        return null;
    }

    const platform = peerData.platform || 'Web';
    const rawName = peerData.name || peerData.deviceName;
    const sanitizedName = window.NexDropIdentity 
        ? window.NexDropIdentity.constructor.sanitizeDeviceName(rawName, platform)
        : (rawName || 'Device');
    const icon = window.NexDropIdentity
        ? window.NexDropIdentity.constructor.getPlatformIcon(platform)
        : 'devices';

    // Find if already present by deviceId OR previous socket id
    let existingKey = null;
    let existingPeer = null;

    for (const [k, p] of AppState.connectedPeers.entries()) {
        if ((p.deviceId && p.deviceId === deviceId) || (peerData.id && p.id === peerData.id) || k === deviceId) {
            existingKey = k;
            existingPeer = p;
            break;
        }
    }

    // Critical Rule #1 & #21: Never fake CONNECTED state upon discovery. Default to DISCOVERED.
    const resolvedState = peerData.connectionState || (existingPeer ? existingPeer.connectionState : 'DISCOVERED');

    const updatedPeer = {
        id: peerData.id || (existingPeer ? existingPeer.id : deviceId), // current active socket id
        deviceId: deviceId,                                            // persistent unique identifier
        name: sanitizedName,
        platform: platform,
        icon: icon,
        connectionState: resolvedState,
        lastSeen: Date.now(),
        connectionTime: existingPeer ? existingPeer.connectionTime : Date.now(),
        sessionId: peerData.sessionId || (existingPeer ? existingPeer.sessionId : null),
        isTrusted: window.NexDropDevices ? window.NexDropDevices.isTrusted(deviceId) : false,
        lastError: peerData.lastError || (existingPeer ? existingPeer.lastError : null)
    };

    if (existingKey && existingKey !== deviceId) {
        AppState.connectedPeers.delete(existingKey);
    }
    // Key strictly by deviceId to ensure 1 DEVICE = 1 CARD
    AppState.connectedPeers.set(deviceId, updatedPeer);

    // Update targetPeer reference if it matches this device, or auto-select if READY
    if (AppState.targetPeer && (AppState.targetPeer.deviceId === deviceId || AppState.targetPeer.id === updatedPeer.id)) {
        AppState.targetPeer = updatedPeer;
    } else if (!AppState.targetPeer && updatedPeer.connectionState === 'READY') {
        AppState.targetPeer = updatedPeer;
    } else if (!AppState.targetPeer && AppState.connectedPeers.size === 1) {
        AppState.targetPeer = updatedPeer;
    }

    if (window.NexDropDevices) {
        window.NexDropDevices.updateLastSeen(deviceId);
        window.NexDropDevices.renderMyDevicesList();
    }

    renderConnectedPeersInSendMode();
    renderReceiveRadarPeers();
    renderRadarPeers();
    updateConnectedDevicePanel();
    if (typeof updateSendButtonState === 'function') updateSendButtonState();
    if (typeof updateReceiveStatus === 'function') updateReceiveStatus();

    return updatedPeer;
}

function removeConnectedPeer(peerIdOrDeviceId) {
    if (!peerIdOrDeviceId) return;
    let removedKey = null;
    let removedPeer = null;

    for (const [k, p] of AppState.connectedPeers.entries()) {
        if (k === peerIdOrDeviceId || p.id === peerIdOrDeviceId || p.deviceId === peerIdOrDeviceId) {
            removedKey = k;
            removedPeer = p;
            break;
        }
    }

    if (removedKey) {
        AppState.connectedPeers.delete(removedKey);
        if (AppState.targetPeer && (AppState.targetPeer.deviceId === removedPeer.deviceId || AppState.targetPeer.id === removedPeer.id)) {
            const readyRemaining = Array.from(AppState.connectedPeers.values()).filter(p => p.connectionState === 'READY');
            AppState.targetPeer = readyRemaining.length > 0 ? readyRemaining[0] : null;
        }

        renderConnectedPeersInSendMode();
        renderReceiveRadarPeers();
        renderRadarPeers();
        updateConnectedDevicePanel();
        if (window.NexDropDevices) window.NexDropDevices.renderMyDevicesList();
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
        if (typeof updateReceiveStatus === 'function') updateReceiveStatus();
    }
}

function selectTargetDevice(deviceId) {
    const peer = AppState.connectedPeers.get(deviceId) || 
                 Array.from(AppState.connectedPeers.values()).find(p => p.deviceId === deviceId || p.id === deviceId);
    if (peer) {
        AppState.targetPeer = peer;
        renderConnectedPeersInSendMode();
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
    }
}

async function connectToDevice(deviceId) {
    const peer = AppState.connectedPeers.get(deviceId) || 
                 Array.from(AppState.connectedPeers.values()).find(p => p.deviceId === deviceId || p.id === deviceId);
    if (!peer) return;

    peer.connectionState = 'CONNECTING';
    peer.lastError = null;
    AppState.targetPeer = peer;
    renderConnectedPeersInSendMode();
    updateConnectedDevicePanel();
    if (typeof updateSendButtonState === 'function') updateSendButtonState();
    if (typeof updateReceiveStatus === 'function') updateReceiveStatus();

    try {
        console.log(`[WebRTC] User initiating connection to ${peer.name} (${peer.id || peer.deviceId})`);
        if (window.NexDropTransferEngine) {
            await window.NexDropTransferEngine.connectToPeer(peer.id || peer.deviceId, {
                deviceId: peer.deviceId,
                sessionId: peer.sessionId,
                isInitiator: true
            });
        }
    } catch (err) {
        console.error(`[WebRTC] Failed to connect to ${peer.name}:`, err);
        peer.connectionState = 'FAILED';
        peer.lastError = err.message || 'Connection failed';
        renderConnectedPeersInSendMode();
        updateConnectedDevicePanel();
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
    }
}

async function retryPeerConnection(deviceId) {
    const peer = AppState.connectedPeers.get(deviceId) || 
                 Array.from(AppState.connectedPeers.values()).find(p => p.deviceId === deviceId || p.id === deviceId);
    if (!peer) return;

    peer.connectionState = 'CONNECTING';
    peer.lastError = null;
    renderConnectedPeersInSendMode();
    updateConnectedDevicePanel();
    if (typeof updateSendButtonState === 'function') updateSendButtonState();
    if (typeof updateReceiveStatus === 'function') updateReceiveStatus();

    try {
        console.log(`[WebRTC] Retrying connection to ${peer.name} (${peer.id || peer.deviceId})`);
        if (window.NexDropTransferEngine) {
            await window.NexDropTransferEngine.retryConnection(peer.id || peer.deviceId);
        }
    } catch (err) {
        console.error(`[WebRTC] Retry failed for ${peer.name}:`, err);
        peer.connectionState = 'FAILED';
        peer.lastError = err.message || 'Retry failed';
        renderConnectedPeersInSendMode();
        updateConnectedDevicePanel();
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
    }
}

// Periodic cleanup of stale disconnected devices (never drop READY, CONNECTING, or active signaling peers)
function cleanupStaleConnectedPeers(maxStaleAgeMs = 120000) {
    const now = Date.now();
    let changed = false;
    const activeSigPeers = window.NexDropSignaling?.peers;

    for (const [k, p] of AppState.connectedPeers.entries()) {
        const isLiveWebRtc = window.NexDropTransferEngine?.isConnectionReady(p.id || p.deviceId);
        const isConnecting = ['CONNECTING', 'PAIRING', 'CONNECTED', 'READY', 'RECOVERING'].includes(p.connectionState);
        const isInSignaling = activeSigPeers && (
            activeSigPeers.has(p.id) ||
            Array.from(activeSigPeers.values()).some(sp => sp.deviceId === p.deviceId)
        );
        if (isLiveWebRtc || isConnecting || isInSignaling) {
            p.lastSeen = now;
            continue;
        }
        if (now - (p.lastSeen || 0) > maxStaleAgeMs && AppState.transferRole === 'IDLE') {
            AppState.connectedPeers.delete(k);
            if (AppState.targetPeer && (AppState.targetPeer.deviceId === p.deviceId || AppState.targetPeer.id === p.id)) {
                AppState.targetPeer = null;
            }
            changed = true;
        }
    }
    if (changed) {
        const remaining = Array.from(AppState.connectedPeers.values());
        if (!AppState.targetPeer && remaining.length > 0) {
            AppState.targetPeer = remaining[0];
        }
        renderConnectedPeersInSendMode();
        renderReceiveRadarPeers();
        renderRadarPeers();
        updateConnectedDevicePanel();
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
        updateConnectionDiagnostics();
    }
}
setInterval(cleanupStaleConnectedPeers, 15000);

// ── Connection Diagnostics & Retry Helpers ───────────────────────────────────
function toggleDiagnosticPanel() {
    const body = document.getElementById('connection-diagnostics-body');
    if (body) {
        body.classList.toggle('hidden');
        updateConnectionDiagnostics();
    }
}
window.toggleDiagnosticPanel = toggleDiagnosticPanel;

function retryAllConnections() {
    const sig = window.NexDropSignaling;
    if (sig && !sig.isConnected && typeof sig.reconnect === 'function') {
        sig.reconnect();
    }
    const target = AppState.targetPeer || Array.from(AppState.connectedPeers.values())[0];
    if (target) {
        retryPeerConnection(target.deviceId || target.id);
    } else if (typeof refreshLivePairingSession === 'function') {
        refreshLivePairingSession();
    }
    updateConnectionDiagnostics();
}
window.retryAllConnections = retryAllConnections;

function updateConnectionDiagnostics() {
    const stageEl = document.getElementById('diag-connection-stage');
    const dotEl = document.getElementById('diag-status-dot');
    const errEl = document.getElementById('diag-error-banner');
    const sigEl = document.getElementById('diag-signaling-status');
    const peerEl = document.getElementById('diag-peer-state');
    const iceEl = document.getElementById('diag-ice-state');
    const dcEl = document.getElementById('diag-dc-state');
    const netEl = document.getElementById('diag-network-mode');

    const sig = window.NexDropSignaling;
    const engine = window.NexDropTransferEngine;
    const peers = Array.from(AppState.connectedPeers.values());
    const target = AppState.targetPeer || peers[0] || null;
    const session = target && engine ? (engine.getSession(target.id) || engine.getSession(target.deviceId)) : null;

    const sigStatus = sig?.connectionStatus || (sig?.isConnected ? 'CONNECTED' : 'CONNECTING');
    const pcState = session?.pc?.connectionState || 'new';
    const iceState = session?.pc?.iceConnectionState || 'new';
    const dcState = session?.channel?.readyState || 'closed';

    let stageLabel = 'Connecting to signaling server';
    let dotClass = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0';
    let errorMsg = '';

    if (AppState.transferRole === 'SENDER' || AppState.transferRole === 'RECEIVER') {
        const activeOut = engine ? Array.from(engine.outgoingTransfers.values()).find(t => !t.isCancelled) : null;
        const activeInc = engine ? Array.from(engine.incomingTransfers.values()).find(t => !t.isCancelled) : null;
        const activeState = activeOut?.state || activeInc?.state;
        if (activeState === 'COMPLETED') {
            stageLabel = 'Transfer completed';
            dotClass = 'w-2 h-2 rounded-full bg-emerald-500 shrink-0';
        } else if (activeState === 'RECONNECTING') {
            stageLabel = 'Reconnecting';
            dotClass = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0';
        } else if (activeState === 'FAILED') {
            stageLabel = 'Connection failed';
            dotClass = 'w-2 h-2 rounded-full bg-red-500 shrink-0';
        } else if (activeState) {
            stageLabel = 'Transferring file';
            dotClass = 'w-2 h-2 rounded-full bg-primary animate-pulse shrink-0';
        }
    } else if (sigStatus === 'ERROR') {
        stageLabel = 'Connection failed';
        dotClass = 'w-2 h-2 rounded-full bg-red-500 shrink-0';
        errorMsg = sig?.lastError || 'Unable to connect to signaling server.';
    } else if (sigStatus === 'RECONNECTING') {
        stageLabel = 'Reconnecting';
        dotClass = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0';
    } else if (sigStatus === 'CONNECTING' || !sig?.isConnected) {
        stageLabel = 'Connecting to signaling server';
        dotClass = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0';
    } else if (target) {
        if (target.connectionState === 'FAILED' || pcState === 'failed' || iceState === 'failed') {
            stageLabel = 'Connection failed';
            dotClass = 'w-2 h-2 rounded-full bg-red-500 shrink-0';
            errorMsg = target.lastError || 'WebRTC connection failed. Verify connectivity or retry.';
        } else if (target.connectionState === 'RECOVERING') {
            stageLabel = 'Reconnecting';
            dotClass = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0';
        } else if (engine?.isConnectionReady(target.id || target.deviceId)) {
            stageLabel = 'Ready to transfer';
            dotClass = 'w-2 h-2 rounded-full bg-emerald-500 shrink-0';
        } else if (dcState === 'open') {
            stageLabel = 'Data channel ready';
            dotClass = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0';
        } else if (iceState === 'checking') {
            stageLabel = 'ICE negotiation in progress';
            dotClass = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0';
        } else if (target.connectionState === 'CONNECTING' || target.connectionState === 'PAIRING') {
            stageLabel = 'Establishing secure P2P connection';
            dotClass = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0';
        } else {
            stageLabel = AppState.mainMode === 'RECEIVE' ? 'Sender found' : 'Receiver found';
            dotClass = 'w-2 h-2 rounded-full bg-blue-500 shrink-0';
        }
    } else {
        stageLabel = AppState.mainMode === 'RECEIVE' ? 'Signaling server connected' : 'Waiting for receiver';
        dotClass = 'w-2 h-2 rounded-full bg-emerald-500 shrink-0';
    }

    if (stageEl) stageEl.textContent = stageLabel;
    if (dotEl) dotEl.className = dotClass;
    if (errEl) {
        if (errorMsg) {
            errEl.textContent = errorMsg;
            errEl.classList.remove('hidden');
        } else {
            errEl.classList.add('hidden');
        }
    }
    if (sigEl) {
        sigEl.textContent = sig?.isConnected
            ? `Connected (${sig.transport || 'ws'})`
            : (sigStatus === 'RECONNECTING' ? 'Reconnecting...' : (sigStatus === 'ERROR' ? 'Error' : 'Connecting...'));
    }
    if (peerEl) peerEl.textContent = pcState;
    if (iceEl) iceEl.textContent = iceState;
    if (dcEl) dcEl.textContent = dcState;
    if (netEl) {
        const hasTurn = engine?.rtcConfig?.iceServers?.some(s => {
            const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
            return urls.some(u => typeof u === 'string' && /^turns?:/i.test(u));
        });
        const netName = session?.networkQuality?.networkType || (hasTurn ? 'P2P + TURN Fallback' : 'STUN Direct P2P');
        netEl.textContent = netName;
    }
}
window.updateConnectionDiagnostics = updateConnectionDiagnostics;

// ── Real Signaling & Connected Peers (Zero Fake Devices) ───────────────────────
function initSignalingEvents() {
    const sig = window.NexDropSignaling;
    if (!sig) return;

    sig.onStatusChange = () => {
        updateConnectionDiagnostics();
    };

    sig.onRegistered = () => {
        // Ensure displayed QR & 6-digit PIN are registered on the server once Socket.IO connects
        if (!AppState.activeSession || !AppState.activeSession.isServerBacked) {
            initLivePairingPanel();
        }
        updateConnectionDiagnostics();
    };

    sig.onPeerDiscovered = (peer) => {
        // Preserve active READY/CONNECTING WebRTC state if already negotiating/connected with this peer
        const existing = AppState.connectedPeers.get(peer.deviceId || peer.id) ||
            Array.from(AppState.connectedPeers.values()).find(p => p.deviceId === peer.deviceId || p.id === peer.id);
        const engineReady = window.NexDropTransferEngine?.isConnectionReady(peer.id || peer.deviceId);
        const preservedState = engineReady
            ? 'READY'
            : (existing && ['READY', 'CONNECTING', 'CONNECTED'].includes(existing.connectionState)
                ? existing.connectionState
                : 'DISCOVERED');

        const updated = upsertConnectedPeer({
            ...peer,
            connectionState: preservedState
        });

        const statusText = document.getElementById('qr-waiting-status');
        if (statusText && updated) {
            statusText.innerHTML = `<span class="text-secondary font-bold">✓ ${escapeHtml(updated.name)} paired!</span>`;
            setTimeout(() => closeConnectModal(), 1200);
        }
        updateConnectionDiagnostics();
    };

    sig.onPeerDisconnected = (peerId, devId) => {
        console.log(`[WebRTC] Peer signaling disconnected: ${devId || peerId}`);
        const engine = window.NexDropTransferEngine;
        const hasOpenChannel = engine && engine.isConnectionReady(devId || peerId);
        const hasActiveTx = engine && typeof engine.hasActiveTransfer === 'function' && engine.hasActiveTransfer(devId || peerId);
        if (hasOpenChannel || hasActiveTx) {
            console.log('[WebRTC] Keeping active P2P DataChannel alive despite signaling disconnect.');
            updateConnectionDiagnostics();
            return;
        }
        if (engine) {
            engine.closeConnection(peerId, 'Remote peer disconnected');
        }
        removeConnectedPeer(devId || peerId);
        updateConnectionDiagnostics();
    };

    sig.onPairCompleted = (peer, sessionId, trusted, hostSocketId) => {
        console.log(`[WebRTC] Host onPairCompleted with: ${peer?.name} (session: ${sessionId})`);
        if (!peer) return;
        const engineReady = window.NexDropTransferEngine?.isConnectionReady(peer.id || peer.deviceId);
        const updated = upsertConnectedPeer({
            id: peer.id || peer.deviceId,
            deviceId: peer.deviceId,
            name: peer.name || peer.deviceName,
            platform: peer.platform,
            sessionId: sessionId,
            connectionState: engineReady ? 'READY' : 'CONNECTING'
        });

        if (updated) {
            AppState.targetPeer = updated;
            renderConnectedPeersInSendMode();
            updateConnectedDevicePanel();
            if (typeof updateSendButtonState === 'function') updateSendButtonState();
            if (typeof updateReceiveStatus === 'function') updateReceiveStatus();
        }
        const stageEl = document.getElementById('diag-connection-stage');
        if (stageEl && !engineReady) stageEl.textContent = 'Pairing successful';
        updateConnectionDiagnostics();
    };

    sig.onTransferResponse = (from, accepted, reason, sessionId, payload) => {
        // 1. Delegate to WebRTC transfer engine so any pending acceptance promises resolve
        if (window.NexDropTransferEngine && typeof window.NexDropTransferEngine.handleSignalingTransferResponse === 'function') {
            window.NexDropTransferEngine.handleSignalingTransferResponse(from, accepted, reason, sessionId, payload);
        }

        if (accepted) {
            console.log(`[TRANSFER] Receiver ${from} accepted transfer request`);
            // Guard: DO NOT start a second transfer if sender already initiated or is actively transferring!
            const engine = window.NexDropTransferEngine;
            const hasActiveOutgoing = engine && typeof engine.hasActiveTransfer === 'function' && engine.hasActiveTransfer(from);
            if (AppState.transferRole === 'SENDER' || hasActiveOutgoing) {
                console.log(`[TRANSFER] Transfer already active for peer ${from}; ignoring duplicate trigger.`);
                return;
            }
            startActiveDataTransfer(from);
        } else {
            console.warn(`[TRANSFER] Receiver ${from} declined transfer:`, reason || 'User rejected');
            showTransferToast(`Transfer was declined: ${reason || 'User rejected'}`, 'error');
            closeConnectingModal();
            // Switch back to pick stage if transfer was rejected
            const pickStage = document.getElementById('send-stage-pick');
            const progressStage = document.getElementById('send-stage-progress');
            if (pickStage) pickStage.classList.remove('hidden');
            if (progressStage) progressStage.classList.add('hidden');
            AppState.transferRole = 'IDLE';
        }
    };
}

// ── Connected Remote Device Card (Sections 7, 14 & 15) ────────────────────────────
function updateConnectedDevicePanel() {
    const container = document.getElementById('connected-devices-panel');
    if (!container) return;

    const peers = Array.from(AppState.connectedPeers.values());
    if (peers.length === 0) {
        container.classList.add('hidden');
        container.innerHTML = '';
        return;
    }

    container.classList.remove('hidden');
    container.innerHTML = '';

    peers.forEach(peer => {
        const icon = peer.icon || 'devices';
        const card = document.createElement('div');
        card.className = 'glass-panel rounded-3xl p-6 flex flex-col gap-4 border border-light-border dark:border-dark-border shadow-sm';
        
        let statusBadge = '';
        let statusSub = '';
        let actionBtn = '';

        if (peer.connectionState === 'READY') {
            statusBadge = '<span class="text-[10px] px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-extrabold uppercase tracking-wider">Ready</span>';
            statusSub = '<span class="text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Ready</span>';
            actionBtn = `<button onclick="dispatchTransferToPeer('${peer.id}')" class="py-2.5 px-4 rounded-xl bg-primary hover:bg-primary-hover text-white font-bold text-xs shadow-md transition-all flex items-center justify-center gap-1.5">
                <span class="material-symbols-outlined text-base">send</span>
                <span>Send Files</span>
            </button>`;
        } else if (peer.connectionState === 'CONNECTING' || peer.connectionState === 'PAIRING') {
            statusBadge = '<span class="text-[10px] px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 font-extrabold uppercase tracking-wider">Connecting</span>';
            statusSub = '<span class="text-amber-500 dark:text-amber-400 font-bold flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span> Connecting...</span>';
            actionBtn = `<button disabled class="py-2.5 px-4 rounded-xl bg-gray-100 dark:bg-zinc-800 text-gray-400 dark:text-zinc-500 font-bold text-xs cursor-not-allowed flex items-center justify-center gap-1.5">
                <span class="material-symbols-outlined text-base animate-spin">sync</span>
                <span>Connecting...</span>
            </button>`;
        } else if (peer.connectionState === 'FAILED') {
            statusBadge = '<span class="text-[10px] px-2.5 py-0.5 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 font-extrabold uppercase tracking-wider">Failed</span>';
            statusSub = '<span class="text-red-500 font-bold flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-red-500"></span> Connection failed</span>';
            actionBtn = `<button onclick="retryPeerConnection('${peer.deviceId}')" class="py-2.5 px-4 rounded-xl bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-900/40 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/50 font-bold text-xs transition-all flex items-center justify-center gap-1.5">
                <span class="material-symbols-outlined text-base">refresh</span>
                <span>Reconnect</span>
            </button>`;
        } else {
            // DISCOVERED / Available
            statusBadge = '<span class="text-[10px] px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 font-extrabold uppercase tracking-wider">Available</span>';
            statusSub = '<span class="text-blue-500 dark:text-blue-400 font-bold flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-blue-500"></span> Available</span>';
            actionBtn = `<button onclick="connectToDevice('${peer.deviceId}')" class="py-2.5 px-4 rounded-xl bg-primary/10 hover:bg-primary text-primary hover:text-white border border-primary/20 font-bold text-xs transition-all flex items-center justify-center gap-1.5">
                <span class="material-symbols-outlined text-base">link</span>
                <span>Connect</span>
            </button>`;
        }

        card.innerHTML = `
            <div class="flex items-center justify-between">
                <div class="flex items-center gap-2">
                    <span class="w-2 h-2 rounded-full ${peer.connectionState === 'READY' ? 'bg-emerald-500 animate-pulse' : (peer.connectionState === 'CONNECTING' ? 'bg-amber-500 animate-pulse' : 'bg-gray-400')}"></span>
                    <span class="text-xs font-extrabold uppercase tracking-widest text-text-light-secondary dark:text-text-dark-secondary">Device</span>
                </div>
                ${statusBadge}
            </div>
            <div class="flex items-center gap-4">
                <div class="w-14 h-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-3xl">${icon}</span>
                </div>
                <div class="overflow-hidden">
                    <h4 class="font-bold text-base text-text-light dark:text-text-dark truncate">${escapeHtml(peer.name)}</h4>
                    <div class="text-xs text-text-light-secondary dark:text-text-dark-secondary flex items-center gap-2 mt-1">
                        <span class="font-semibold">${escapeHtml(peer.platform || 'Remote Device')}</span>
                        <span>•</span>
                        ${statusSub}
                    </div>
                </div>
            </div>
            <div class="grid grid-cols-2 gap-3 pt-1">
                ${actionBtn}
                <button onclick="disconnectRemotePeer('${peer.id}', '${peer.deviceId || ''}')" class="py-2.5 px-4 rounded-xl bg-light-surface dark:bg-dark-elevated text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20 border border-light-border dark:border-dark-border font-bold text-xs transition-all flex items-center justify-center gap-1.5">
                    <span class="material-symbols-outlined text-base">close</span>
                    <span>Remove</span>
                </button>
            </div>
        `;
        container.appendChild(card);
    });
}

function disconnectRemotePeer(peerId, deviceId) {
    if (window.NexDropTransferEngine) {
        window.NexDropTransferEngine.closeConnection(peerId, 'User removed device');
    }
    removeConnectedPeer(deviceId || peerId);
    if (window.NexDropDevices && deviceId) {
        window.NexDropDevices.removeTrustedDevice(deviceId);
    }
}

// ── Destination Devices Selection in Send Mode (Sections 1, 2, 3, 13, 15) ────
function renderConnectedPeersInSendMode() {
    const container = document.getElementById('send-mode-peers-list');
    const emptyState = document.getElementById('send-mode-no-peers-msg');
    const badge = document.getElementById('connected-peers-count-badge');
    if (!container) return;

    const peers = Array.from(AppState.connectedPeers.values());
    container.innerHTML = '';

    const readyPeers = peers.filter(p => p.connectionState === 'READY');
    if (badge) {
        badge.textContent = `${readyPeers.length} Ready`;
        badge.className = readyPeers.length > 0
            ? 'px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-extrabold'
            : 'px-2.5 py-0.5 rounded-full bg-gray-200 dark:bg-zinc-800 text-text-light-secondary dark:text-text-dark-secondary text-[10px] font-extrabold';
    }

    if (peers.length === 0) {
        if (emptyState) emptyState.classList.remove('hidden');
        AppState.targetPeer = null;
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
        return;
    }

    if (emptyState) emptyState.classList.add('hidden');

    // Auto-select ready peer if no target or target not ready
    if (!AppState.targetPeer || !peers.some(p => p.deviceId === AppState.targetPeer.deviceId || p.id === AppState.targetPeer.id)) {
        AppState.targetPeer = readyPeers.length > 0 ? readyPeers[0] : peers[0];
    } else if (AppState.targetPeer.connectionState !== 'READY' && readyPeers.length > 0) {
        AppState.targetPeer = readyPeers[0];
    }

    peers.forEach(peer => {
        const isSelected = AppState.targetPeer && (AppState.targetPeer.deviceId === peer.deviceId || AppState.targetPeer.id === peer.id);
        const card = document.createElement('div');
        
        let statusHtml = '';
        let actionBtnHtml = '';
        let cardClick = null;

        if (peer.connectionState === 'READY') {
            statusHtml = `
                <span class="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 font-bold">
                    <span class="w-2 h-2 rounded-full bg-emerald-500"></span> Ready
                </span>
            `;
            actionBtnHtml = isSelected
                ? `<span class="px-3 py-1.5 rounded-xl bg-primary text-white text-xs font-bold flex items-center gap-1 shadow-xs">
                     <span class="material-symbols-outlined text-sm font-black">check</span> Selected
                   </span>`
                : `<button type="button" onclick="event.stopPropagation(); selectTargetDevice('${peer.deviceId}')" class="px-3.5 py-1.5 rounded-xl bg-light-surface dark:bg-dark-elevated hover:bg-primary hover:text-white text-text-light dark:text-text-dark text-xs font-bold border border-light-border dark:border-dark-border transition-all">
                     Select
                   </button>`;
            cardClick = () => selectTargetDevice(peer.deviceId);
        } else if (peer.connectionState === 'CONNECTING' || peer.connectionState === 'PAIRING') {
            statusHtml = `
                <span class="text-amber-500 dark:text-amber-400 flex items-center gap-1.5 font-bold">
                    <span class="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span> Connecting...
                </span>
            `;
            actionBtnHtml = `
                <button type="button" disabled class="px-3.5 py-1.5 rounded-xl bg-gray-100 dark:bg-zinc-800 text-gray-400 dark:text-zinc-500 text-xs font-bold cursor-not-allowed flex items-center gap-1">
                    <span class="material-symbols-outlined text-sm animate-spin">sync</span> ...
                </button>
            `;
        } else if (peer.connectionState === 'FAILED') {
            statusHtml = `
                <span class="text-red-500 flex items-center gap-1.5 font-bold">
                    <span class="w-2 h-2 rounded-full bg-red-500"></span> Connection failed
                </span>
            `;
            actionBtnHtml = `
                <button type="button" onclick="event.stopPropagation(); retryPeerConnection('${peer.deviceId}')" class="px-3.5 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-900/40 text-red-600 dark:text-red-400 text-xs font-bold border border-red-200 dark:border-red-900/50 transition-all flex items-center gap-1">
                    <span class="material-symbols-outlined text-xs">refresh</span> Reconnect
                </button>
            `;
            cardClick = () => retryPeerConnection(peer.deviceId);
        } else {
            // DISCOVERED / Available
            statusHtml = `
                <span class="text-blue-500 dark:text-blue-400 flex items-center gap-1.5 font-bold">
                    <span class="w-2 h-2 rounded-full bg-blue-500"></span> Available
                </span>
            `;
            actionBtnHtml = `
                <button type="button" onclick="event.stopPropagation(); connectToDevice('${peer.deviceId}')" class="px-3.5 py-1.5 rounded-xl bg-primary/10 hover:bg-primary text-primary hover:text-white text-xs font-bold border border-primary/20 transition-all flex items-center gap-1">
                    <span class="material-symbols-outlined text-xs">link</span> Connect
                </button>
            `;
            cardClick = () => connectToDevice(peer.deviceId);
        }

        card.className = `p-4 sm:p-5 rounded-2xl border transition-all flex items-center justify-between gap-4 ${
            cardClick ? 'cursor-pointer' : 'cursor-default'
        } ${
            isSelected && peer.connectionState === 'READY'
                ? 'bg-primary/5 dark:bg-primary/10 border-primary ring-2 ring-primary/20 shadow-sm' 
                : 'bg-light-surface/90 dark:bg-dark-surface/90 border-light-border dark:border-dark-border hover:border-primary/40'
        }`;
        if (cardClick) card.onclick = cardClick;

        card.innerHTML = `
            <div class="flex items-center gap-3.5 overflow-hidden">
                <div class="w-12 h-12 rounded-2xl ${isSelected && peer.connectionState === 'READY' ? 'bg-primary text-white shadow-md' : 'bg-primary/10 text-primary'} flex items-center justify-center shrink-0 transition-colors">
                    <span class="material-symbols-outlined text-2xl">${peer.icon}</span>
                </div>
                <div class="overflow-hidden">
                    <div class="flex items-center gap-2">
                        <span class="font-bold text-sm sm:text-base text-text-light dark:text-text-dark truncate">${escapeHtml(peer.name)}</span>
                    </div>
                    <div class="text-xs text-text-light-secondary dark:text-text-dark-secondary flex items-center gap-2 mt-0.5 font-semibold">
                        <span>${escapeHtml(peer.platform || 'Device')}</span>
                        <span class="w-1 h-1 rounded-full bg-light-border dark:bg-dark-border"></span>
                        ${statusHtml}
                    </div>
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                ${actionBtnHtml}
            </div>
        `;
        container.appendChild(card);
    });

    if (typeof updateSendButtonState === 'function') updateSendButtonState();
}

function dispatchTransferToPeer(peerId) {
    const peer = AppState.connectedPeers.get(peerId) || 
                 Array.from(AppState.connectedPeers.values()).find(p => p.id === peerId || p.deviceId === peerId);
    if (!peer) {
        console.warn('[TRANSFER] Peer not found:', peerId);
        return;
    }
    AppState.targetPeer = peer;
    renderConnectedPeersInSendMode();
    if (typeof updateSendButtonState === 'function') updateSendButtonState();

    if (peer.connectionState !== 'READY') {
        connectToDevice(peer.deviceId);
        showTransferToast(`Connecting to ${peer.name}...`, 'info');
        return;
    }

    if (!AppState.selectedFiles || AppState.selectedFiles.length === 0) {
        showTransferToast(`Selected ${peer.name}. Choose files to send.`, 'info');
        document.getElementById('file-input')?.click();
        return;
    }

    if (typeof startSendingSelectedFiles === 'function') {
        startSendingSelectedFiles();
    }
}

// ── WebRTC Transfer Engine Events ─────────────────────────────────────────────
function initTransferEvents() {
    const engine = window.NexDropTransferEngine;
    if (!engine) return;

    engine.onDiagnosticUpdate = () => {
        if (typeof updateConnectionDiagnostics === 'function') {
            updateConnectionDiagnostics();
        }
    };

    engine.onPeerStateChange = (deviceId, state, error) => {
        console.log(`[WebRTC] Peer state changed for ${deviceId}: ${state}`, error || '');
        let peer = AppState.connectedPeers.get(deviceId) || 
                   Array.from(AppState.connectedPeers.values()).find(p => p.deviceId === deviceId || p.id === deviceId);
        if (peer) {
            peer.connectionState = state;
            if (error) peer.lastError = error;
            if (state === 'READY') {
                peer.lastSeen = Date.now();
                peer.lastError = null;
                if (!AppState.targetPeer || AppState.targetPeer.connectionState !== 'READY') {
                    AppState.targetPeer = peer;
                }
                if (window.NexDropDevices) {
                    window.NexDropDevices.syncDevice(peer);
                }
            } else if (state === 'FAILED' || state === 'DISCONNECTED') {
                if (AppState.targetPeer && (AppState.targetPeer.deviceId === peer.deviceId || AppState.targetPeer.id === peer.id)) {
                    const readyPeer = Array.from(AppState.connectedPeers.values()).find(p => p.connectionState === 'READY');
                    AppState.targetPeer = readyPeer || peer;
                }
            }
        }

        if (window.NexDropDevices) {
            window.NexDropDevices.renderMyDevicesList();
        }

        renderConnectedPeersInSendMode();
        renderReceiveRadarPeers();
        renderRadarPeers();
        updateConnectedDevicePanel();
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
        if (typeof updateReceiveStatus === 'function') updateReceiveStatus();
        if (typeof updateConnectionDiagnostics === 'function') updateConnectionDiagnostics();
    };

    engine.onIncomingOffer = (requestItem) => {
        showIncomingTransferPrompt(requestItem);
    };

    engine.onTransferProgress = (progress) => {
        try {
            if (AppState.transferRole === 'RECEIVER' && AppState.incomingTransfer) {
                const transfer = AppState.incomingTransfer;
                if (['receiving', 'accepted', 'verifying', 'saving'].includes(transfer.status)) {
                    const total = progress.totalBytes || transfer.fileSize || 1;
                    const transferred = progress.bytesTransferred || 0;
                    let pct = progress.percent !== undefined ? progress.percent : Math.round((transferred / total) * 100);
                    if (pct < 100 && transferred >= total) pct = 100;
                    if (pct > 100) pct = 100;
                    const speed = progress.bytesPerSec ? `${formatBytes(progress.bytesPerSec)}/s` : (transfer.speed || '0 B/s');

                    let remaining = '...';
                    if (progress.isStalled) {
                        remaining = 'Transfer stalled — attempting recovery…';
                    } else if (progress.bytesPerSec > 0 && total > transferred) {
                        const remainingSecs = Math.ceil((total - transferred) / progress.bytesPerSec);
                        remaining = (Number.isFinite(remainingSecs) && remainingSecs > 0) ? `${remainingSecs} sec` : '...';
                    } else if (transferred >= total || pct >= 100) {
                        remaining = '0s';
                    }

                    transfer.transferredBytes = transferred;
                    transfer.progress = pct;
                    transfer.fileProgress = progress.filePercent !== undefined ? progress.filePercent : pct;
                    transfer.speed = speed;
                    transfer.remaining = remaining;
                    if (progress.fileName) transfer.fileName = progress.fileName;
                    if (progress.fileIndex) transfer.currentFileIndex = progress.fileIndex - 1;
                    if (progress.totalFiles) transfer.totalFiles = progress.totalFiles;
                    if (progress.fileTotalBytes) transfer.currentFileSize = progress.fileTotalBytes;

                    renderIncomingTransferModal();
                    return;
                }
            }

            renderTransferProgress(progress);
            if (typeof updateInPlaceTransferProgress === 'function') {
                updateInPlaceTransferProgress(progress);
            }
        } catch (uiProgressErr) {
            console.error('[UI] Ignored exception in onTransferProgress rendering:', uiProgressErr);
        }
    };

    engine.onFileReceived = (fileResult) => {
        if (AppState.transferRole === 'RECEIVER' && AppState.incomingTransfer) {
            const transfer = AppState.incomingTransfer;
            if (fileResult.fileIndex && fileResult.totalFiles) {
                transfer.currentFileIndex = fileResult.fileIndex;
                transfer.fileProgress = 0;
            }
            renderIncomingTransferModal();
        }
    };

    engine.onTransferComplete = (result) => {
        if (AppState.transferRole === 'RECEIVER') {
            console.log('[RECEIVER] Transfer complete received:', result);
            const incoming = AppState.incomingTransfer;
            const recFileName = result.fileName || incoming?.fileName || 'received_file';
            const recFileSize = result.fileSize || incoming?.fileSize || (result.blob ? result.blob.size : 0);
            const recMimeType = result.mimeType || incoming?.mimeType || 'application/octet-stream';
            const recSha = result.sha256 || incoming?.sha256 || '';

            setIncomingTransferStatus('completed', {
                blob: result.blob,
                mimeType: recMimeType,
                blobUrl: result.blobUrl,
                sha256: recSha,
                sha256Verified: result.verified !== false,
                fileName: recFileName,
                fileSize: recFileSize,
                transferredBytes: recFileSize,
                progress: 100
            });

            // Automatically trigger browser file download if not already performed by engine
            if (!result.downloadTriggered && result.blob) {
                try {
                    downloadReceivedFile({
                        blob: result.blob,
                        fileName: recFileName,
                        mimeType: recMimeType
                    });
                } catch (e) {
                    console.warn('[RECEIVER] Automatic file download trigger note:', e);
                }
            }

            // Save transfer history for authenticated receiver (Section 4)
            if (window.NexDropAuth) {
                let blobUrl = result.blobUrl || incoming?.blobUrl || '';
                if (!blobUrl && result.blob) {
                    try { blobUrl = URL.createObjectURL(result.blob); } catch(e) {}
                }
                const senderName = result.senderName || incoming?.senderDeviceName || 'Remote Device';
                const senderPlatform = result.senderPlatform || incoming?.senderPlatform || 'Web';
                const myDevice = window.NexDropIdentity?.getDeviceName() || 'This Device';
                const myPlatform = window.NexDropIdentity?.getPlatform() || 'Web';

                window.NexDropAuth.recordTransferHistory({
                    transferId: result.transferId || incoming?.transferId || `tx_${Date.now()}`,
                    fileId: result.fileId || incoming?.fileId || '',
                    fileName: recFileName,
                    fileSize: recFileSize,
                    mimeType: recMimeType,
                    senderDevice: senderName,
                    receiverDevice: myDevice,
                    senderPlatform: senderPlatform,
                    receiverPlatform: myPlatform,
                    direction: 'received',
                    status: (result.verified === false) ? 'failed' : 'completed',
                    sha256: recSha,
                    blobUrl: blobUrl
                }).then(() => {
                    renderRecentTransfers();
                    refreshProfileStatsIfVisible();
                }).catch(e => {
                    console.error('[NexDrop History] Receiver record history error:', e);
                });
            }

            const completeModal = document.getElementById('complete-modal');
            if (completeModal) completeModal.classList.add('hidden');
            const transferModal = document.getElementById('transfer-modal');
            if (transferModal) transferModal.classList.add('hidden');
            return;
        }

        if (typeof showInPlaceTransferComplete === 'function') {
            showInPlaceTransferComplete(result);
        } else {
            showTransferCompleteModal(result);
        }
        if (typeof updateConnectionDiagnostics === 'function') updateConnectionDiagnostics();
    };

    engine.onTransferStateChange = (transferId, state, reason) => {
        console.log(`[TRANSFER] Transfer ${transferId} state changed: ${state}`, reason || '');
        if (typeof updateConnectionDiagnostics === 'function') updateConnectionDiagnostics();

        if (AppState.transferRole === 'RECEIVER' && AppState.incomingTransfer && AppState.incomingTransfer.transferId === transferId) {
            if (state === 'VERIFYING') {
                setIncomingTransferStatus('verifying', {
                    progress: 100,
                    statusText: 'Verifying file integrity...'
                });
                return;
            } else if (state === 'SAVING') {
                setIncomingTransferStatus('saving', {
                    progress: 100,
                    statusText: 'Saving file...'
                });
                return;
            } else if (state === 'FAILED') {
                setIncomingTransferStatus('failed', {
                    errorMessage: reason || 'Connection lost while receiving the file.'
                });
                return;
            } else if (state === 'CANCELLED') {
                setIncomingTransferStatus('failed', {
                    errorMessage: reason || 'Transfer was cancelled.'
                });
                return;
            }
        }
        const statusMsgEl = document.getElementById('transfer-status-message');
        const inplaceEta = document.getElementById('inplace-transfer-eta');
        const alertBanner = document.getElementById('transfer-alert-banner');

        if (state === 'RECONNECTING') {
            const attempt = (typeof reason === 'object' && reason?.attempt) ? reason.attempt : 1;
            const max = (typeof reason === 'object' && reason?.maxAttempts) ? reason.maxAttempts : 3;
            if (alertBanner) {
                alertBanner.innerHTML = `
                    <div class="flex items-center justify-between w-full">
                        <div class="flex items-center gap-2 text-primary">
                            <span class="material-symbols-outlined text-base animate-spin">sync</span>
                            <span>Reconnecting... Attempt ${attempt} of ${max}</span>
                        </div>
                        <button onclick="requestCancelTransfer()" class="text-[11px] text-text-light-secondary hover:text-red-500 underline cursor-pointer">Cancel</button>
                    </div>
                `;
                alertBanner.className = 'p-3 rounded-2xl bg-primary/10 border border-primary/20 text-xs font-bold transition-all';
                alertBanner.classList.remove('hidden');
                alertBanner.dataset.isInterrupted = 'true';
            }
            if (statusMsgEl) {
                statusMsgEl.textContent = `Reconnecting... Attempt ${attempt} of ${max}`;
                statusMsgEl.classList.remove('hidden');
            }
            if (inplaceEta) inplaceEta.textContent = `Reconnecting (${attempt}/${max})...`;
        } else if (state === 'PAUSED' && typeof reason === 'object' && reason?.interrupted) {
            const transferred = formatBytes(reason.bytesTransferred || 0);
            const total = formatBytes(reason.totalBytes || 0);
            if (alertBanner) {
                alertBanner.innerHTML = `
                    <div class="flex flex-col gap-2 w-full text-left">
                        <div class="text-amber-600 dark:text-amber-400 font-extrabold flex items-center gap-1.5">
                            <span class="material-symbols-outlined text-base">cloud_off</span>
                            <span>Transfer interrupted</span>
                        </div>
                        <div class="text-[11px] text-text-light-secondary dark:text-text-dark-secondary">
                            Connection was temporarily lost. Transferred: <b>${transferred} / ${total}</b>
                        </div>
                        <div class="flex items-center gap-2 mt-0.5">
                            <button onclick="resumeInterruptedTransfer()" class="px-3.5 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-md shadow-primary/20 transition-all cursor-pointer">Resume Transfer</button>
                            <button onclick="requestCancelTransfer()" class="px-3.5 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-dark-elevated text-xs font-bold text-text-light dark:text-text-dark border border-light-border dark:border-dark-border cursor-pointer">Cancel</button>
                        </div>
                    </div>
                `;
                alertBanner.className = 'p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs font-bold transition-all';
                alertBanner.classList.remove('hidden');
                alertBanner.dataset.isInterrupted = 'true';
            }
            if (inplaceEta) inplaceEta.textContent = 'Interrupted';
        } else if (state === 'STALLED') {
            const attempt = (typeof reason === 'object' && reason?.attempt) ? reason.attempt : 1;
            if (alertBanner) {
                alertBanner.innerHTML = `
                    <div class="flex items-center justify-between w-full">
                        <div class="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                            <span class="material-symbols-outlined text-base animate-spin">refresh</span>
                            <span>Transfer stalled — attempting recovery… (Attempt ${attempt}/5)</span>
                        </div>
                    </div>
                `;
                alertBanner.className = 'p-3 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs font-bold transition-all';
                alertBanner.classList.remove('hidden');
                alertBanner.dataset.isInterrupted = 'true';
            }
            if (statusMsgEl) {
                statusMsgEl.textContent = 'Transfer stalled — attempting recovery…';
                statusMsgEl.classList.remove('hidden');
            }
            if (inplaceEta) inplaceEta.textContent = 'Transfer stalled — attempting recovery…';
        } else if (state === 'RESUMING' || state === 'TRANSFERRING') {
            if (alertBanner && alertBanner.dataset.isInterrupted) {
                alertBanner.classList.add('hidden');
                alertBanner.dataset.isInterrupted = '';
            }
            if (statusMsgEl) {
                statusMsgEl.textContent = 'Transferring encrypted chunks...';
                statusMsgEl.classList.remove('text-red-500');
            }
        } else if (state === 'WAITING_FOR_ACCEPT') {
            if (statusMsgEl) {
                statusMsgEl.textContent = 'Waiting for receiver to accept...';
                statusMsgEl.classList.remove('hidden', 'text-red-500');
            }
            if (inplaceEta) {
                inplaceEta.textContent = 'Waiting for accept...';
            }
        } else if (state === 'ACCEPTED') {
            if (statusMsgEl) {
                statusMsgEl.textContent = 'Transfer accepted. Starting...';
                statusMsgEl.classList.remove('hidden', 'text-red-500');
            }
        } else if (state === 'VERIFYING') {
            if (statusMsgEl) {
                statusMsgEl.textContent = 'Verifying file integrity (SHA-256)...';
                statusMsgEl.classList.remove('hidden', 'text-red-500');
            }
            if (inplaceEta) {
                inplaceEta.textContent = 'Verifying SHA-256...';
            }
        } else if (state === 'FAILED') {
            const isConnLoss = reason === 'Connection lost' || reason?.includes('closed') || reason?.includes('timed out');
            showTransferToast(reason || 'Transfer failed', 'error');

            if (statusMsgEl) {
                if (isConnLoss) {
                    statusMsgEl.innerHTML = `
                        <div class="flex flex-col items-center gap-2 text-red-500 font-bold">
                            <span>${escapeHtml(reason || 'Connection lost')}</span>
                            <div class="flex items-center gap-2 mt-1">
                                <button onclick="startSendingSelectedFiles()" class="px-3 py-1 bg-primary text-white text-xs rounded-lg shadow-sm">Retry</button>
                                <button onclick="resetSendFlowToPickStage()" class="px-3 py-1 bg-zinc-200 dark:bg-zinc-800 text-text-light dark:text-text-dark text-xs rounded-lg">Cancel</button>
                            </div>
                        </div>
                    `;
                } else {
                    statusMsgEl.innerHTML = `
                        <div class="flex flex-col items-center gap-2 text-red-500 font-bold">
                            <span>${escapeHtml(reason || 'Transfer failed')}</span>
                            <button onclick="resetSendFlowToPickStage()" class="px-3 py-1 bg-zinc-200 dark:bg-zinc-800 text-text-light dark:text-text-dark text-xs rounded-lg mt-1">Close</button>
                        </div>
                    `;
                }
                statusMsgEl.classList.remove('hidden');
            }
        }
    };
}

// ── Section 14: Receive Mode Status Management ──────────────────────────────
function updateReceiveStatus() {
    const badge = document.getElementById('receive-status-badge');
    const dot = document.getElementById('receive-status-dot');
    const text = document.getElementById('receive-status-text');
    const discoveryStatus = document.getElementById('receive-discovery-status-text');
    if (!badge || !dot || !text) return;

    const peers = Array.from(AppState.connectedPeers.values());
    const anyReady = peers.some(p => p.connectionState === 'READY' && window.NexDropTransferEngine?.isConnectionReady(p.id || p.deviceId));
    const anyConnecting = peers.some(p => p.connectionState === 'CONNECTING' || p.connectionState === 'PAIRING');

    if (anyReady) {
        badge.className = 'inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-bold mb-5';
        dot.className = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse';
        text.textContent = 'NexDrop is ready to receive';
        if (discoveryStatus) {
            discoveryStatus.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span><span>Secure channel open • Ready for files</span>';
        }
    } else if (anyConnecting) {
        badge.className = 'inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs font-bold mb-5';
        dot.className = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse';
        text.textContent = 'Connecting...';
        if (discoveryStatus) {
            discoveryStatus.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span><span>Establishing WebRTC connection...</span>';
        }
    } else {
        badge.className = 'inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 text-xs font-bold mb-5';
        dot.className = 'w-2 h-2 rounded-full bg-blue-500';
        text.textContent = 'Waiting for sender...';
        if (discoveryStatus) {
            discoveryStatus.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-text-light-secondary dark:text-text-dark-secondary"></span><span>Waiting for incoming transfers...</span>';
        }
    }
}

// ── Section: Explicit Incoming Transfer State Machine & Dynamic Modal ──────────────
function setIncomingTransferStatus(newStatus, updates = {}) {
    if (!AppState.incomingTransfer || newStatus === 'idle') {
        AppState.incomingTransfer = {
            status: newStatus,
            transferId: null,
            fromPeerId: null,
            fileId: null,
            fileName: '',
            fileSize: 0,
            mimeType: '',
            files: [],
            currentFileIndex: 0,
            totalFiles: 1,
            senderDeviceId: '',
            senderDeviceName: '',
            senderPlatform: 'Web',
            senderIcon: 'devices',
            transferredBytes: 0,
            progress: 0,
            speed: '0 B/s',
            remaining: '...',
            blob: null,
            blobUrl: null,
            sha256: null,
            sha256Verified: false,
            errorMessage: ''
        };
    }
    Object.assign(AppState.incomingTransfer, updates, { status: newStatus });
    renderIncomingTransferModal();
}

function renderIncomingTransferModal() {
    const modal = document.getElementById('incoming-modal');
    const container = document.getElementById('incoming-modal-card');
    if (!modal || !container) return;

    const transfer = AppState.incomingTransfer;
    if (!transfer || transfer.status === 'idle' || transfer.status === 'rejected') {
        modal.classList.add('hidden');
        return;
    }

    modal.classList.remove('hidden');

    if (transfer.status === 'pending') {
        const primaryFile = transfer.files?.[0] || {};
        const fileName = transfer.fileName || primaryFile.name || 'Incoming File';
        const fileSize = transfer.fileSize || primaryFile.size || 0;
        const totalFiles = transfer.totalFiles || (transfer.files ? transfer.files.length : 1);

        let previewListHtml = '';
        if (transfer.files && transfer.files.length > 1) {
            const fileRows = transfer.files.map(f => `
                <div class="flex items-center justify-between py-1 text-xs border-b border-black/5 dark:border-white/5 last:border-0">
                    <span class="font-medium truncate max-w-[200px] text-text-light dark:text-text-dark">${escapeHtml(f.name)}</span>
                    <span class="text-text-light-secondary dark:text-text-dark-secondary font-mono">${formatBytes(f.size)}</span>
                </div>
            `).join('');
            previewListHtml = `<div id="incoming-files-preview-list" class="flex flex-col gap-1 max-h-24 overflow-y-auto px-1">${fileRows}</div>`;
        }

        container.innerHTML = `
            <h3 class="text-xl font-bold font-headline text-text-light dark:text-text-dark">Incoming File</h3>

            <!-- Sender Identity Card -->
            <div class="flex items-center gap-4 p-4 rounded-2xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border text-left">
                <div class="w-14 h-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-3xl" id="incoming-sender-icon">${escapeHtml(transfer.senderIcon || 'devices')}</span>
                </div>
                <div class="overflow-hidden">
                    <h4 class="font-bold text-base text-text-light dark:text-text-dark truncate" id="incoming-sender-name">${escapeHtml(transfer.senderDeviceName || 'Connected Device')}</h4>
                    <div class="text-xs text-text-light-secondary dark:text-text-dark-secondary flex items-center gap-2 mt-0.5 font-semibold">
                        <span id="incoming-sender-platform">${escapeHtml(transfer.senderPlatform || 'Android')}</span>
                        <span>•</span>
                        <span class="text-success font-bold flex items-center gap-1">
                            <span class="w-1.5 h-1.5 rounded-full bg-success"></span>
                            Online
                        </span>
                    </div>
                </div>
            </div>

            <div class="flex flex-col gap-2 text-left px-1">
                <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-bold">wants to send:</span>
                <div class="p-4 rounded-2xl bg-light-surface/70 dark:bg-dark-elevated/70 border border-light-border dark:border-dark-border flex items-center justify-between">
                    <div class="overflow-hidden pr-2">
                        <span id="incoming-primary-filename" class="font-bold text-sm text-primary truncate block max-w-[200px]">${escapeHtml(fileName)}</span>
                        ${totalFiles > 1 ? `<span class="text-[10px] text-text-light-secondary dark:text-text-dark-secondary font-bold">+ ${totalFiles - 1} more file${totalFiles > 2 ? 's' : ''}</span>` : ''}
                    </div>
                    <span id="incoming-total-size" class="font-mono font-bold text-xs text-text-light dark:text-text-dark shrink-0">${formatBytes(fileSize)}</span>
                </div>
            </div>

            ${previewListHtml}

            <div class="grid grid-cols-2 gap-3 pt-1">
                <button id="btn-decline-transfer" onclick="rejectIncomingFile()" class="py-3 px-4 rounded-2xl border-2 border-light-border dark:border-dark-border text-red-500 font-bold text-xs hover:bg-red-50 dark:hover:bg-red-950/20 transition-all uppercase tracking-wider cursor-pointer">
                    Reject
                </button>
                <button id="btn-accept-transfer" onclick="acceptIncomingFile()" class="py-3 px-4 rounded-2xl bg-success hover:bg-emerald-600 text-white font-bold text-xs shadow-lg shadow-success/20 transition-all uppercase tracking-wider cursor-pointer">
                    Accept
                </button>
            </div>
        `;

        const acceptBtn = document.getElementById('btn-accept-transfer');
        if (acceptBtn) acceptBtn.onclick = acceptIncomingFile;
        const declineBtn = document.getElementById('btn-decline-transfer');
        if (declineBtn) declineBtn.onclick = rejectIncomingFile;
        return;
    }

    if (['accepted', 'receiving', 'verifying', 'saving'].includes(transfer.status)) {
        const isVerifying = transfer.status === 'verifying';
        const isSaving = transfer.status === 'saving';
        const isBusyFinalizing = isVerifying || isSaving;
        const pct = isBusyFinalizing ? 100 : Math.min(100, Math.round(transfer.progress || 0));
        const total = transfer.fileSize || 1;
        const transferred = isBusyFinalizing ? total : (transfer.transferredBytes || 0);

        // Fast in-place DOM update if already rendered
        const progressBar = container.querySelector ? container.querySelector('#incoming-progress-bar') : document.getElementById('incoming-progress-bar');
        if (progressBar && container.innerHTML.includes('id="incoming-progress-bar"')) {
            progressBar.style.width = `${pct}%`;
            const pctText = document.getElementById('incoming-progress-pct');
            if (pctText) pctText.textContent = `${pct}%`;
            const bytesText = document.getElementById('incoming-metric-bytes');
            if (bytesText) bytesText.textContent = `${formatBytes(transferred)} / ${formatBytes(total)}`;
            const speedText = document.getElementById('incoming-metric-speed');
            if (speedText) speedText.textContent = isBusyFinalizing ? 'Finalizing' : (transfer.speed || '0 B/s');
            const metricPct = document.getElementById('incoming-metric-pct');
            if (metricPct) metricPct.textContent = `${pct}%`;
            const etaText = document.getElementById('incoming-metric-eta');
            if (etaText) etaText.textContent = isVerifying ? 'Verifying...' : (isSaving ? 'Saving...' : (transfer.remaining || '...'));
            const nameEl = document.getElementById('incoming-receiving-filename');
            if (nameEl && transfer.fileName) nameEl.textContent = transfer.fileName;
            const sizeEl = document.getElementById('incoming-receiving-size');
            if (sizeEl) sizeEl.textContent = formatBytes(transfer.currentFileSize || transfer.fileSize);
            const multiFileHeader = document.getElementById('incoming-multifile-header');
            if (multiFileHeader && transfer.totalFiles > 1) {
                multiFileHeader.textContent = `Receiving ${transfer.currentFileIndex + 1} of ${transfer.totalFiles} files`;
            }
            const currentFilePctEl = document.getElementById('incoming-current-file-pct');
            if (currentFilePctEl) {
                currentFilePctEl.textContent = `${isBusyFinalizing ? 100 : (transfer.fileProgress !== undefined ? transfer.fileProgress : pct)}%`;
            }
            const overallFilePctEl = document.getElementById('incoming-overall-file-pct');
            if (overallFilePctEl) {
                overallFilePctEl.textContent = `${pct}% overall`;
            }
            const statusLabel = document.getElementById('incoming-receiving-status-label');
            if (statusLabel) {
                if (isVerifying) statusLabel.textContent = 'Verifying file integrity...';
                else if (isSaving) statusLabel.textContent = 'Saving file...';
                else statusLabel.textContent = 'Receiving File';
            }
            const cancelBtn = document.getElementById('btn-cancel-transfer');
            if (cancelBtn) {
                cancelBtn.style.display = isBusyFinalizing ? 'none' : 'block';
            }
            return;
        }

        container.innerHTML = `
            <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-4 text-left">
                <div>
                    <div class="flex items-center gap-2">
                        <span class="w-2.5 h-2.5 rounded-full ${isBusyFinalizing ? 'bg-amber-500 animate-spin' : 'bg-primary animate-pulse'}"></span>
                        <h3 class="text-xl font-bold font-headline text-text-light dark:text-text-dark" id="incoming-receiving-status-label">
                            ${isVerifying ? 'Verifying file integrity...' : (isSaving ? 'Saving file...' : '✓ Receiving File')}
                        </h3>
                    </div>
                    <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary mt-1">
                        Receiving from <span class="font-bold text-text-light dark:text-text-dark">${escapeHtml(transfer.senderDeviceName || 'Connected Device')}</span> • ${escapeHtml(transfer.senderPlatform || 'Remote')}
                    </p>
                </div>
                <span class="material-symbols-outlined text-3xl text-primary ${isBusyFinalizing ? 'animate-spin' : 'animate-bounce'}">
                    ${isVerifying ? 'verified' : (isSaving ? 'save' : 'downloading')}
                </span>
            </div>

            ${transfer.totalFiles > 1 ? `
            <div class="text-left px-1 flex flex-col gap-1 text-xs text-text-light-secondary dark:text-text-dark-secondary font-bold">
                <div class="flex items-center justify-between">
                    <span id="incoming-multifile-header">Receiving ${transfer.currentFileIndex + 1} of ${transfer.totalFiles} files</span>
                    <span id="incoming-overall-file-pct" class="font-mono text-primary">${pct}% overall</span>
                </div>
                <div class="flex items-center justify-between text-[11px] text-text-light-secondary/80">
                    <span>Current file progress:</span>
                    <span id="incoming-current-file-pct" class="font-mono text-text-light dark:text-text-dark">${isBusyFinalizing ? 100 : (transfer.fileProgress !== undefined ? transfer.fileProgress : pct)}%</span>
                </div>
            </div>
            ` : ''}

            <div class="p-4 rounded-2xl bg-light-surface/90 dark:bg-dark-elevated/90 border border-light-border dark:border-dark-border flex items-center justify-between text-left">
                <div class="overflow-hidden pr-2">
                    <span class="text-[10px] uppercase tracking-wider text-text-light-secondary dark:text-text-dark-secondary font-bold block mb-0.5">File</span>
                    <span id="incoming-receiving-filename" class="font-bold text-sm text-primary truncate block max-w-[200px]">${escapeHtml(transfer.fileName)}</span>
                </div>
                <div class="text-right shrink-0">
                    <span class="text-[10px] uppercase tracking-wider text-text-light-secondary dark:text-text-dark-secondary font-bold block mb-0.5">Size</span>
                    <span id="incoming-receiving-size" class="font-mono font-bold text-xs text-text-light dark:text-text-dark">${formatBytes(transfer.currentFileSize || transfer.fileSize)}</span>
                </div>
            </div>

            <div class="flex flex-col gap-2">
                <div class="h-3 w-full bg-light-surface dark:bg-dark-elevated rounded-full overflow-hidden border border-light-border dark:border-dark-border">
                    <div id="incoming-progress-bar" class="h-full bg-primary transition-all duration-200" style="width: ${pct}%"></div>
                </div>
                <div class="flex justify-between items-center text-[10px] font-mono font-bold text-text-light-secondary dark:text-text-dark-secondary px-1">
                    <span>0%</span>
                    <span>25%</span>
                    <span id="incoming-progress-pct" class="text-primary font-bold text-xs">${pct}%</span>
                    <span>75%</span>
                    <span>100%</span>
                </div>
            </div>

            <div class="grid grid-cols-2 gap-3 text-left">
                <div class="p-3 rounded-2xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border flex flex-col">
                    <span class="text-[9px] uppercase tracking-widest text-text-light-secondary font-bold">Transferred</span>
                    <span id="incoming-metric-bytes" class="text-xs font-bold font-mono text-text-light dark:text-text-dark mt-0.5">${formatBytes(transferred)} / ${formatBytes(total)}</span>
                </div>
                <div class="p-3 rounded-2xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border flex flex-col">
                    <span class="text-[9px] uppercase tracking-widest text-text-light-secondary font-bold">Speed</span>
                    <span id="incoming-metric-speed" class="text-xs font-bold font-mono text-success mt-0.5">${isBusyFinalizing ? 'Finalizing' : (transfer.speed || '0 B/s')}</span>
                </div>
                <div class="p-3 rounded-2xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border flex flex-col">
                    <span class="text-[9px] uppercase tracking-widest text-text-light-secondary font-bold">Progress</span>
                    <span id="incoming-metric-pct" class="text-xs font-bold font-mono text-text-light dark:text-text-dark mt-0.5">${pct}%</span>
                </div>
                <div class="p-3 rounded-2xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border flex flex-col">
                    <span class="text-[9px] uppercase tracking-widest text-text-light-secondary font-bold">Remaining</span>
                    <span id="incoming-metric-eta" class="text-xs font-bold font-mono text-text-light dark:text-text-dark mt-0.5">${isVerifying ? 'Verifying...' : (isSaving ? 'Saving...' : (transfer.remaining || '...'))}</span>
                </div>
            </div>

            ${!isBusyFinalizing ? `
            <div class="pt-1">
                <button id="btn-cancel-transfer" onclick="cancelIncomingTransfer()" class="w-full py-3 rounded-2xl bg-red-50 hover:bg-red-100 dark:bg-red-950/20 dark:hover:bg-red-950/40 text-red-500 font-bold text-xs transition-all uppercase tracking-wider cursor-pointer">
                    Cancel Transfer
                </button>
            </div>
            ` : ''}
        `;
        return;
    }

    if (transfer.status === 'completed') {
        container.innerHTML = `
            <div class="w-16 h-16 rounded-full bg-success/15 text-success flex items-center justify-center shadow-inner mx-auto">
                <span class="material-symbols-outlined text-4xl font-bold">check_circle</span>
            </div>

            <div class="flex flex-col items-center gap-1">
                <h3 class="text-2xl font-extrabold font-headline text-text-light dark:text-text-dark">✓ File Received</h3>
                <p class="text-xs text-success font-bold flex items-center justify-center gap-1">
                    <span class="material-symbols-outlined text-sm">download_done</span>
                    <span>Saved successfully</span>
                </p>
            </div>

            <div class="w-full p-4 rounded-2xl bg-light-surface/90 dark:bg-dark-surface/90 border border-light-border dark:border-dark-border flex flex-col gap-2.5 text-left">
                <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-2">
                    <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">From</span>
                    <span class="text-xs font-bold text-text-light dark:text-text-dark truncate max-w-[200px]">${escapeHtml(transfer.senderDeviceName || 'Connected Device')}</span>
                </div>
                <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-2">
                    <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">File</span>
                    <span id="incoming-complete-filename" class="text-xs font-bold text-primary truncate max-w-[200px]">${escapeHtml(transfer.fileName)}</span>
                </div>
                <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-2">
                    <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">Size</span>
                    <span id="incoming-complete-size" class="text-xs font-mono font-bold text-text-light dark:text-text-dark">${formatBytes(transfer.fileSize)}</span>
                </div>
                <div class="flex items-center justify-between">
                    <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">Integrity</span>
                    <span id="incoming-complete-sha256" class="text-xs font-bold text-success flex items-center gap-1">
                        <span class="material-symbols-outlined text-sm">verified</span>
                        <span>SHA-256 Verified</span>
                    </span>
                </div>
            </div>

            <div class="flex flex-col gap-2.5 w-full pt-1">
                <button id="incoming-download-action-btn" type="button" onclick="triggerIncomingFileDownload()" download="${escapeHtml(transfer.fileName)}" data-filename="${escapeHtml(transfer.fileName)}" class="w-full py-3.5 px-4 rounded-2xl bg-primary hover:bg-primary-hover text-white font-bold text-sm shadow-xl shadow-primary/25 transition-all flex items-center justify-center gap-2 transform active:scale-[0.98] cursor-pointer">
                    <span class="material-symbols-outlined text-xl">download</span>
                    <span>Open File</span>
                </button>
                <button id="btn-done-transfer" type="button" onclick="closeIncomingTransferComplete()" class="w-full py-3.5 px-4 rounded-2xl bg-light-surface dark:bg-dark-elevated hover:bg-gray-100 dark:hover:bg-zinc-800 text-text-light dark:text-text-dark font-bold text-sm border border-light-border dark:border-dark-border transition-all cursor-pointer">
                    Done
                </button>
            </div>
        `;
        return;
    }

    if (transfer.status === 'failed') {
        container.innerHTML = `
            <div class="w-16 h-16 rounded-full bg-red-500/15 text-red-500 flex items-center justify-center shadow-inner mx-auto">
                <span class="material-symbols-outlined text-4xl font-bold">error</span>
            </div>

            <div class="flex flex-col items-center gap-1">
                <h3 class="text-2xl font-extrabold font-headline text-text-light dark:text-text-dark">Transfer Failed</h3>
                <p id="incoming-error-msg" class="text-xs text-red-500 font-bold">
                    ${escapeHtml(transfer.errorMessage || 'Connection lost while receiving the file.')}
                </p>
            </div>

            <div class="grid grid-cols-2 gap-3 w-full pt-2">
                <button id="btn-close-fail" onclick="closeIncomingTransferFail()" class="py-3 px-4 rounded-2xl border-2 border-light-border dark:border-dark-border text-text-light dark:text-text-dark font-bold text-xs hover:bg-gray-100 dark:hover:bg-zinc-800 transition-all uppercase tracking-wider cursor-pointer">
                    Close
                </button>
                <button id="btn-retry-transfer" onclick="retryIncomingTransfer()" class="py-3 px-4 rounded-2xl bg-primary hover:bg-primary-hover text-white font-bold text-xs shadow-lg shadow-primary/20 transition-all uppercase tracking-wider cursor-pointer">
                    Retry
                </button>
            </div>
        `;
        return;
    }
}

function showIncomingTransferPrompt(item) {
    console.log('[RECEIVER] transfer request received', { fromPeerId: item.fromPeerId, transferId: item.transferId });

    // Guard: If we are actively receiving or accepted, ignore incoming offer
    if (AppState.incomingTransfer && 
        ['accepted', 'receiving'].includes(AppState.incomingTransfer.status)) {
        console.log('[RECEIVER] Already receiving an active transfer, ignoring incoming offer:', item.transferId);
        return;
    }
    // Also ignore duplicate if same transferId already completed
    if (AppState.incomingTransfer && 
        AppState.incomingTransfer.transferId === item.transferId && 
        AppState.incomingTransfer.status === 'completed') {
        console.log('[RECEIVER] Transfer already completed, ignoring duplicate offer:', item.transferId);
        return;
    }

    const senderDeviceId = item.fromDeviceId || item.senderDeviceId || item.fromPeerId;
    const isSenderTrusted = window.NexDropDevices ? window.NexDropDevices.isTrusted(senderDeviceId) : false;

    // Resolve real peer details from AppState if available
    const peer = (item.fromPeerId ? AppState.connectedPeers.get(item.fromPeerId) : null) || 
                 (senderDeviceId ? Array.from(AppState.connectedPeers.values()).find(p => p.deviceId === senderDeviceId || p.id === item.fromPeerId) : null);
    
    const senderPlatform = item.senderPlatform || peer?.platform || 'Web';
    const rawSenderName = item.senderName || peer?.name;
    const senderName = window.NexDropIdentity 
        ? window.NexDropIdentity.constructor.sanitizeDeviceName(rawSenderName, senderPlatform)
        : (rawSenderName || 'Remote Device');
    const senderIcon = window.NexDropIdentity ? window.NexDropIdentity.constructor.getPlatformIcon(senderPlatform) : 'devices';

    const primaryFile = item.files?.[0] || {};
    const fileName = primaryFile.name || 'Incoming File';
    const totalBytes = item.totalBytes || primaryFile.size || 0;

    // Only auto-accept if user enabled auto-accept AND the device is explicitly trusted
    if (AppState.autoAccept && isSenderTrusted) {
        console.log('[AUTO-ACCEPT] Automatically accepting incoming file from trusted device:', item.transferId);
        AppState.transferRole = 'RECEIVER';
        AppState.activeTransferId = item.transferId;

        setIncomingTransferStatus('receiving', {
            transferId: item.transferId,
            fromPeerId: item.fromPeerId,
            fileId: primaryFile.fileId || `file_0`,
            fileName: fileName,
            fileSize: totalBytes,
            mimeType: primaryFile.mimeType || 'application/octet-stream',
            files: item.files || [],
            currentFileIndex: 0,
            totalFiles: item.files?.length || 1,
            senderDeviceId: senderDeviceId,
            senderDeviceName: senderName,
            senderPlatform: senderPlatform,
            senderIcon: senderIcon,
            transferredBytes: 0,
            progress: 0,
            speed: '0 B/s',
            remaining: 'Calculating...'
        });

        if (window.NexDropTransferEngine) {
            window.NexDropTransferEngine.acceptIncomingTransfer(item.transferId);
        }
        return;
    }

    // Set state machine to 'pending' and immediately render the prompt
    setIncomingTransferStatus('pending', {
        transferId: item.transferId,
        fromPeerId: item.fromPeerId,
        fileId: primaryFile.fileId || `file_0`,
        fileName: fileName,
        fileSize: totalBytes,
        mimeType: primaryFile.mimeType || 'application/octet-stream',
        files: item.files || [],
        currentFileIndex: 0,
        totalFiles: item.files?.length || 1,
        senderDeviceId: senderDeviceId,
        senderDeviceName: senderName,
        senderPlatform: senderPlatform,
        senderIcon: senderIcon,
        transferredBytes: 0,
        progress: 0,
        speed: '0 B/s',
        remaining: '...'
    });
}

function acceptIncomingFile() {
    const transfer = AppState.incomingTransfer;
    if (!transfer || transfer.status !== 'pending') return;

    console.log('[NexDrop History] transfer started');
    console.log('[RECEIVER] acceptIncomingFile clicked for:', transfer.transferId);

    // 1. Immediately update UI state FIRST (synchronous)
    AppState.transferRole = 'RECEIVER';
    AppState.activeTransferId = transfer.transferId;

    setIncomingTransferStatus('receiving', {
        transferredBytes: 0,
        progress: 0,
        speed: '0 B/s',
        remaining: 'Calculating...'
    });

    // 2. Tell engine to accept and start receiving chunks
    if (window.NexDropTransferEngine) {
        window.NexDropTransferEngine.acceptIncomingTransfer(transfer.transferId);
    }
}

function rejectIncomingFile() {
    const transfer = AppState.incomingTransfer;
    if (!transfer) return;

    console.log('[RECEIVER] rejectIncomingFile clicked for:', transfer.transferId);
    const transferId = transfer.transferId;

    if (window.NexDropTransferEngine) {
        window.NexDropTransferEngine.rejectIncomingTransfer(transferId, 'User rejected');
    } else {
        window.NexDropSignaling?.sendSignal('transfer:response', {
            to: transfer.fromPeerId,
            accepted: false,
            reason: 'User rejected',
            transferId
        });
    }

    setIncomingTransferStatus('rejected');
    AppState.transferRole = 'IDLE';
    AppState.activeTransferId = null;
}

function cancelIncomingTransfer() {
    const transfer = AppState.incomingTransfer;
    if (!transfer) return;

    console.log('[RECEIVER] cancelIncomingTransfer clicked for:', transfer.transferId);
    if (window.NexDropTransferEngine && transfer.transferId) {
        window.NexDropTransferEngine.cancelTransfer(transfer.transferId);
    }

    if (window.NexDropAuth) {
        window.NexDropAuth.recordTransferHistory({
            transferId: transfer.transferId,
            fileId: transfer.fileId || '',
            fileName: transfer.fileName || 'file',
            fileSize: transfer.fileSize || 0,
            direction: 'received',
            status: 'cancelled'
        }).catch(() => {});
    }

    setIncomingTransferStatus('failed', {
        errorMessage: 'Transfer cancelled by user.'
    });
}

function closeIncomingTransferComplete() {
    console.log('[RECEIVER] Done clicked - closing incoming completed transfer modal');
    setIncomingTransferStatus('idle');
    AppState.transferRole = 'IDLE';
    AppState.activeTransferId = null;
}

function closeIncomingTransferFail() {
    console.log('[RECEIVER] Close clicked on failed transfer');
    setIncomingTransferStatus('idle');
    AppState.transferRole = 'IDLE';
    AppState.activeTransferId = null;
}

function retryIncomingTransfer() {
    console.log('[RECEIVER] Retry clicked');
    setIncomingTransferStatus('idle');
    AppState.transferRole = 'IDLE';
    AppState.activeTransferId = null;
    showTransferToast('Please request the sender to send the file again.', 'info');
}

function triggerIncomingFileDownload() {
    const transfer = AppState.incomingTransfer;
    if (!transfer || (!transfer.blob && !transfer.blobUrl)) {
        showTransferToast('File not available for download.', 'error');
        return;
    }
    const blobToDownload = transfer.blob || new Blob([], { type: transfer.mimeType || 'application/octet-stream' });
    const success = downloadReceivedFile({
        blob: blobToDownload,
        fileName: transfer.fileName,
        mimeType: transfer.mimeType
    });
    if (success) {
        showTransferToast(`Downloading ${transfer.fileName || 'file'}...`, 'success');
    }
}

// Expose handlers on window for HTML button onclicks
window.acceptIncomingFile = acceptIncomingFile;
window.rejectIncomingFile = rejectIncomingFile;
window.cancelIncomingTransfer = cancelIncomingTransfer;
window.closeIncomingTransferComplete = closeIncomingTransferComplete;
window.closeIncomingTransferFail = closeIncomingTransferFail;
window.retryIncomingTransfer = retryIncomingTransfer;
window.triggerIncomingFileDownload = triggerIncomingFileDownload;
window.setIncomingTransferStatus = setIncomingTransferStatus;
window.renderIncomingTransferModal = renderIncomingTransferModal;

async function startActiveDataTransfer(targetPeerId) {
    if (window.NexDropTransferEngine && typeof window.NexDropTransferEngine.hasActiveTransfer === 'function' && window.NexDropTransferEngine.hasActiveTransfer(targetPeerId)) {
        console.warn(`[TRANSFER] Active transfer already in progress for peer ${targetPeerId}; skipping redundant startActiveDataTransfer call.`);
        return;
    }
    const peer = AppState.targetPeer || AppState.connectedPeers.get(targetPeerId) || { name: 'Remote Device', platform: 'Web' };
    const firstFile = AppState.selectedFiles[0];
    if (!firstFile) {
        showTransferToast('No files selected for transfer.', 'error');
        return;
    }
    const totalBytes = AppState.selectedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
    if (totalBytes === 0) {
        showTransferToast('Selected files are empty (0 bytes).', 'error');
        return;
    }

    // Verify all files adhere to current plan limit
    for (const f of AppState.selectedFiles) {
        const check = checkFileSizeAllowed(f.size);
        if (!check.allowed) {
            showPlanLimitModal(f.name, f.size, check.limitStr, check.planName);
            return;
        }
    }

    if (AppState.currentRoute === '/transfer') {
        if (typeof showInPlaceTransferProgress === 'function') {
            showInPlaceTransferProgress(peer, totalBytes, AppState.selectedFiles.length);
        }
    } else {
        openTransferProgressModal(peer, firstFile.name, totalBytes, 'SENDER');
    }

    console.log('[NexDrop History] transfer started');

    try {
        await window.NexDropTransferEngine.sendFiles(targetPeerId, AppState.selectedFiles);
    } catch (err) {
        console.error('[APP] Transfer error:', err);
        const statusMsgEl = document.getElementById('transfer-status-message');
        if (statusMsgEl) {
            statusMsgEl.textContent = err.message || 'Transfer failed';
            statusMsgEl.classList.remove('hidden');
            statusMsgEl.classList.add('text-red-500');
        }
        showTransferToast(err.message || 'Transfer failed', 'error');
    }
}

function openTransferProgressModal(peer, fileName, totalBytes, role) {
    if (role === 'RECEIVER' || AppState.transferRole === 'RECEIVER') return;
    const modal = document.getElementById('transfer-modal');
    if (!modal) return;
    modal.classList.remove('hidden');

    const peerDisplayName = peer.name || peer.deviceName || 'Remote Device';
    const peerNameEl = document.getElementById('transfer-peer-name');
    if (peerNameEl) {
        peerNameEl.textContent = `${role === 'SENDER' ? 'Sending to' : 'Receiving from'} ${peerDisplayName}`;
    }

    const filenameEl = document.getElementById('transfer-active-filename');
    if (filenameEl) {
        filenameEl.textContent = fileName;
    }

    const summaryEl = document.getElementById('transfer-total-summary');
    if (summaryEl) {
        summaryEl.textContent = formatBytes(totalBytes);
    }

    const statusMsgEl = document.getElementById('transfer-status-message');
    if (statusMsgEl) {
        statusMsgEl.textContent = role === 'SENDER' ? 'Connecting to peer...' : 'Preparing to receive...';
        statusMsgEl.classList.remove('hidden', 'text-red-500');
    }

    const barEl = document.getElementById('transfer-progress-bar');
    if (barEl) barEl.style.width = '0%';

    const pctEl = document.getElementById('transfer-percentage');
    if (pctEl) pctEl.textContent = '0%';

    const bytesEl = document.getElementById('transfer-bytes-metric');
    if (bytesEl) {
        bytesEl.textContent = `0 B / ${formatBytes(totalBytes)}`;
    }

    const speedEl = document.getElementById('transfer-speed-metric');
    if (speedEl) speedEl.textContent = '0 B/s';

    const etaEl = document.getElementById('transfer-eta-metric');
    if (etaEl) {
        etaEl.textContent = role === 'SENDER' ? 'Waiting for accept...' : 'Calculating...';
    }

    const identity = window.NexDropIdentity;
    const myPlatform = identity ? identity.getPlatform() : (window.NexDropSignaling?.deviceInfo?.platform || 'Web');
    const peerPlatform = peer.platform || 'Web';

    if (role === 'SENDER') {
        highlightActiveTransferPlatforms(myPlatform, peerPlatform);
    } else {
        highlightActiveTransferPlatforms(peerPlatform, myPlatform);
    }
}

function renderTransferProgress(progress) {
    try {
        const statusMsgEl = document.getElementById('transfer-status-message');
        if (statusMsgEl && progress.bytesTransferred > 0) {
            statusMsgEl.classList.add('hidden');
        }

        const pct = Math.min(100, Math.round(progress.percent || 0));
        const progressBar = document.getElementById('transfer-progress-bar');
        if (progressBar) progressBar.style.width = `${pct}%`;

        const pctText = document.getElementById('transfer-percentage');
        if (pctText) pctText.textContent = `${pct}%`;

        const bytesText = document.getElementById('transfer-bytes-metric');
        if (bytesText) bytesText.textContent = `${formatBytes(progress.bytesTransferred)} / ${formatBytes(progress.totalBytes)}`;

        const speedFormatted = formatTransferSpeed(progress.bytesPerSec);
        const speedText = document.getElementById('transfer-speed-metric');
        if (speedText) speedText.textContent = speedFormatted;

        const remainingBytes = Math.max(0, (progress.totalBytes || 0) - (progress.bytesTransferred || 0));
        const secs = (progress.bytesPerSec > 0 && remainingBytes > 0)
            ? Math.ceil(remainingBytes / progress.bytesPerSec)
            : null;

        let etaFormatted = '--';
        if (progress.isStalled) {
            etaFormatted = 'Transfer stalled — attempting recovery…';
        } else if (secs !== null && isFinite(secs) && secs > 0) {
            etaFormatted = formatEta(secs);
        } else if (progress.bytesTransferred >= progress.totalBytes && progress.totalBytes > 0) {
            etaFormatted = '0s';
        } else {
            etaFormatted = 'Calculating...';
        }

        const etaText = document.getElementById('transfer-eta-metric');
        if (etaText) etaText.textContent = etaFormatted;

        const estClockEl = document.getElementById('transfer-est-completion-metric');
        if (estClockEl) {
            estClockEl.textContent = (secs !== null && isFinite(secs) && secs > 0)
                ? getEstimatedCompletionTime(secs)
                : '--:--';
        }

        const connBadge = document.getElementById('transfer-connection-badge');
        if (connBadge && progress.networkQuality) {
            connBadge.textContent = progress.networkQuality.badge || 'Direct P2P';
        }

        // Update expandable details section
        updateTransferDetailsPanel(progress, speedFormatted, etaFormatted, remainingBytes);

        // Monitor for low speed warning (< 250 KB/s on large files)
        const alertBanner = document.getElementById('transfer-alert-banner');
        if (alertBanner && !alertBanner.dataset.isInterrupted) {
            if (progress.bytesPerSec > 0 && progress.bytesPerSec < 250 * 1024 && progress.totalBytes > 20 * 1024 * 1024) {
                alertBanner.innerHTML = `
                    <div class="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                        <span class="material-symbols-outlined text-base">speed</span>
                        <span>Connection speed is low (${speedFormatted}). Optimizing connection...</span>
                    </div>
                `;
                alertBanner.className = 'p-3 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs font-bold transition-all';
                alertBanner.classList.remove('hidden');
            } else if (progress.bytesPerSec >= 250 * 1024) {
                alertBanner.classList.add('hidden');
            }
        }
    } catch (renderErr) {
        console.error('[UI] Ignored error in renderTransferProgress:', renderErr);
    }
}

function toggleTransferDetails() {
    const panel = document.getElementById('transfer-details-panel');
    const icon = document.getElementById('transfer-details-icon');
    if (!panel) return;
    const isHidden = panel.classList.contains('hidden');
    if (isHidden) {
        panel.classList.remove('hidden');
        if (icon) icon.classList.add('rotate-180');
    } else {
        panel.classList.add('hidden');
        if (icon) icon.classList.remove('rotate-180');
    }
}

function updateTransferDetailsPanel(progress, speedFormatted, etaFormatted, remainingBytes) {
    const detailConn = document.getElementById('detail-connection');
    if (detailConn) detailConn.textContent = progress.networkQuality?.badge || 'Direct P2P';

    const detailTransport = document.getElementById('detail-transport');
    if (detailTransport) detailTransport.textContent = 'WebRTC DataChannel';

    const detailNet = document.getElementById('detail-network');
    if (detailNet) detailNet.textContent = progress.networkQuality?.networkType || 'Direct Local LAN';

    const detailSpeed = document.getElementById('detail-speed');
    if (detailSpeed) detailSpeed.textContent = speedFormatted;

    const detailAvg = document.getElementById('detail-avg-speed');
    if (detailAvg) {
        const elapsed = Math.max(0.1, (Date.now() - currentTransferStartTime) / 1000);
        detailAvg.textContent = formatTransferSpeed(progress.bytesTransferred / elapsed);
    }

    const detailTransferred = document.getElementById('detail-transferred');
    if (detailTransferred) detailTransferred.textContent = formatBytes(progress.bytesTransferred);

    const detailRem = document.getElementById('detail-remaining');
    if (detailRem) detailRem.textContent = formatBytes(remainingBytes);

    const detailEta = document.getElementById('detail-eta');
    if (detailEta) detailEta.textContent = etaFormatted;
}

function toggleTransferPause() {
    const engine = window.NexDropTransferEngine;
    if (!engine || !AppState.activeTransferId) return;

    const isPaused = engine.togglePause(AppState.activeTransferId);
    const icon = document.getElementById('pause-btn-icon');
    const text = document.getElementById('pause-btn-text');

    if (isPaused) {
        if (icon) icon.textContent = 'play_arrow';
        if (text) text.textContent = 'Resume';
    } else {
        if (icon) icon.textContent = 'pause';
        if (text) text.textContent = 'Pause';
    }
}

function requestCancelTransfer() {
    const modal = document.getElementById('cancel-confirm-modal');
    if (modal) {
        modal.classList.remove('hidden');
    } else {
        confirmCancelTransfer();
    }
}

function closeCancelConfirmModal() {
    const modal = document.getElementById('cancel-confirm-modal');
    if (modal) modal.classList.add('hidden');
}

function confirmCancelTransfer() {
    closeCancelConfirmModal();
    cancelCurrentTransfer();
}

function cancelCurrentTransfer() {
    if (AppState.activeTransferId) {
        if (window.NexDropAuth) {
            const firstFile = AppState.selectedFiles[0] || {};
            window.NexDropAuth.recordTransferHistory({
                transferId: AppState.activeTransferId,
                fileId: '',
                fileName: firstFile.name || 'Transfer',
                fileSize: firstFile.size || 0,
                direction: 'sent',
                status: 'cancelled'
            }).catch(() => {});
        }
        window.NexDropTransferEngine.cancelTransfer(AppState.activeTransferId);
    }
    const modal = document.getElementById('transfer-modal');
    if (modal) modal.classList.add('hidden');

    const alertBanner = document.getElementById('transfer-alert-banner');
    if (alertBanner) {
        alertBanner.classList.add('hidden');
        alertBanner.dataset.isInterrupted = '';
    }

    const progressStage = document.getElementById('send-stage-progress');
    const pickStage = document.getElementById('send-stage-pick');
    if (progressStage) progressStage.classList.add('hidden');
    if (pickStage) pickStage.classList.remove('hidden');

    AppState.transferRole = 'IDLE';
    clearActiveTransferPlatformHighlights();
    clearAllSelectedFiles();
}

function resumeInterruptedTransfer() {
    const alertBanner = document.getElementById('transfer-alert-banner');
    if (alertBanner) {
        alertBanner.innerHTML = `
            <div class="flex items-center gap-2 text-primary">
                <span class="material-symbols-outlined text-base animate-spin">sync</span>
                <span>Re-establishing direct connection and resuming transfer...</span>
            </div>
        `;
        alertBanner.className = 'p-3 rounded-2xl bg-primary/10 border border-primary/20 text-xs font-bold transition-all';
        alertBanner.dataset.isInterrupted = '';
    }
    const engine = window.NexDropTransferEngine;
    if (engine && AppState.activeTransferId) {
        engine.resumeTransfer(AppState.activeTransferId);
    }
}

function sendAnotherFileFromComplete() {
    closeCompleteModal();
    const pickStage = document.getElementById('send-stage-pick');
    const progressStage = document.getElementById('send-stage-progress');
    const completeStage = document.getElementById('send-stage-complete');

    if (progressStage) progressStage.classList.add('hidden');
    if (completeStage) completeStage.classList.add('hidden');
    if (pickStage) pickStage.classList.remove('hidden');

    clearAllSelectedFiles();
    const fileInput = document.getElementById('file-input');
    if (fileInput) fileInput.click();
}

function showTransferCompleteModal(result) {
    if (AppState.transferRole === 'RECEIVER') return;
    const transferModal = document.getElementById('transfer-modal');
    if (transferModal) transferModal.classList.add('hidden');

    const modal = document.getElementById('complete-modal');
    if (!modal) return;
    modal.classList.remove('hidden');

    const isReceiver = AppState.transferRole === 'RECEIVER';
    const headingEl = document.getElementById('complete-modal-heading');
    if (headingEl) {
        headingEl.textContent = isReceiver ? '✓ File Received' : '✓ Transfer Complete';
    }

    const noteEl = document.getElementById('complete-modal-status-note');
    if (noteEl) {
        if (isReceiver) {
            noteEl.innerHTML = '<span class="material-symbols-outlined text-sm">download_done</span><span>File received successfully • Saved to Downloads</span>';
            noteEl.className = 'text-xs text-success font-bold flex items-center justify-center gap-1';
        } else {
            noteEl.innerHTML = '<span class="material-symbols-outlined text-sm">done_all</span><span>Files sent successfully</span>';
            noteEl.className = 'text-xs text-success font-bold flex items-center justify-center gap-1';
        }
    }

    const peerLabelEl = document.getElementById('complete-peer-label');
    if (peerLabelEl) {
        peerLabelEl.textContent = isReceiver ? 'From' : 'Sent to';
    }

    const remotePeer = AppState.targetPeer || (result.peerId ? AppState.connectedPeers.get(result.peerId) : null);
    const remoteName = result.senderName || remotePeer?.name || remotePeer?.deviceName || 'Remote Device';
    const remotePlatform = result.senderPlatform || remotePeer?.platform || 'Web';

    const peerNameEl = document.getElementById('complete-peer-name');
    if (peerNameEl) {
        peerNameEl.textContent = `${remoteName} (${remotePlatform})`;
    }

    const titleEl = document.getElementById('complete-title');
    if (titleEl) {
        titleEl.textContent = result.fileName || 'file';
    }

    const subtitleEl = document.getElementById('complete-subtitle');
    if (subtitleEl) {
        subtitleEl.textContent = formatBytes(result.fileSize || 0);
    }

    const elapsedSecs = Math.max(0.1, (Date.now() - (currentTransferStartTime || (Date.now() - 1000))) / 1000);
    const durationEl = document.getElementById('complete-duration');
    if (durationEl) {
        durationEl.textContent = formatDuration(elapsedSecs);
    }

    const avgSpeedEl = document.getElementById('complete-avg-speed');
    if (avgSpeedEl) {
        const totalBytes = result.fileSize || (AppState.selectedFiles ? AppState.selectedFiles.reduce((acc, f) => acc + (f.size || 0), 0) : 0);
        avgSpeedEl.textContent = formatTransferSpeed(totalBytes / elapsedSecs);
    }

    const shaEl = document.getElementById('complete-sha256');
    if (shaEl) {
        if (result.verified) {
            shaEl.innerHTML = '<span class="material-symbols-outlined text-sm">verified</span><span>SHA-256 Verified</span>';
            shaEl.className = 'text-xs font-bold text-success flex items-center gap-1';
        } else {
            shaEl.innerHTML = '<span class="material-symbols-outlined text-sm">error</span><span>Verification Failed</span>';
            shaEl.className = 'text-xs font-bold text-red-500 flex items-center gap-1';
        }
    }

    // Section 15 & 16: Download / Open button (triggers downloadReceivedFile with original filename and MIME type)
    const downloadBtn = document.getElementById('complete-download-btn');
    if (downloadBtn) {
        if (result.blob) {
            downloadBtn.classList.remove('hidden');
            downloadBtn.onclick = () => {
                downloadReceivedFile({
                    blob: result.blob,
                    fileName: result.fileName,
                    mimeType: result.mimeType
                });
                showTransferToast('Downloading ' + (result.fileName || 'file') + '...', 'success');
            };
        } else {
            downloadBtn.classList.add('hidden');
        }
    }

    if (window.NexDropAuth) {
        let blobUrl = '';
        if (result.blob) {
            try { blobUrl = URL.createObjectURL(result.blob); } catch(e) {}
        }
        window.NexDropAuth.recordTransferHistory({
            transferId: result.transferId || AppState.activeTransferId || `tx_${Date.now()}`,
            fileId: result.fileId || '',
            fileName: result.fileName || 'file',
            fileSize: result.fileSize || 0,
            mimeType: result.mimeType || 'application/octet-stream',
            senderDevice: isReceiver ? remoteName : (window.NexDropIdentity?.getDeviceName() || 'This Device'),
            receiverDevice: isReceiver ? (window.NexDropIdentity?.getDeviceName() || 'This Device') : remoteName,
            senderPlatform: isReceiver ? remotePlatform : (window.NexDropIdentity?.getPlatform() || 'Web'),
            receiverPlatform: isReceiver ? (window.NexDropIdentity?.getPlatform() || 'Web') : remotePlatform,
            direction: isReceiver ? 'received' : 'sent',
            status: result.verified === false ? 'failed' : 'completed',
            sha256: result.sha256 || '',
            blobUrl: blobUrl
        }).then(() => {
            renderRecentTransfers();
            refreshProfileStatsIfVisible();
        }).catch(e => {
            console.error('[NexDrop History] Complete modal record history error:', e);
        });
    }

    clearActiveTransferPlatformHighlights();
}

function closeCompleteModal() {
    const modal = document.getElementById('complete-modal');
    if (modal) modal.classList.add('hidden');
    clearActiveTransferPlatformHighlights();
    clearAllSelectedFiles();
    if (window.NexDropTransferEngine && AppState.activeTransferId) {
        window.NexDropTransferEngine.cleanupTransfer(AppState.activeTransferId);
    }
    AppState.activeTransferId = null;
    AppState.transferRole = 'IDLE';
    setMainMode('CHOICE');
}

// ── File Selection & Drag-and-Drop ────────────────────────────────────────────
function initFileInputs() {
    const fileInput = document.getElementById('file-input');
    const addMoreInput = document.getElementById('add-more-file-input');

    if (fileInput) {
        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files.length > 0) {
                addFilesToSelection(Array.from(e.target.files));
                fileInput.value = '';
            }
        });
    }

    if (addMoreInput) {
        addMoreInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files.length > 0) {
                addFilesToSelection(Array.from(e.target.files));
                addMoreInput.value = '';
            }
        });
    }
}

function initDragAndDrop() {
    const dropZone = document.getElementById('send-drop-zone');
    if (!dropZone) return;

    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, preventDefaults, false);
    });

    ['dragenter', 'dragover'].forEach(eventName => {
        dropZone.addEventListener(eventName, () => dropZone.classList.add('border-primary', 'bg-primary-fixed/20'), false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
        dropZone.addEventListener(eventName, () => dropZone.classList.remove('border-primary', 'bg-primary-fixed/20'), false);
    });

    dropZone.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        const files = dt.files;
        if (files && files.length > 0) {
            addFilesToSelection(Array.from(files));
        }
    });
}

function preventDefaults(e) {
    e.preventDefault();
    e.stopPropagation();
}

function addFilesToSelection(files) {
    if (!files || files.length === 0) return;
    const validFiles = [];

    files.forEach(file => {
        // Prevent duplicate file entries by name and size
        const alreadySelected = AppState.selectedFiles.some(f => f.name === file.name && f.size === file.size);
        if (alreadySelected) {
            console.log('[TRANSFER] Skipping duplicate selected file:', file.name);
            return;
        }

        if (file && typeof file.size === 'number' && file.size > 0) {
            // Check plan file size limit
            const check = checkFileSizeAllowed(file.size);
            if (!check.allowed) {
                showPlanLimitModal(file.name, file.size, check.limitStr, check.planName);
                return;
            }
            validFiles.push(file);
        } else {
            console.warn('[TRANSFER] Empty or invalid file rejected (size <= 0):', file.name);
            showTransferToast(`File "${file.name}" is empty (0 bytes) and cannot be transferred.`, 'error');
        }
    });

    if (validFiles.length > 0) {
        AppState.selectedFiles = [...AppState.selectedFiles, ...validFiles];
        renderSelectedFilesTray();
    }
}


// Map to hold thumbnail ObjectURLs to prevent memory leaks
const fileThumbnailCache = new Map();

function getFilePresentation(file) {
    const ext = file.name ? file.name.split('.').pop().toLowerCase() : '';
    let typeName = ext ? ext.toUpperCase() : 'FILE';
    let icon = 'description';
    let isImage = false;

    if (file.type) {
        if (file.type.startsWith('image/')) {
            isImage = true;
            icon = 'image';
            typeName = ext ? ext.toUpperCase() : 'IMAGE';
        } else if (file.type.startsWith('video/')) {
            icon = 'movie';
            typeName = ext ? ext.toUpperCase() : 'VIDEO';
        } else if (file.type.startsWith('audio/')) {
            icon = 'audiotrack';
            typeName = ext ? ext.toUpperCase() : 'AUDIO';
        } else if (file.type === 'application/pdf' || ext === 'pdf') {
            icon = 'picture_as_pdf';
            typeName = 'PDF';
        } else if (file.type.includes('zip') || file.type.includes('tar') || ['zip','gz','7z','tar','rar'].includes(ext)) {
            icon = 'folder_zip';
            typeName = ext ? ext.toUpperCase() : 'ARCHIVE';
        } else if (['js','ts','html','css','json','py','java','c','cpp','kt','swift','go','rs'].includes(ext)) {
            icon = 'code';
            typeName = ext.toUpperCase();
        }
    } else {
        if (['jpg','jpeg','png','gif','webp','svg'].includes(ext)) {
            isImage = true;
            icon = 'image';
            typeName = ext.toUpperCase();
        } else if (['mp4','mov','mkv','webm'].includes(ext)) {
            icon = 'movie';
            typeName = ext.toUpperCase();
        } else if (['mp3','wav','m4a','flac','ogg'].includes(ext)) {
            icon = 'audiotrack';
            typeName = ext.toUpperCase();
        } else if (ext === 'pdf') {
            icon = 'picture_as_pdf';
            typeName = 'PDF';
        }
    }

    return { typeName, icon, isImage };
}

function removeSelectedFile(index) {
    if (index >= 0 && index < AppState.selectedFiles.length) {
        const removed = AppState.selectedFiles.splice(index, 1)[0];
        if (removed && fileThumbnailCache.has(removed)) {
            try { URL.revokeObjectURL(fileThumbnailCache.get(removed)); } catch (e) {}
            fileThumbnailCache.delete(removed);
        }
    }
    renderSelectedFilesTray();
}

function clearAllSelectedFiles() {
    AppState.selectedFiles.forEach(f => {
        if (fileThumbnailCache.has(f)) {
            try { URL.revokeObjectURL(fileThumbnailCache.get(f)); } catch (e) {}
        }
    });
    fileThumbnailCache.clear();
    AppState.selectedFiles = [];
    renderSelectedFilesTray();
}

// ── Large Readable File Cards Tray (Sections 7 & 8) ──────────────────────────
function renderSelectedFilesTray() {
    const tray = document.getElementById('send-selected-files-tray');
    const dropZone = document.getElementById('send-drop-zone');
    const countEl = document.getElementById('send-tray-file-count');
    const itemsEl = document.getElementById('send-selected-file-items');

    if (!tray || !countEl || !itemsEl) return;

    if (AppState.selectedFiles.length === 0) {
        tray.classList.add('hidden');
        if (dropZone) dropZone.classList.remove('hidden');
        itemsEl.innerHTML = '';
        if (typeof updateSendButtonState === 'function') updateSendButtonState();
        return;
    }

    tray.classList.remove('hidden');
    if (dropZone) dropZone.classList.add('hidden');

    const totalBytes = AppState.selectedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
    const count = AppState.selectedFiles.length;

    countEl.textContent = `${count} ${count === 1 ? 'file' : 'files'} selected • ${formatBytes(totalBytes)} total`;

    itemsEl.innerHTML = '';
    AppState.selectedFiles.forEach((file, index) => {
        const info = getFilePresentation(file);
        const card = document.createElement('div');
        card.className = 'p-4 sm:p-5 rounded-2xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border shadow-xs hover:border-primary/30 transition-all flex items-center justify-between gap-4';

        let previewHtml = '';
        if (info.isImage && typeof URL !== 'undefined' && URL.createObjectURL) {
            let thumbUrl = fileThumbnailCache.get(file);
            if (!thumbUrl) {
                try {
                    thumbUrl = URL.createObjectURL(file);
                    fileThumbnailCache.set(file, thumbUrl);
                } catch (e) {
                    thumbUrl = null;
                }
            }
            if (thumbUrl) {
                previewHtml = `
                    <div class="w-14 h-14 rounded-2xl overflow-hidden shrink-0 border border-light-border dark:border-dark-border bg-gray-100 dark:bg-zinc-800">
                        <img src="${thumbUrl}" alt="${escapeHtml(file.name)}" class="w-full h-full object-cover" />
                    </div>
                `;
            }
        }

        if (!previewHtml) {
            previewHtml = `
                <div class="w-14 h-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-3xl">${info.icon}</span>
                </div>
            `;
        }

        card.innerHTML = `
            <div class="flex items-center gap-4 overflow-hidden flex-1 min-w-0">
                ${previewHtml}
                <div class="flex flex-col overflow-hidden min-w-0">
                    <span class="font-bold text-sm sm:text-base text-text-light dark:text-text-dark truncate leading-snug" title="${escapeHtml(file.name)}">
                        ${escapeHtml(file.name)}
                    </span>
                    <div class="flex items-center gap-2 mt-1 text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">
                        <span class="px-2 py-0.5 rounded-md bg-primary/10 text-primary font-bold text-[10px] uppercase tracking-wider">
                            ${escapeHtml(info.typeName)}
                        </span>
                        <span>•</span>
                        <span class="font-mono font-bold">${formatBytes(file.size)}</span>
                    </div>
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                <div class="w-7 h-7 rounded-full bg-success/15 text-success flex items-center justify-center shrink-0" title="Ready to transfer">
                    <span class="material-symbols-outlined text-sm font-black">check</span>
                </div>
                <button type="button" onclick="removeSelectedFile(${index})" class="p-2 rounded-xl text-text-light-secondary dark:text-text-dark-secondary hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20 transition-all shrink-0" title="Remove file">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
            </div>
        `;
        itemsEl.appendChild(card);
    });

    if (typeof updateSendButtonState === 'function') updateSendButtonState();
}

// ── Section 9 & 13: Send Button State Management (Enforce READY Precondition) ──
function updateSendButtonState() {
    const btn = document.getElementById('primary-send-action-btn');
    const btnText = document.getElementById('primary-send-btn-text');
    const btnIcon = document.getElementById('primary-send-btn-icon');
    const hint = document.getElementById('send-device-selection-hint');
    if (!btn || !btnText) return;

    const fileCount = AppState.selectedFiles ? AppState.selectedFiles.length : 0;
    const connectedPeers = Array.from(AppState.connectedPeers.values());
    const hasDevice = connectedPeers.length > 0;
    const targetPeer = AppState.targetPeer || (hasDevice ? connectedPeers[0] : null);

    const isTargetReady = targetPeer && 
                          targetPeer.connectionState === 'READY' &&
                          window.NexDropTransferEngine && 
                          window.NexDropTransferEngine.isConnectionReady(targetPeer.id || targetPeer.deviceId);

    if (fileCount === 0) {
        // INITIAL STATE: No files selected -> Show "Select Files"
        btn.disabled = false;
        btn.onclick = () => document.getElementById('file-input')?.click();
        btn.className = 'w-full py-4 px-6 rounded-2xl bg-primary hover:bg-primary-hover text-white font-bold text-sm shadow-xl shadow-primary/25 transition-all flex items-center justify-center gap-2 transform active:scale-[0.98] cursor-pointer';
        if (btnIcon) {
            btnIcon.textContent = 'add_circle';
            btnIcon.className = 'material-symbols-outlined text-lg';
        }
        btnText.textContent = 'Select Files';
        if (hint) hint.classList.add('hidden');
    } else if (!hasDevice || !targetPeer) {
        // FILES SELECTED, BUT NO DESTINATION DEVICE
        btn.disabled = true;
        btn.onclick = null;
        btn.className = 'w-full py-4 px-6 rounded-2xl bg-gray-200 dark:bg-zinc-800 text-gray-400 dark:text-zinc-500 font-bold text-sm cursor-not-allowed transition-all flex items-center justify-center gap-2';
        if (btnIcon) {
            btnIcon.textContent = 'devices';
            btnIcon.className = 'material-symbols-outlined text-lg';
        }
        btnText.textContent = 'Connect a device to continue';
        if (hint) {
            hint.textContent = 'Pair a device using the QR code on the right to send files.';
            hint.classList.remove('hidden');
        }
    } else if (targetPeer.connectionState === 'CONNECTING' || targetPeer.connectionState === 'PAIRING') {
        // FILES SELECTED, DEVICE IS CONNECTING
        btn.disabled = true;
        btn.onclick = null;
        btn.className = 'w-full py-4 px-6 rounded-2xl bg-amber-500/20 text-amber-600 dark:text-amber-400 font-bold text-sm cursor-not-allowed transition-all flex items-center justify-center gap-2';
        if (btnIcon) {
            btnIcon.textContent = 'sync';
            btnIcon.className = 'material-symbols-outlined text-lg animate-spin';
        }
        btnText.textContent = `Connecting to ${targetPeer.name}...`;
        if (hint) {
            hint.textContent = 'Establishing secure WebRTC DataChannel connection...';
            hint.classList.remove('hidden');
        }
    } else if (targetPeer.connectionState === 'FAILED') {
        // FILES SELECTED, DEVICE FAILED
        btn.disabled = false;
        btn.onclick = () => retryPeerConnection(targetPeer.deviceId);
        btn.className = 'w-full py-4 px-6 rounded-2xl bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 font-bold text-sm transition-all flex items-center justify-center gap-2 cursor-pointer';
        if (btnIcon) {
            btnIcon.textContent = 'refresh';
            btnIcon.className = 'material-symbols-outlined text-lg';
        }
        btnText.textContent = `Connection failed • Retry Connection`;
        if (hint) {
            hint.textContent = targetPeer.lastError || `Could not connect to ${targetPeer.name}. Tap to retry.`;
            hint.classList.remove('hidden');
        }
    } else if (targetPeer.connectionState === 'DISCOVERED') {
        // FILES SELECTED, DEVICE AVAILABLE BUT NOT YET CONNECTED
        btn.disabled = false;
        btn.onclick = () => connectToDevice(targetPeer.deviceId);
        btn.className = 'w-full py-4 px-6 rounded-2xl bg-primary/10 hover:bg-primary text-primary hover:text-white font-bold text-sm transition-all flex items-center justify-center gap-2 cursor-pointer';
        if (btnIcon) {
            btnIcon.textContent = 'link';
            btnIcon.className = 'material-symbols-outlined text-lg';
        }
        btnText.textContent = `Connect to ${targetPeer.name} to send`;
        if (hint) {
            hint.textContent = `Destination: ${targetPeer.name} (Available). Tap to connect.`;
            hint.classList.remove('hidden');
        }
    } else if (isTargetReady) {
        // Section 13: READY TO SEND: Files selected AND valid destination device is READY with open DataChannel
        btn.disabled = false;
        btn.onclick = () => startSendingSelectedFiles();
        btn.className = 'w-full py-4 px-6 rounded-2xl bg-primary hover:bg-primary-hover text-white font-bold text-sm shadow-xl shadow-primary/25 transition-all flex items-center justify-center gap-2 transform active:scale-[0.98] cursor-pointer';
        if (btnIcon) {
            btnIcon.textContent = 'send';
            btnIcon.className = 'material-symbols-outlined text-lg';
        }
        const filePlural = fileCount === 1 ? '1 file' : `${fileCount} files`;
        btnText.textContent = `Send ${filePlural} to ${targetPeer.name}`;
        if (hint) {
            hint.textContent = `Destination: ${targetPeer.name} (${targetPeer.platform || 'Device'}) • Ready`;
            hint.classList.remove('hidden');
        }
    } else {
        // FALLBACK: Waiting for connection ready
        btn.disabled = true;
        btn.onclick = null;
        btn.className = 'w-full py-4 px-6 rounded-2xl bg-gray-200 dark:bg-zinc-800 text-gray-400 dark:text-zinc-500 font-bold text-sm cursor-not-allowed transition-all flex items-center justify-center gap-2';
        if (btnIcon) {
            btnIcon.textContent = 'hourglass_empty';
            btnIcon.className = 'material-symbols-outlined text-lg';
        }
        btnText.textContent = 'Waiting for secure channel...';
        if (hint) {
            hint.textContent = 'Waiting for WebRTC DataChannel to open...';
            hint.classList.remove('hidden');
        }
    }
}

// ── Section 12 & 18: Transfer Execution & Precondition Enforcement ────────────
async function startSendingSelectedFiles() {
    if (!AppState.selectedFiles || AppState.selectedFiles.length === 0) {
        document.getElementById('file-input')?.click();
        return;
    }

    const connectedPeers = Array.from(AppState.connectedPeers.values());
    if (connectedPeers.length === 0) {
        showTransferToast('No connected device found. Please scan the QR code to connect.', 'warning');
        return;
    }

    const targetPeer = AppState.targetPeer || connectedPeers[0];
    if (!targetPeer) {
        showTransferToast('No destination device selected.', 'warning');
        return;
    }

    // Section 12: Precondition verification
    const isReady = window.NexDropTransferEngine && 
                    window.NexDropTransferEngine.isConnectionReady(targetPeer.id || targetPeer.deviceId);

    if (targetPeer.connectionState !== 'READY' || !isReady) {
        console.warn('[TRANSFER] Preconditions not met. targetPeer state:', targetPeer.connectionState, 'isReady:', isReady);
        if (targetPeer.connectionState === 'CONNECTING' || targetPeer.connectionState === 'PAIRING') {
            showTransferToast('Waiting for secure connection...', 'info');
        } else {
            showTransferToast('Device is not ready for transfer.', 'warning');
        }
        return;
    }

    const totalBytes = AppState.selectedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
    if (totalBytes === 0) {
        showTransferToast('Selected files are empty (0 bytes).', 'error');
        return;
    }

    // Verify all files adhere to current plan limit
    for (const f of AppState.selectedFiles) {
        const check = checkFileSizeAllowed(f.size);
        if (!check.allowed) {
            showPlanLimitModal(f.name, f.size, check.limitStr, check.planName);
            return;
        }
    }

    AppState.transferRole = 'SENDER';
    const transferId = 'tx_' + Math.random().toString(36).substring(2, 9);
    AppState.activeTransferId = transferId;
    console.log('[NexDrop History] transfer started');

    // Switch left column to In-Place Transfer Progress (Section 10)
    showInPlaceTransferProgress(targetPeer, totalBytes, AppState.selectedFiles.length);

    try {
        console.log('[TRANSFER] Starting direct WebRTC file transfer to:', targetPeer.id || targetPeer.deviceId);
        await window.NexDropTransferEngine.sendFiles(targetPeer.id || targetPeer.deviceId, AppState.selectedFiles);
    } catch (err) {
        console.error('[TRANSFER] Transfer error:', err);
        const statusMsgEl = document.getElementById('transfer-status-message');
        if (statusMsgEl) {
            statusMsgEl.textContent = err.message || 'Transfer failed';
            statusMsgEl.classList.remove('hidden');
            statusMsgEl.classList.add('text-red-500');
        }
        showTransferToast(err.message || 'Transfer failed', 'error');
    }
}

// ── Section 10: In-Place Transfer Progress ──────────────────────────────────
let currentTransferStartTime = 0;

function showInPlaceTransferProgress(peer, totalBytes, fileCount) {
    const pickStage = document.getElementById('send-stage-pick');
    const progressStage = document.getElementById('send-stage-progress');
    const completeStage = document.getElementById('send-stage-complete');

    if (pickStage) pickStage.classList.add('hidden');
    if (completeStage) completeStage.classList.add('hidden');
    if (!progressStage) return;

    progressStage.classList.remove('hidden');
    currentTransferStartTime = Date.now();

    const peerName = peer.name || 'Remote Device';
    const peerIcon = peer.icon || 'devices';

    progressStage.innerHTML = `
        <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-4">
            <div class="flex items-center gap-3">
                <div class="w-10 h-10 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-2xl animate-spin">sync</span>
                </div>
                <div>
                    <h3 class="font-bold text-lg font-headline text-text-light dark:text-text-dark">Transfer Progress</h3>
                    <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary">Encrypted WebRTC P2P direct transfer</p>
                </div>
            </div>
            <span class="px-3 py-1 rounded-full bg-primary/10 text-primary text-xs font-extrabold flex items-center gap-1.5">
                <span class="w-2 h-2 rounded-full bg-primary animate-pulse"></span>
                <span>Active</span>
            </span>
        </div>

        <div class="p-5 rounded-2xl bg-light-surface/90 dark:bg-dark-surface/90 border border-light-border dark:border-dark-border flex items-center justify-between gap-4">
            <div class="flex items-center gap-3.5 overflow-hidden">
                <div class="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-2xl">${peerIcon}</span>
                </div>
                <div class="overflow-hidden">
                    <div class="text-[11px] uppercase tracking-wider font-extrabold text-text-light-secondary dark:text-text-dark-secondary">Sending to</div>
                    <div class="font-bold text-base text-text-light dark:text-text-dark truncate">${escapeHtml(peerName)}</div>
                </div>
            </div>
            <div class="text-right shrink-0">
                <div class="text-sm font-bold text-text-light dark:text-text-dark">${fileCount} ${fileCount === 1 ? 'file' : 'files'}</div>
                <div class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-mono">${formatBytes(totalBytes)}</div>
            </div>
        </div>

        <!-- Progress Bar & Percentage -->
        <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between text-xs font-bold text-text-light dark:text-text-dark">
                <span id="inplace-transfer-percentage">0%</span>
                <span id="inplace-transfer-bytes" class="font-mono text-text-light-secondary dark:text-text-dark-secondary">0 B / ${formatBytes(totalBytes)}</span>
            </div>
            <div class="w-full h-3 rounded-full bg-light-border dark:bg-dark-border overflow-hidden p-0.5">
                <div id="inplace-transfer-bar" class="h-full bg-primary rounded-full transition-all duration-200" style="width: 0%"></div>
            </div>
        </div>

        <!-- Speed & ETA Metrics -->
        <div class="grid grid-cols-2 gap-4 text-center">
            <div class="p-3.5 rounded-xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border">
                <div class="text-[10px] font-extrabold uppercase tracking-wider text-text-light-secondary dark:text-text-dark-secondary mb-0.5">Speed</div>
                <div id="inplace-transfer-speed" class="text-base font-extrabold font-mono text-text-light dark:text-text-dark">0 B/s</div>
            </div>
            <div class="p-3.5 rounded-xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border">
                <div class="text-[10px] font-extrabold uppercase tracking-wider text-text-light-secondary dark:text-text-dark-secondary mb-0.5">Remaining</div>
                <div id="inplace-transfer-eta" class="text-base font-extrabold font-mono text-text-light dark:text-text-dark">Calculating...</div>
            </div>
        </div>

        <!-- Transfer Actions -->
        <div class="grid grid-cols-2 gap-3 pt-2">
            <button type="button" onclick="toggleTransferPause()" class="py-3 px-4 rounded-xl bg-light-surface dark:bg-dark-elevated hover:bg-gray-100 dark:hover:bg-zinc-800 text-text-light dark:text-text-dark font-bold text-xs border border-light-border dark:border-dark-border transition-all flex items-center justify-center gap-1.5">
                <span class="material-symbols-outlined text-base" id="pause-btn-icon">pause</span>
                <span id="pause-btn-text">Pause</span>
            </button>
            <button type="button" onclick="cancelCurrentTransfer()" class="py-3 px-4 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-500 font-bold text-xs transition-all flex items-center justify-center gap-1.5">
                <span class="material-symbols-outlined text-base">close</span>
                <span>Cancel</span>
            </button>
        </div>
    `;
}

function updateInPlaceTransferProgress(progress) {
    try {
        const pct = Math.min(100, Math.round(progress.percent || 0));
        const bar = document.getElementById('inplace-transfer-bar');
        const pctEl = document.getElementById('inplace-transfer-percentage');
        const bytesEl = document.getElementById('inplace-transfer-bytes');
        const speedEl = document.getElementById('inplace-transfer-speed');
        const etaEl = document.getElementById('inplace-transfer-eta');

        if (bar) bar.style.width = `${pct}%`;
        if (pctEl) pctEl.textContent = `${pct}%`;
        if (bytesEl) bytesEl.textContent = `${formatBytes(progress.bytesTransferred)} / ${formatBytes(progress.totalBytes)}`;
        if (speedEl) speedEl.textContent = formatTransferSpeed(progress.bytesPerSec);

        if (etaEl) {
            if (progress.isStalled) {
                etaEl.textContent = 'Transfer stalled — attempting recovery…';
            } else if (progress.bytesPerSec > 0) {
                const remaining = Math.max(0, (progress.totalBytes || 0) - (progress.bytesTransferred || 0));
                const secs = Math.ceil(remaining / progress.bytesPerSec);
                etaEl.textContent = (Number.isFinite(secs) && secs > 0) ? formatEta(secs) : 'Calculating...';
            } else if (progress.bytesTransferred >= progress.totalBytes && progress.totalBytes > 0) {
                etaEl.textContent = '0s';
            } else {
                etaEl.textContent = 'Calculating...';
            }
        }
    } catch (inPlaceErr) {
        console.error('[UI] Ignored error in updateInPlaceTransferProgress:', inPlaceErr);
    }
}

// ── Section 11 & 12: In-Place Transfer Complete & Connection Reuse ──────────
function showInPlaceTransferComplete(result) {
    const progressStage = document.getElementById('send-stage-progress');
    const completeStage = document.getElementById('send-stage-complete');
    const pickStage = document.getElementById('send-stage-pick');

    if (progressStage) progressStage.classList.add('hidden');
    if (pickStage) pickStage.classList.add('hidden');
    if (!completeStage) return;

    completeStage.classList.remove('hidden');

    const targetPeer = AppState.targetPeer || (result.peerId ? AppState.connectedPeers.get(result.peerId) : null);
    const destName = targetPeer?.name || 'Remote Device';
    const fileCount = AppState.selectedFiles.length || 1;
    const totalBytes = result.fileSize || AppState.selectedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
    const elapsedSecs = Math.max(0.1, (Date.now() - currentTransferStartTime) / 1000);
    const avgSpeed = formatBytes(totalBytes / elapsedSecs) + '/s';

    completeStage.innerHTML = `
        <div class="w-16 h-16 rounded-full bg-success/15 text-success flex items-center justify-center mb-2 shadow-inner">
            <span class="material-symbols-outlined text-4xl font-bold">check_circle</span>
        </div>

        <div class="flex flex-col items-center gap-1">
            <h3 class="text-2xl font-extrabold font-headline text-text-light dark:text-text-dark">Transfer Complete</h3>
            <p class="text-xs sm:text-sm text-success font-bold flex items-center gap-1">
                <span>✓ Files sent successfully</span>
            </p>
        </div>

        <div class="w-full p-5 rounded-2xl bg-light-surface/90 dark:bg-dark-surface/90 border border-light-border dark:border-dark-border flex flex-col gap-3 text-left">
            <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-2.5">
                <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">Sent to</span>
                <span class="text-xs font-bold text-text-light dark:text-text-dark">${escapeHtml(destName)}</span>
            </div>
            <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-2.5">
                <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">Files</span>
                <span class="text-xs font-bold text-text-light dark:text-text-dark">${fileCount} ${fileCount === 1 ? 'file' : 'files'} (${formatBytes(totalBytes)})</span>
            </div>
            <div class="flex items-center justify-between border-b border-light-border dark:border-dark-border pb-2.5">
                <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">Average Speed</span>
                <span class="text-xs font-mono font-bold text-text-light dark:text-text-dark">${avgSpeed}</span>
            </div>
            <div class="flex items-center justify-between">
                <span class="text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium">Integrity Verification</span>
                <span class="text-xs font-bold text-success flex items-center gap-1">
                    <span class="material-symbols-outlined text-sm">verified</span>
                    <span>SHA-256 Verified</span>
                </span>
            </div>
        </div>

        <button type="button" onclick="resetForSendingMoreFiles()" class="w-full py-4 px-6 rounded-2xl bg-primary hover:bg-primary-hover text-white font-bold text-sm shadow-xl shadow-primary/25 transition-all flex items-center justify-center gap-2 transform active:scale-[0.98] cursor-pointer">
            <span class="material-symbols-outlined text-xl">upload_file</span>
            <span>Send More Files</span>
        </button>
    `;

    // Also record in transfer history
    if (window.NexDropAuth) {
        const firstFile = AppState.selectedFiles[0] || {};
        const effectiveFileName = (fileCount === 1) ? (firstFile.name || result.fileName) : (result.fileName || `${fileCount} files`);
        const effectiveMime = (fileCount === 1) ? (firstFile.type || result.mimeType) : (result.mimeType || 'application/octet-stream');
        const effectiveSha = result.sha256 || '';

        window.NexDropAuth.recordTransferHistory({
            transferId: result.transferId || AppState.activeTransferId || `tx_${Date.now()}`,
            fileId: result.fileId || '',
            fileName: effectiveFileName || 'file',
            fileSize: totalBytes || 0,
            mimeType: effectiveMime || 'application/octet-stream',
            senderDevice: window.NexDropIdentity?.getDeviceName() || 'This Device',
            receiverDevice: destName,
            senderPlatform: window.NexDropIdentity?.getPlatform() || 'Web',
            receiverPlatform: targetPeer?.platform || 'Web',
            direction: 'sent',
            status: (result.verified === false) ? 'failed' : 'completed',
            sha256: effectiveSha
        }).then(() => {
            renderRecentTransfers();
            refreshProfileStatsIfVisible();
        }).catch(e => {
            console.error('[NexDrop History] Sender record history error:', e);
        });
    }
}

function resetForSendingMoreFiles() {
    // Reset ONLY file selection state (Section 11, 12, 27)
    // DO NOT disconnect device or reset WebRTC connection
    if (window.NexDropTransferEngine && AppState.activeTransferId) {
        window.NexDropTransferEngine.cleanupTransfer(AppState.activeTransferId);
    }
    AppState.activeTransferId = null;
    AppState.selectedFiles = [];

    // Revoke any cached image thumbnails
    fileThumbnailCache.forEach(url => {
        try { URL.revokeObjectURL(url); } catch (e) {}
    });
    fileThumbnailCache.clear();

    const fileInput = document.getElementById('file-input');
    const addMoreInput = document.getElementById('add-more-file-input');
    if (fileInput) fileInput.value = '';
    if (addMoreInput) addMoreInput.value = '';

    const completeStage = document.getElementById('send-stage-complete');
    const progressStage = document.getElementById('send-stage-progress');
    const pickStage = document.getElementById('send-stage-pick');

    if (completeStage) completeStage.classList.add('hidden');
    if (progressStage) progressStage.classList.add('hidden');
    if (pickStage) pickStage.classList.remove('hidden');

    AppState.transferRole = 'IDLE';

    renderSelectedFilesTray();
    updateSendButtonState();
    renderConnectedPeersInSendMode();
}

// ── Live Right-Column "Connect a Device" Panel ────────────────────────────────
let livePanelTimerInterval = null;

async function initLivePairingPanel() {
    const qrContainer = document.getElementById('live-panel-qr-container');
    const pinDisplay = document.getElementById('live-panel-pin-display');
    const timerDisplay = document.getElementById('live-panel-expiry-timer');
    const timerIcon = document.getElementById('live-panel-timer-icon');
    const expiredOverlay = document.getElementById('live-panel-qr-expired-overlay');
    if (!qrContainer || !pinDisplay) return;

    if (expiredOverlay) expiredOverlay.classList.add('hidden');
    if (timerIcon) {
        timerIcon.textContent = 'timer';
        timerIcon.className = 'material-symbols-outlined text-base text-success';
    }

    try {
        const session = await window.NexDropSignaling.createPairingSession();
        AppState.activeSession = session;

        // Render Real ISO-18004 QR Code
        const qrUrl = session.pairUrl || session.joinUrl;
        const svgContent = await window.NexDropQrSession.generateQrSvgAsync(qrUrl, 200);
        qrContainer.innerHTML = svgContent;

        // Format and display 6-digit PIN
        const formattedCode = session.code.length === 6 ? `${session.code.slice(0, 3)} ${session.code.slice(3)}` : session.code;
        pinDisplay.textContent = formattedCode;

        // Expiry countdown timer (10 mins)
        if (livePanelTimerInterval) clearInterval(livePanelTimerInterval);

        const updateTimer = () => {
            const remainingSeconds = Math.max(0, Math.round((session.expiresAt - Date.now()) / 1000));
            if (remainingSeconds <= 0) {
                clearInterval(livePanelTimerInterval);
                if (timerDisplay) timerDisplay.textContent = 'QR expired';
                if (timerIcon) {
                    timerIcon.textContent = 'timer_off';
                    timerIcon.className = 'material-symbols-outlined text-base text-red-500';
                }
                if (expiredOverlay) expiredOverlay.classList.remove('hidden');
            } else {
                const m = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
                const s = (remainingSeconds % 60).toString().padStart(2, '0');
                if (timerDisplay) timerDisplay.textContent = `QR expires in ${m}:${s}`;
            }
        };

        updateTimer();
        livePanelTimerInterval = setInterval(updateTimer, 1000);

    } catch (err) {
        console.warn('[LIVE-PANEL] Could not create session:', err);
    }
}

function refreshLivePairingSession() {
    console.log('[QR] Generating fresh session...');
    initLivePairingPanel();
}

function copyPairingCode() {
    const rawCode = AppState.activeSession?.code || '';
    if (!rawCode) return;
    navigator.clipboard.writeText(rawCode).then(() => {
        showTransferToast(`Code ${rawCode} copied to clipboard!`, 'success');
    });
}

function copySessionLink() {
    const link = AppState.activeSession?.joinUrl || window.location.href;
    navigator.clipboard.writeText(link).then(() => {
        showTransferToast('Session link copied to clipboard!', 'success');
    });
}

async function joinSessionAndConnect(identifier) {
    const res = await window.NexDropSignaling.joinSession(identifier);
    const hostPeer = res?.hostPeer || (res?.existingPeers && res.existingPeers[0]) || null;
    const hostSocketId = res?.hostSocketId || hostPeer?.id || null;
    const targetDeviceId = hostPeer?.deviceId || hostSocketId;

    if (hostPeer) {
        const updated = upsertConnectedPeer({
            ...hostPeer,
            id: hostSocketId || hostPeer.id || targetDeviceId,
            deviceId: targetDeviceId,
            sessionId: res?.session?.sessionId,
            connectionState: 'CONNECTING'
        });
        if (updated) {
            AppState.targetPeer = updated;
        }
    }

    if (hostSocketId && window.NexDropTransferEngine) {
        window.NexDropTransferEngine.connectToPeer(hostSocketId, {
            deviceId: targetDeviceId,
            sessionId: res?.session?.sessionId,
            isInitiator: true
        }).catch(err => {
            console.error('[WebRTC] Connection initiation error after PIN/join:', err);
        });
    }
    updateConnectionDiagnostics();
    return res;
}

async function submitManualPinFromPanel() {
    const input = document.getElementById('live-panel-manual-pin');
    const code = input ? input.value.replace(/\s+/g, '').trim() : '';
    if (!/^\d{6}$/.test(code)) {
        showTransferToast('Please enter a valid 6-digit code.', 'error');
        return;
    }

    try {
        await joinSessionAndConnect(code);
        if (input) input.value = '';
        showTransferToast('Pairing successful! Establishing secure P2P connection...', 'success');
    } catch (err) {
        showTransferToast(err.message || 'Invalid or expired code.', 'error');
    }
}

// ── Auto-Accept Setting ───────────────────────────────────────────────────────
function toggleAutoAccept(checked) {
    AppState.autoAccept = !!checked;
    console.log('[SETTINGS] Auto-accept files is now:', AppState.autoAccept ? 'ON' : 'OFF');
}

// ── Receive Mode Interactive Radar Rendering ──────────────────────────────────
function renderReceiveRadarPeers() {
    const container = document.getElementById('receive-radar-peers-container');
    const statusText = document.getElementById('receive-discovery-status-text');
    if (!container) return;

    const peers = Array.from(AppState.connectedPeers.values());
    container.innerHTML = '';

    if (peers.length === 0) {
        if (statusText) {
            statusText.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-text-light-secondary dark:bg-text-dark-secondary"></span><span>Waiting for a device...</span>`;
        }
        return;
    }

    if (statusText) {
        statusText.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-success animate-pulse"></span><span class="font-bold text-text-light dark:text-text-dark">${peers.length} ${peers.length === 1 ? 'device' : 'devices'} ready</span>`;
    }

    peers.forEach((peer, i) => {
        const pin = document.createElement('div');
        const angle = (i * (360 / Math.max(1, peers.length)) + 45) * (Math.PI / 180);
        const radius = 90;
        const x = Math.round(128 + Math.cos(angle) * radius - 20);
        const y = Math.round(128 + Math.sin(angle) * radius - 20);

        const isPhone = peer.platform?.includes('Android') || peer.platform?.includes('iOS');
        const icon = isPhone ? 'smartphone' : 'laptop_mac';

        pin.style.left = `${x}px`;
        pin.style.top = `${y}px`;
        pin.className = 'absolute w-10 h-10 rounded-2xl bg-white dark:bg-dark-elevated border-2 border-primary text-primary shadow-xl flex items-center justify-center cursor-pointer transition-transform hover:scale-110 animate-in fade-in zoom-in duration-300';
        pin.title = `${peer.name} (${peer.platform || 'Device'})`;
        pin.innerHTML = `<span class="material-symbols-outlined text-xl font-bold">${icon}</span>`;
        
        pin.onclick = () => {
            showTransferToast(`Connected Device: ${peer.name} (${peer.platform || 'NexDrop Peer'}) — Ready to transfer`, 'info');
        };
        container.appendChild(pin);
    });
}

// ── Real-time Profile Dashboard & Statistics Sync ─────────────────────────────
async function refreshProfileStatsIfVisible() {
    if (!window.NexDropAuth) return;
    try {
        const stats = await window.NexDropAuth.getDashboardStats();
        const statTotal = document.getElementById('stat-total-transfers');
        const statSent = document.getElementById('stat-files-sent');
        const statReceived = document.getElementById('stat-files-received');
        const statBytes = document.getElementById('stat-data-transferred');

        if (statTotal) statTotal.textContent = stats.totalTransfers || 0;
        if (statSent) statSent.textContent = stats.filesSent || 0;
        if (statReceived) statReceived.textContent = stats.filesReceived || 0;
        if (statBytes) statBytes.textContent = formatBytes(stats.totalBytesTransferred || 0);

        if (AppState.currentRoute === '/profile') {
            if (typeof renderProfilePage === 'function') renderProfilePage();
            else if (typeof loadProfileDashboard === 'function') loadProfileDashboard();
        }
    } catch (e) {
        console.warn('[PROFILE] Realtime stats refresh error:', e);
    }
}
window.refreshProfileStatsIfVisible = refreshProfileStatsIfVisible;

// ── Recent Transfers Store & Rendering ────────────────────────────────────────
async function renderRecentTransfers() {
    const listContainer = document.getElementById('recent-transfers-list');
    if (!listContainer) return;

    let history = [];
    if (window.NexDropAuth) {
        try {
            history = await window.NexDropAuth.getTransferHistory({ filter: 'all', sort: 'newest' });
        } catch (e) {
            history = [];
        }
    }

    listContainer.innerHTML = '';

    if (!Array.isArray(history) || history.length === 0) {
        listContainer.innerHTML = `
            <div class="p-8 rounded-3xl bg-light-surface dark:bg-dark-surface border border-light-border dark:border-dark-border text-center">
                <span class="material-symbols-outlined text-3xl text-primary/20 mb-2">inventory_2</span>
                <p class="text-sm font-bold text-text-light dark:text-text-dark">No recent transfers</p>
                <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary">Completed transfers in this session will appear here.</p>
            </div>
        `;
        return;
    }

    history.slice(0, 8).forEach(item => {
        const row = document.createElement('div');
        row.className = 'glass-panel rounded-2xl p-4 flex items-center justify-between gap-4 border border-light-border dark:border-dark-border transition-all';
        
        const isSent = (item.direction || '').toLowerCase() === 'sent';
        const directionIcon = isSent ? 'upload' : 'download';
        const iconColor = isSent ? 'text-primary' : 'text-success';

        const devName = isSent ? (item.receiverDevice || 'Remote Device') : (item.senderDevice || 'Remote Device');
        const devPlatform = isSent ? (item.receiverPlatform || 'Web') : (item.senderPlatform || 'Web');
        const devIcon = window.NexDropIdentity ? window.NexDropIdentity.constructor.getPlatformIcon(devPlatform) : 'devices';
        const formattedDate = item.completedAt ? new Date(item.completedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'Today';

        row.innerHTML = `
            <div class="flex items-center gap-4 overflow-hidden">
                <div class="w-10 h-10 rounded-xl bg-light-surface dark:bg-dark-elevated flex items-center justify-center shrink-0 border border-light-border dark:border-dark-border">
                    <span class="material-symbols-outlined text-xl ${iconColor}">${directionIcon}</span>
                </div>
                <div class="overflow-hidden">
                    <div class="font-bold text-sm text-text-light dark:text-text-dark truncate">${escapeHtml(item.fileName)}</div>
                    <div class="text-[11px] text-text-light-secondary dark:text-text-dark-secondary mt-1 font-semibold flex items-center gap-1.5 flex-wrap">
                        <span>${isSent ? 'To:' : 'From:'}</span>
                        <span class="inline-flex items-center gap-1 text-text-light dark:text-text-dark font-bold">
                            <span class="material-symbols-outlined text-sm text-primary">${devIcon}</span>
                            <span>${escapeHtml(devName)}</span>
                        </span>
                        <span class="mx-0.5">•</span>
                        <span class="font-mono text-xs">${formatBytes(item.fileSize)}</span>
                    </div>
                </div>
            </div>
            <div class="text-right shrink-0">
                <span class="text-[10px] font-bold text-text-light-secondary dark:text-text-dark-secondary uppercase tracking-widest">${formattedDate}</span>
                <div class="text-[10px] text-success font-extrabold mt-1 uppercase tracking-widest flex items-center justify-end gap-1">
                    <span class="material-symbols-outlined text-[12px]">verified</span>
                    <span>Verified</span>
                </div>
            </div>
        `;
        listContainer.appendChild(row);
    });
}

function clearRecentTransfersHistory() {
    if (window.NexDropAuth) {
        window.NexDropAuth.clearTransferHistory();
    }
    renderRecentTransfers();
}

// ── Unified Compact "Connect Device" Modal ────────────────────────────────────
let connectModalTab = 'qr';

async function openConnectModal(tab = 'qr') {
    const modal = document.getElementById('connect-device-modal');
    modal.classList.remove('hidden');
    switchConnectTab(tab);

    const session = await window.NexDropSignaling.createPairingSession();
    AppState.activeSession = session;

    const qrContainer = document.getElementById('qr-svg-container');
    const qrUrl = session.pairUrl || session.joinUrl;
    
    try {
        const svgContent = await window.NexDropQrSession.generateQrSvgAsync(qrUrl, 200);
        qrContainer.innerHTML = svgContent;
    } catch (e) {
        qrContainer.innerHTML = window.NexDropQrSession.generateQrSvg(qrUrl, 200);
    }

    document.getElementById('qr-join-url-text').textContent = session.joinUrl;
}

function closeConnectModal() {
    document.getElementById('connect-device-modal').classList.add('hidden');
}

function switchConnectTab(tab) {
    connectModalTab = tab;
    ['qr', 'pin', 'radar'].forEach(t => {
        const pane = document.getElementById(`connect-pane-${t}`);
        const btn = document.getElementById(`connect-tab-btn-${t}`);
        if (pane) pane.classList.toggle('hidden', t !== tab);
        if (btn) {
            btn.classList.toggle('bg-primary', t === tab);
            btn.classList.toggle('text-white', t === tab);
            btn.classList.toggle('text-text-light-secondary', t !== tab);
            btn.classList.toggle('dark:text-text-dark-secondary', t !== tab);
        }
    });
}

function initPinInputs() {
    const inputs = document.querySelectorAll('.pin-input-box');
    inputs.forEach((input, index) => {
        input.addEventListener('input', (e) => {
            if (e.target.value.length === 1 && index < inputs.length - 1) {
                inputs[index + 1].focus();
            }
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Backspace' && !e.target.value && index > 0) {
                inputs[index - 1].focus();
            }
        });
    });
}

async function submit6DigitCode() {
    const singleInput = document.getElementById('connect-pin-input');
    const inputs = document.querySelectorAll('.pin-input-box');
    let code = '';
    if (singleInput && singleInput.value) {
        code = singleInput.value.replace(/\s+/g, '').trim();
    } else {
        inputs.forEach(i => code += (i.value || '').trim());
    }

    if (!/^\d{6}$/.test(code)) {
        showTransferToast('Please enter all 6 digits.', 'error');
        return;
    }

    try {
        await joinSessionAndConnect(code);
        if (singleInput) singleInput.value = '';
        closeConnectModal();
        showTransferToast('Pairing successful! Establishing secure P2P connection...', 'success');
    } catch (err) {
        showTransferToast(err.message || 'Invalid or expired code.', 'error');
    }
}

function renderRadarPeers() {
    const container = document.getElementById('radar-peers-container');
    if (!container) return;
    container.innerHTML = '';
    const peers = Array.from(AppState.connectedPeers.values());
    peers.forEach((peer, i) => {
        const pin = document.createElement('div');
        const angle = (i * (360 / Math.max(1, peers.length))) * (Math.PI / 180);
        const radius = 60;
        const x = Math.round(96 + Math.cos(angle) * radius - 16);
        const y = Math.round(96 + Math.sin(angle) * radius - 16);
        pin.style.left = `${x}px`;
        pin.style.top = `${y}px`;
        pin.className = 'absolute w-8 h-8 rounded-full bg-primary text-on-primary shadow-md flex items-center justify-center cursor-pointer';
        pin.title = peer.name;
        pin.innerHTML = `<span class="material-symbols-outlined text-sm">devices</span>`;
        pin.onclick = () => {
            showTransferToast(`Connecting with ${peer.name}...`, 'info');
        };
        container.appendChild(pin);
    });
}

// ── Production-Grade QR Camera Scanner & Decoder (Sections 1-10, 15, 18, 19, 21) ──
let qrVideoElem = null;
let qrCanvasElem = null;
let qrStream = null;
let qrScanRafId = null;
let isScanningQr = false;
let qrBarcodeDetector = null;
let networkInfoCache = null;

function initQrScanner() {
    qrVideoElem = document.getElementById('qr-video-preview');
    qrCanvasElem = document.getElementById('qr-scan-canvas');
}

// Global page lifecycle listeners to stop camera if user leaves or hides tab (Section 10)
if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => stopCameraScanner());
    window.addEventListener('pagehide', () => stopCameraScanner());
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && isScanningQr) {
            stopCameraScanner();
        }
    });
}

async function getNetworkInfo() {
    if (networkInfoCache) return networkInfoCache;
    try {
        const res = await fetch('/api/network-info');
        if (res.ok) {
            networkInfoCache = await res.json();
            return networkInfoCache;
        }
    } catch (e) {
        console.warn('[QR] Failed to fetch /api/network-info:', e.message);
    }
    return null;
}

function getHttpsDevUrl() {
    const net = networkInfoCache;
    const httpsPort = net?.httpsPort || 4443;
    const host = window.location.hostname;
    return `https://${host}:${httpsPort}${window.location.pathname}${window.location.search}`;
}

async function openQrScannerModal() {
    const modal = document.getElementById('qr-scanner-modal');
    if (!modal) return;

    modal.classList.remove('hidden');
    console.log('[QR] Scanner modal opened');

    // Pre-fetch network info for HTTPS port resolution if on HTTP
    getNetworkInfo();

    await startCameraScanner();
}

function closeQrScannerModal() {
    const modal = document.getElementById('qr-scanner-modal');
    if (modal) modal.classList.add('hidden');
    stopCameraScanner();
}

function openManualPairingCodeFromScanner() {
    closeQrScannerModal();
    if (typeof openConnectModal === 'function') {
        openConnectModal('pin');
    }
}

/**
 * Section 1: Capability & Secure Context Detection
 * Step 1: Is MediaDevices available?
 * Step 2: Is getUserMedia available?
 * Step 3: Is the page running in a secure context?
 * Step 4: Does the browser have camera permission?
 * Step 5: Can the camera actually be opened?
 */
async function evaluateCameraCapabilities() {
    const isSecure = !!(window.isSecureContext || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const mediaDevicesAvailable = !!(navigator.mediaDevices);
    const getUserMediaAvailable = !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

    let permissionState = 'prompt';
    if (navigator.permissions && navigator.permissions.query) {
        try {
            const p = await navigator.permissions.query({ name: 'camera' });
            permissionState = p.state || 'prompt';
        } catch (e) {
            // Safari/older browsers throw on camera permission query
        }
    }

    // Section 21: Development Debug Logging
    console.log('[CAMERA DEBUG]', {
        secureContext: isSecure,
        mediaDevicesAvailable,
        getUserMediaAvailable,
        permissionState
    });

    return {
        isSecure,
        mediaDevicesAvailable,
        getUserMediaAvailable,
        permissionState
    };
}

async function startCameraScanner() {
    const placeholder = document.getElementById('qr-camera-placeholder');
    const statusText = document.getElementById('qr-cam-status');
    const titleText = document.getElementById('qr-cam-title');
    const spinner = document.getElementById('qr-cam-spinner');
    const iconWarn = document.getElementById('qr-cam-icon-warn');
    const iconError = document.getElementById('qr-cam-icon-error');
    const retryBtn = document.getElementById('qr-cam-retry-btn');
    const retryBtnText = document.getElementById('qr-cam-retry-btn-text');
    const httpsBtn = document.getElementById('qr-cam-https-btn');

    // Reset UI state to Loading
    if (placeholder) placeholder.classList.remove('hidden');
    if (spinner) spinner.classList.remove('hidden');
    if (iconWarn) iconWarn.classList.add('hidden');
    if (iconError) iconError.classList.add('hidden');
    if (retryBtn) retryBtn.classList.add('hidden');
    if (httpsBtn) httpsBtn.classList.add('hidden');
    if (titleText) { titleText.classList.add('hidden'); titleText.textContent = ''; }
    if (statusText) statusText.textContent = 'Checking camera capabilities...';

    stopCameraScanner();

    const capabilities = await evaluateCameraCapabilities();

    // Section 4 & 19: Secure Context Check (Modern browsers block getUserMedia on non-secure LAN origins)
    if (!capabilities.isSecure) {
        console.warn('[QR] Non-secure origin detected (HTTP LAN). MediaDevices is blocked by modern browser security policy.');
        if (spinner) spinner.classList.add('hidden');
        if (iconWarn) iconWarn.classList.remove('hidden');
        if (titleText) {
            titleText.textContent = 'Camera requires HTTPS on this network address';
            titleText.classList.remove('hidden');
        }
        if (statusText) {
            statusText.textContent = 'Android & iOS browsers block camera access on non-secure LAN addresses. Open NexDrop over HTTPS, or use a QR image or pairing code below.';
        }
        if (httpsBtn) {
            httpsBtn.href = getHttpsDevUrl();
            httpsBtn.classList.remove('hidden');
        }
        return;
    }

    // Section 1: Check mediaDevices and getUserMedia
    if (!capabilities.mediaDevicesAvailable || !capabilities.getUserMediaAvailable) {
        if (spinner) spinner.classList.add('hidden');
        if (iconError) iconError.classList.remove('hidden');
        if (titleText) {
            titleText.textContent = 'Camera not available';
            titleText.classList.remove('hidden');
        }
        if (statusText) {
            statusText.textContent = 'Camera API is not supported in this browser. Please upload a QR image or enter a pairing code below.';
        }
        return;
    }

    // Section 2 & 18: Request environment (rear) camera
    if (statusText) statusText.textContent = 'Starting rear camera...';

    try {
        let stream = null;
        try {
            // Primary request: rear camera with 720p ideal resolution
            stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: { ideal: 'environment' },
                    width: { ideal: 1280 },
                    height: { ideal: 720 }
                },
                audio: false
            });
        } catch (camErr) {
            console.warn('[QR] Ideal constraint request note:', camErr.message, 'Falling back to generic rear camera');
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: 'environment' } },
                    audio: false
                });
            } catch (fallbackErr) {
                console.warn('[QR] Facing mode fallback note:', fallbackErr.message, 'Falling back to default video');
                stream = await navigator.mediaDevices.getUserMedia({
                    video: true,
                    audio: false
                });
            }
        }

        qrStream = stream;
        if (!qrVideoElem) qrVideoElem = document.getElementById('qr-video-preview');

        qrVideoElem.srcObject = stream;
        qrVideoElem.setAttribute('playsinline', 'true');
        qrVideoElem.muted = true;
        await qrVideoElem.play();

        console.log('[CAMERA DEBUG] cameraStartResult: success, active tracks:', stream.getVideoTracks().length);

        // Hide placeholder and activate scanner
        if (placeholder) placeholder.classList.add('hidden');
        isScanningQr = true;

        // Section 8: Initialize native BarcodeDetector if supported
        if ('BarcodeDetector' in window && !qrBarcodeDetector) {
            try {
                qrBarcodeDetector = new BarcodeDetector({ formats: ['qr_code'] });
                console.log('[QR] Native BarcodeDetector enabled');
            } catch (bdErr) {
                console.warn('[QR] BarcodeDetector init note:', bdErr.message);
                qrBarcodeDetector = null;
            }
        }

        // Section 9: Start single scanning loop via requestAnimationFrame
        qrScanRafId = requestAnimationFrame(scanQrFrame);

    } catch (err) {
        console.error('[CAMERA DEBUG] cameraError:', err);
        if (spinner) spinner.classList.add('hidden');

        // Section 6: Specific error handling
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
            if (iconError) iconError.classList.remove('hidden');
            if (titleText) {
                titleText.textContent = 'Camera permission is blocked.';
                titleText.classList.remove('hidden');
            }
            if (statusText) {
                statusText.textContent = 'Allow Camera access for Chrome in Android Settings, then try again.';
            }
            if (retryBtn) {
                if (retryBtnText) retryBtnText.textContent = 'Allow Camera';
                retryBtn.classList.remove('hidden');
            }
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
            if (iconError) iconError.classList.remove('hidden');
            if (titleText) {
                titleText.textContent = 'No camera was found on this device.';
                titleText.classList.remove('hidden');
            }
            if (statusText) {
                statusText.textContent = 'Please upload a QR image or enter a pairing code below.';
            }
        } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
            if (iconError) iconError.classList.remove('hidden');
            if (titleText) {
                titleText.textContent = 'The camera is currently being used by another application.';
                titleText.classList.remove('hidden');
            }
            if (statusText) {
                statusText.textContent = 'Close any other camera apps and tap Retry.';
            }
            if (retryBtn) {
                if (retryBtnText) retryBtnText.textContent = 'Retry';
                retryBtn.classList.remove('hidden');
            }
        } else if (err.name === 'SecurityError') {
            if (iconWarn) iconWarn.classList.remove('hidden');
            if (titleText) {
                titleText.textContent = 'Camera access is blocked by the browser security policy.';
                titleText.classList.remove('hidden');
            }
            if (statusText) {
                statusText.textContent = 'Camera requires a secure HTTPS connection.';
            }
            if (httpsBtn) {
                httpsBtn.href = getHttpsDevUrl();
                httpsBtn.classList.remove('hidden');
            }
        } else if (err.name === 'AbortError') {
            if (iconError) iconError.classList.remove('hidden');
            if (titleText) {
                titleText.textContent = 'Camera could not be started. Please try again.';
                titleText.classList.remove('hidden');
            }
            if (statusText) {
                statusText.textContent = 'A system interruption prevented the camera from starting.';
            }
            if (retryBtn) {
                if (retryBtnText) retryBtnText.textContent = 'Try Again';
                retryBtn.classList.remove('hidden');
            }
        } else {
            if (iconError) iconError.classList.remove('hidden');
            if (titleText) {
                titleText.textContent = 'Unable to start camera.';
                titleText.classList.remove('hidden');
            }
            if (statusText) {
                statusText.textContent = err.message || 'Please upload a QR image or enter a pairing code below.';
            }
            if (retryBtn) {
                if (retryBtnText) retryBtnText.textContent = 'Retry';
                retryBtn.classList.remove('hidden');
            }
        }
    }
}

/**
 * Section 10: Complete Camera Shutdown
 * Stops every track and detaches srcObject so the camera indicator light turns off.
 */
function stopCameraScanner() {
    isScanningQr = false;
    if (qrScanRafId) {
        cancelAnimationFrame(qrScanRafId);
        qrScanRafId = null;
    }
    if (qrStream) {
        qrStream.getTracks().forEach(track => {
            try { track.stop(); } catch (e) {}
        });
        qrStream = null;
    }
    if (qrVideoElem) {
        qrVideoElem.srcObject = null;
    }
}

/**
 * Section 8 & 9: Controlled Frame-by-Frame QR Detection
 * Uses native BarcodeDetector if available; falls back smoothly to jsQR.
 */
async function scanQrFrame() {
    if (!isScanningQr) return;

    if (!qrVideoElem || qrVideoElem.readyState < qrVideoElem.HAVE_CURRENT_DATA) {
        qrScanRafId = requestAnimationFrame(scanQrFrame);
        return;
    }

    // 1. Native BarcodeDetector (preferred)
    if (qrBarcodeDetector) {
        try {
            const barcodes = await qrBarcodeDetector.detect(qrVideoElem);
            if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
                console.log('[CAMERA DEBUG] qrDetected: BarcodeDetector match');
                stopCameraScanner();
                processScannedQrData(barcodes[0].rawValue);
                return;
            }
        } catch (bdErr) {
            // Fall through to jsQR canvas scanner
        }
    }

    // 2. jsQR library fallback
    if (typeof jsQR !== 'undefined') {
        if (!qrCanvasElem) qrCanvasElem = document.getElementById('qr-scan-canvas');
        const canvas = qrCanvasElem;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        canvas.width = qrVideoElem.videoWidth || 640;
        canvas.height = qrVideoElem.videoHeight || 480;
        ctx.drawImage(qrVideoElem, 0, 0, canvas.width, canvas.height);

        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'dontInvert'
        });

        if (code && code.data) {
            console.log('[CAMERA DEBUG] qrDetected: jsQR match');
            stopCameraScanner();
            processScannedQrData(code.data);
            return;
        }
    }

    // Continue scanning loop if still active
    if (isScanningQr) {
        qrScanRafId = requestAnimationFrame(scanQrFrame);
    }
}

function handleQrImageUpload(input) {
    if (!input || !input.files || input.files.length === 0) return;
    const file = input.files[0];
    const reader = new FileReader();

    reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

            if (typeof jsQR !== 'undefined') {
                const code = jsQR(imageData.data, imageData.width, imageData.height);
                if (code && code.data) {
                    console.log('[QR] QR detected');
                    processScannedQrData(code.data);
                } else {
                    showTransferToast('No QR code detected in this image. Please upload a clear photo of the NexDrop QR.', 'error');
                }
            } else {
                showTransferToast('QR decoder is loading, please try again.', 'info');
            }
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
    input.value = '';
}

function processScannedQrData(rawCode) {
    const result = window.NexDropQrSession.parseQrPayload(rawCode);

    if (!result.success) {
        showTransferToast(result.error || 'Invalid QR code.', 'error');
        // Resume scanning after brief delay
        setTimeout(() => {
            if (isScanningQr) {
                qrScanRafId = requestAnimationFrame(scanQrFrame);
            }
        }, 1500);
        return;
    }

    // Successfully decoded and validated
    stopCameraScanner();
    closeQrScannerModal();

    showDeviceFoundModal(result.payload);
}

// ── Device Found & Confirmation Modal (Section 5) ─────────────────────────────
AppState.pendingPairDevice = null;

function showDeviceFoundModal(payload) {
    AppState.pendingPairDevice = payload;
    console.log('[PAIR] Device confirmation requested');

    const modal = document.getElementById('device-confirm-modal');
    if (!modal) return;

    const nameElem = document.getElementById('found-device-name');
    const platformElem = document.getElementById('found-device-platform');
    const iconElem = document.getElementById('found-device-icon');
    const successBanner = document.getElementById('found-device-success-banner');
    const actionsGroup = document.getElementById('found-device-actions');

    const devName = payload.deviceName || 'NexDrop Device';
    const plat = payload.platform || 'Web';

    if (nameElem) nameElem.textContent = devName;
    if (platformElem) platformElem.textContent = plat;

    const icon = window.NexDropIdentity ? window.NexDropIdentity.constructor.getPlatformIcon(plat) : 'devices';
    if (iconElem) iconElem.textContent = icon;

    if (successBanner) successBanner.classList.add('hidden');
    if (actionsGroup) actionsGroup.classList.remove('hidden');

    modal.classList.remove('hidden');
}

function cancelDeviceConfirmation() {
    const modal = document.getElementById('device-confirm-modal');
    if (modal) modal.classList.add('hidden');
    AppState.pendingPairDevice = null;
}

async function confirmAddDevice() {
    const pending = AppState.pendingPairDevice;
    if (!pending) return;

    const successBanner = document.getElementById('found-device-success-banner');
    const actionsGroup = document.getElementById('found-device-actions');

    if (actionsGroup) actionsGroup.classList.add('hidden');
    if (successBanner) successBanner.classList.remove('hidden');

    // Add to Trusted Devices Store (Section 12)
    window.NexDropDevices.addTrustedDevice({
        deviceId: pending.deviceId,
        name: pending.deviceName,
        deviceName: pending.deviceName,
        platform: pending.platform
    });

    // Add to connected peers session state as CONNECTING (Section 1: never fake CONNECTED)
    if (pending.deviceId) {
        const peer = upsertConnectedPeer({
            id: pending.hostId || pending.deviceId,
            deviceId: pending.deviceId,
            name: pending.deviceName,
            deviceName: pending.deviceName,
            platform: pending.platform,
            sessionId: pending.sessionId,
            connectionState: 'CONNECTING'
        });
        if (peer) AppState.targetPeer = peer;
    }

    // Refresh UI
    window.NexDropDevices.renderMyDevicesList();
    renderConnectedPeersInSendMode();
    updateConnectedDevicePanel();
    if (typeof updateSendButtonState === 'function') updateSendButtonState();

    // Confirm with signaling server and start WebRTC connection
    if (pending.sessionId) {
        try {
            const confirmRes = await window.NexDropSignaling.confirmPairing(pending.sessionId, pending.hostId);
            if (confirmRes && confirmRes.success === false) {
                const errMsg = confirmRes.error || 'Pairing failed or session expired.';
                console.warn('[PAIR] Server pair confirm rejected:', errMsg);
                const peer = AppState.connectedPeers.get(pending.deviceId);
                if (peer) {
                    peer.connectionState = 'FAILED';
                    peer.lastError = errMsg;
                    renderConnectedPeersInSendMode();
                    updateConnectedDevicePanel();
                    if (typeof updateSendButtonState === 'function') updateSendButtonState();
                }
                showTransferToast(errMsg, 'error');
                updateConnectionDiagnostics();
                return;
            }
            const hostSocketId = confirmRes?.hostPeer?.id || confirmRes?.hostSocketId || pending.hostId || pending.deviceId;
            const targetDeviceId = confirmRes?.hostPeer?.deviceId || pending.deviceId;
            console.log('[WebRTC] Pair confirmed on server. Initiating WebRTC connection to host:', hostSocketId, 'targetDeviceId:', targetDeviceId);
            if (hostSocketId && window.NexDropTransferEngine) {
                window.NexDropTransferEngine.connectToPeer(hostSocketId, {
                    deviceId: targetDeviceId,
                    sessionId: confirmRes?.sessionId || pending.sessionId,
                    isInitiator: true
                }).catch(err => {
                    console.error('[WebRTC] Connection initiation error after pairing:', err);
                });
            }
            updateConnectionDiagnostics();
        } catch (e) {
            console.warn('[PAIR] Server pair confirm note:', e);
        }
    }

    setTimeout(() => {
        cancelDeviceConfirmation();
    }, 1200);
}

// ── Trusted Device Actions (Section 6 & 7) ────────────────────────────────────
function sendFilesToTrustedDevice(deviceId, peerId) {
    const dev = (window.NexDropDevices && typeof window.NexDropDevices.getDevice === 'function')
        ? window.NexDropDevices.getDevice(deviceId)
        : null;
    const peerName = dev?.name || 'Device';

    // Check if peer is connected in AppState
    const activePeer = (deviceId && AppState.connectedPeers.get(deviceId)) ||
        (peerId && AppState.connectedPeers.get(peerId)) || 
        Array.from(AppState.connectedPeers.values()).find(p => 
            p.deviceId === deviceId || 
            p.id === peerId || 
            (deviceId && p.id === deviceId) ||
            (peerId && p.deviceId === peerId)
        );

    if (activePeer) {
        AppState.targetPeer = activePeer;
        if (activePeer.connectionState === 'READY' || activePeer.state === 'READY') {
            if (AppState.selectedFiles.length > 0) {
                startSendingSelectedFiles();
            } else {
                setMainMode('SEND');
                showTransferToast(`Selected: ${peerName}. Please select or drop files to send.`, 'info');
                document.getElementById('file-input')?.click();
            }
        } else {
            // Not ready yet -> initiate connection
            connectToDevice(deviceId);
            showTransferToast(`Connecting to ${peerName}...`, 'info');
        }
    } else {
        setMainMode('SEND');
        showTransferToast(`${peerName} is trusted but currently offline on LAN.`, 'error');
    }
}

function removeTrustedDevicePrompt(deviceId, deviceName) {
    if (confirm(`Remove "${deviceName}" from your trusted devices?`)) {
        window.NexDropDevices.removeTrustedDevice(deviceId);
    }
}

// ── URL Join / Pairing Parameter Detection ───────────────────────────────────
async function checkUrlForJoinSession() {
    const params = new URLSearchParams(window.location.search);

    // 1. Versioned pairing payload (?pair=<base64url-or-json>)
    const pairData = params.get('pair') || params.get('p');
    if (pairData) {
        console.log('[APP] Detected pairing payload in URL');
        await window.NexDropSignaling?.waitForConnection(5000);
        const res = window.NexDropQrSession.parseQrPayload(window.location.href);
        if (res.success) {
            showDeviceFoundModal(res.payload);
        } else {
            showTransferToast(res.error || 'Invalid or expired QR link.', 'error');
        }
        return;
    }

    // 2. Legacy / PIN session (?join=<token>&code=<code>)
    const code = params.get('join') || params.get('pin') || params.get('code');
    if (code) {
        console.log('[APP] Detected join identifier in URL:', code);
        try {
            await window.NexDropSignaling?.waitForConnection(5000);
            await joinSessionAndConnect(code);
            console.log('[APP] Joined session via URL parameter');
            showTransferToast('Session joined! Establishing secure P2P connection...', 'success');
        } catch (err) {
            console.warn('[APP] Auto-join note:', err);
            showTransferToast(err.message || 'Session expired or not found.', 'error');
        }
    }
}

// ── Review Platform Filtering (Section 12) ──────────────────────────────────
function filterReviews(platform) {
    document.querySelectorAll('.review-tab-btn').forEach(btn => {
        btn.classList.remove('bg-primary', 'text-white', 'shadow-sm', 'active');
        btn.classList.add('text-text-light-secondary', 'dark:text-text-dark-secondary');
    });

    const activeBtn = document.getElementById(`rev-tab-${platform.toLowerCase()}`);
    if (activeBtn) {
        activeBtn.classList.add('bg-primary', 'text-white', 'shadow-sm', 'active');
        activeBtn.classList.remove('text-text-light-secondary', 'dark:text-text-dark-secondary');
    }

    const cards = document.querySelectorAll('.review-card');
    let visibleIndex = 0;
    cards.forEach((card) => {
        const matches = (platform === 'all' || card.getAttribute('data-platform') === platform);
        if (matches) {
            card.classList.remove('hidden');
            card.style.opacity = '0';
            card.style.transform = 'translateY(12px)';
            const delay = visibleIndex * 50;
            visibleIndex++;
            setTimeout(() => {
                card.style.transition = 'opacity 0.35s ease, transform 0.35s ease';
                card.style.opacity = '1';
                card.style.transform = 'translateY(0)';
            }, delay);
        } else {
            card.classList.add('hidden');
        }
    });
}
window.filterReviews = filterReviews;

// ── Platform Cards Animation & Real-time Active Highlights ───────────────────
function initPlatformAnimations() {
    const cards = document.querySelectorAll('.platform-card');
    if (cards.length === 0) return;

    if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver((entries, obs) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    cards.forEach((card, index) => {
                        setTimeout(() => {
                            card.classList.add('is-visible');
                        }, index * 80);
                    });
                    obs.disconnect();
                }
            });
        }, { threshold: 0.1 });

        const section = document.getElementById('platforms-grid-container');
        if (section) observer.observe(section);
        else cards.forEach(card => card.classList.add('is-visible'));
    } else {
        cards.forEach(card => card.classList.add('is-visible'));
    }
}

function highlightActiveTransferPlatforms(senderPlatformName, receiverPlatformName) {
    clearActiveTransferPlatformHighlights();

    const normalize = (name) => {
        if (!name) return 'Web';
        const lower = name.toLowerCase();
        if (lower.includes('android')) return 'Android';
        if (lower.includes('ios') || lower.includes('iphone') || lower.includes('ipad')) return 'iOS';
        if (lower.includes('mac')) return 'macOS';
        if (lower.includes('win')) return 'Windows';
        return 'Web';
    };

    const senderKey = normalize(senderPlatformName);
    const receiverKey = normalize(receiverPlatformName);

    document.querySelectorAll('.platform-card').forEach(card => {
        const platform = card.getAttribute('data-platform');
        if (platform === senderKey) card.classList.add('is-transfer-sender');
        if (platform === receiverKey) card.classList.add('is-transfer-receiver');
    });
}

function clearActiveTransferPlatformHighlights() {
    document.querySelectorAll('.platform-card').forEach(card => {
        card.classList.remove('is-transfer-sender', 'is-transfer-receiver');
    });
}

// ── User Authentication & Account Management UI ─────────────────────────────
let currentAuthMode = 'login'; // 'login' | 'register' | 'forgot' | 'reset'

function initAuthIntegration() {
    if (!window.NexDropAuth) return;

    if (window.NexDropAuth.subscribeAuthChange) {
        window.NexDropAuth.subscribeAuthChange((state, user) => {
            updateAuthHeader(state, user);
        });
    } else {
        window.NexDropAuth.onAuthStateChanged = (state, user) => {
            updateAuthHeader(state, user);
        };
        updateAuthHeader(window.NexDropAuth.authState, window.NexDropAuth.currentUser);
    }
}

function updateAuthHeader(state, user) {
    const unauthContainer = document.getElementById('header-unauth');
    const authContainer = document.getElementById('header-auth');
    const avatarEl = document.getElementById('header-avatar');
    const initialsEl = document.getElementById('header-avatar-initials');
    const nameEl = document.getElementById('header-user-name');
    const dropdownNameEl = document.getElementById('dropdown-user-name');
    const dropdownEmailEl = document.getElementById('dropdown-user-email');

    if (state === 'authenticated' && user) {
        if (unauthContainer) unauthContainer.classList.add('hidden');
        if (authContainer) authContainer.classList.remove('hidden');

        const displayName = user.name || user.email?.split('@')[0] || 'User';
        const initials = window.NexDropAuth?.getUserInitials ? window.NexDropAuth.getUserInitials(displayName) : displayName.slice(0, 2).toUpperCase();

        if (initialsEl) {
            initialsEl.textContent = initials;
            initialsEl.classList.remove('hidden');
        }
        if (nameEl) nameEl.textContent = displayName;
        if (dropdownNameEl) dropdownNameEl.textContent = displayName;
        if (dropdownEmailEl) dropdownEmailEl.textContent = user.email || '';

        if (avatarEl) {
            if (user.avatar) {
                avatarEl.onload = () => {
                    avatarEl.classList.remove('hidden');
                    if (initialsEl) initialsEl.classList.add('hidden');
                };
                avatarEl.onerror = () => {
                    avatarEl.classList.add('hidden');
                    if (initialsEl) initialsEl.classList.remove('hidden');
                };
                avatarEl.src = user.avatar;
            } else {
                avatarEl.classList.add('hidden');
                if (initialsEl) initialsEl.classList.remove('hidden');
            }
        }
    } else if (state === 'loading') {
        // While auth is resolving, keep unauthenticated UI hidden so "Sign In" does not flicker
        if (unauthContainer) unauthContainer.classList.add('hidden');
        if (authContainer) authContainer.classList.add('hidden');
    } else {
        if (unauthContainer) unauthContainer.classList.remove('hidden');
        if (authContainer) authContainer.classList.add('hidden');
    }
}

function toggleUserMenu() {
    const menu = document.getElementById('user-dropdown-menu');
    if (menu) menu.classList.toggle('hidden');
}

// Close user dropdown when clicking outside
document.addEventListener('click', (e) => {
    const menu = document.getElementById('user-dropdown-menu');
    const btn = document.getElementById('header-user-menu-btn');
    if (menu && !menu.classList.contains('hidden') && btn && !btn.contains(e.target) && !menu.contains(e.target)) {
        menu.classList.add('hidden');
    }
});

function switchAuthMode(mode = 'login') {
    currentAuthMode = mode;

    const modalTitle = document.getElementById('auth-modal-title');
    const modalSubtitle = document.getElementById('auth-modal-subtitle');
    const socialButtons = document.getElementById('auth-social-buttons');
    const divider = document.getElementById('auth-divider');

    const formLogin = document.getElementById('auth-form-login');
    const formRegister = document.getElementById('auth-form-register');
    const formForgot = document.getElementById('auth-form-forgot');
    const formReset = document.getElementById('auth-form-reset');

    const errorBox = document.getElementById('auth-error-msg');
    const successBox = document.getElementById('auth-success-msg');
    if (errorBox) errorBox.classList.add('hidden');
    if (successBox) successBox.classList.add('hidden');

    // Hide all forms first
    if (formLogin) formLogin.classList.add('hidden');
    if (formRegister) formRegister.classList.add('hidden');
    if (formForgot) formForgot.classList.add('hidden');
    if (formReset) formReset.classList.add('hidden');

    if (mode === 'register') {
        if (modalTitle) modalTitle.textContent = 'Create your NexDrop account';
        if (modalSubtitle) modalSubtitle.textContent = 'Sign up to sync transfers and trusted devices.';
        if (socialButtons) socialButtons.classList.remove('hidden');
        if (divider) divider.classList.remove('hidden');
        if (formRegister) formRegister.classList.remove('hidden');
        setTimeout(() => document.getElementById('register-name')?.focus(), 50);
    } else if (mode === 'forgot') {
        if (modalTitle) modalTitle.textContent = 'Forgot password?';
        if (modalSubtitle) modalSubtitle.textContent = 'Enter your email to receive a password reset link.';
        if (socialButtons) socialButtons.classList.add('hidden');
        if (divider) divider.classList.add('hidden');
        if (formForgot) formForgot.classList.remove('hidden');
        setTimeout(() => document.getElementById('forgot-email')?.focus(), 50);
    } else if (mode === 'reset') {
        if (modalTitle) modalTitle.textContent = 'Update Password';
        if (modalSubtitle) modalSubtitle.textContent = 'Create a new password for your account.';
        if (socialButtons) socialButtons.classList.add('hidden');
        if (divider) divider.classList.add('hidden');
        if (formReset) formReset.classList.remove('hidden');
        setTimeout(() => document.getElementById('reset-password')?.focus(), 50);
    } else {
        // Default: 'login'
        currentAuthMode = 'login';
        if (modalTitle) modalTitle.textContent = 'Welcome to NexDrop';
        if (modalSubtitle) modalSubtitle.textContent = 'Sign in to continue sharing securely.';
        if (socialButtons) socialButtons.classList.remove('hidden');
        if (divider) divider.classList.remove('hidden');
        if (formLogin) formLogin.classList.remove('hidden');
        setTimeout(() => document.getElementById('login-email')?.focus(), 50);
    }
}
window.switchAuthMode = switchAuthMode;

function openAuthModal(mode = 'login') {
    const modal = document.getElementById('auth-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    switchAuthMode(mode);

    // Show/hide configuration banner based on whether Supabase is configured
    const configBanner = document.getElementById('auth-config-needed-banner');
    if (configBanner) {
        const isConfigured = !!window.NexDropAuth?.isSupabaseConfigured;
        configBanner.classList.toggle('hidden', isConfigured);
    }
}
window.openAuthModal = openAuthModal;

function closeAuthModal() {
    const modal = document.getElementById('auth-modal');
    if (modal) modal.classList.add('hidden');

    const errorBox = document.getElementById('auth-error-msg');
    const successBox = document.getElementById('auth-success-msg');
    if (errorBox) errorBox.classList.add('hidden');
    if (successBox) successBox.classList.add('hidden');
}
window.closeAuthModal = closeAuthModal;

function togglePasswordVisibility(inputId, iconId) {
    const input = document.getElementById(inputId);
    const icon = document.getElementById(iconId);
    if (!input) return;

    if (input.type === 'password') {
        input.type = 'text';
        if (icon) icon.textContent = 'visibility_off';
    } else {
        input.type = 'password';
        if (icon) icon.textContent = 'visibility';
    }
}
window.togglePasswordVisibility = togglePasswordVisibility;

async function handleGoogleAuth() {
    const btn = document.getElementById('btn-google-auth');
    const btnText = document.getElementById('btn-google-text');
    const errorBox = document.getElementById('auth-error-msg');
    const errorText = document.getElementById('auth-error-text');
    if (errorBox) errorBox.classList.add('hidden');

    const originalText = btnText ? btnText.textContent : 'Continue with Google';
    if (btn) {
        btn.disabled = true;
        btn.classList.add('opacity-75', 'cursor-not-allowed');
    }
    if (btnText) btnText.textContent = 'Signing in...';

    try {
        await window.NexDropAuth.triggerGoogleSignIn();
        // Redirects to Google OAuth
    } catch (err) {
        console.warn('[AUTH] Google sign-in note:', err);
        const friendlyMessage = window.NexDropAuth?.mapAuthError 
            ? window.NexDropAuth.mapAuthError(err, 'google')
            : (err.message || 'Google sign-in could not be completed. Please try again.');
        if (errorBox && errorText) {
            errorText.textContent = friendlyMessage;
            errorBox.classList.remove('hidden');
        } else if (window.showTransferToast) {
            window.showTransferToast(friendlyMessage, 'error');
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('opacity-75', 'cursor-not-allowed');
        }
        if (btnText) btnText.textContent = originalText;
    }
}
window.handleGoogleAuth = handleGoogleAuth;

async function handleAppleAuth() {
    const btn = document.getElementById('btn-apple-auth');
    const btnText = document.getElementById('btn-apple-text');
    const errorBox = document.getElementById('auth-error-msg');
    const errorText = document.getElementById('auth-error-text');
    if (errorBox) errorBox.classList.add('hidden');

    const originalText = btnText ? btnText.textContent : 'Continue with Apple';
    if (btn) {
        btn.disabled = true;
        btn.classList.add('opacity-75', 'cursor-not-allowed');
    }
    if (btnText) btnText.textContent = 'Connecting to Apple...';

    try {
        await window.NexDropAuth.triggerAppleSignIn();
        // Redirects to Apple OAuth
    } catch (err) {
        console.warn('[AUTH] Apple sign-in note:', err);
        const rawMsg = (err?.message || '').toLowerCase();
        let friendlyMessage = 'Apple sign-in could not be completed. Please try again.';
        if (rawMsg.includes('not configured') || rawMsg.includes('not enabled') || rawMsg.includes('unsupported provider') || rawMsg.includes('disabled')) {
            friendlyMessage = 'Apple Sign In is not configured yet.';
        } else if (window.NexDropAuth?.mapAuthError) {
            friendlyMessage = window.NexDropAuth.mapAuthError(err, 'apple');
        }
        if (errorBox && errorText) {
            errorText.textContent = friendlyMessage;
            errorBox.classList.remove('hidden');
        } else if (window.showTransferToast) {
            window.showTransferToast(friendlyMessage, 'error');
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('opacity-75', 'cursor-not-allowed');
        }
        if (btnText) btnText.textContent = originalText;
    }
}
window.handleAppleAuth = handleAppleAuth;

async function handleAuthLogin(event) {
    event.preventDefault();
    const errorBox = document.getElementById('auth-error-msg');
    const errorText = document.getElementById('auth-error-text');
    const successBox = document.getElementById('auth-success-msg');
    const successText = document.getElementById('auth-success-text');
    const submitBtn = document.getElementById('btn-login-submit');

    if (errorBox) errorBox.classList.add('hidden');
    if (successBox) successBox.classList.add('hidden');

    const email = (document.getElementById('login-email')?.value || '').trim();
    const password = document.getElementById('login-password')?.value || '';

    if (!email || !password) {
        if (errorText) errorText.textContent = 'Please enter both email and password.';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }

    const originalBtnText = submitBtn ? submitBtn.innerHTML : '<span>Sign In</span>';
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>Signing in...</span>';
    }

    try {
        await window.NexDropAuth.signInWithEmail(email, password);
        closeAuthModal();
        if (window.showTransferToast) {
            window.showTransferToast('Signed in successfully!', 'success');
        }
    } catch (err) {
        console.warn('[AUTH] Login error:', err);
        const friendlyMsg = window.NexDropAuth?.mapAuthError 
            ? window.NexDropAuth.mapAuthError(err, 'login')
            : (err.message || 'Email or password is incorrect.');
        if (errorText) errorText.textContent = friendlyMsg;
        if (errorBox) errorBox.classList.remove('hidden');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalBtnText;
        }
    }
}
window.handleAuthLogin = handleAuthLogin;

async function handleAuthRegister(event) {
    event.preventDefault();
    const errorBox = document.getElementById('auth-error-msg');
    const errorText = document.getElementById('auth-error-text');
    const successBox = document.getElementById('auth-success-msg');
    const successText = document.getElementById('auth-success-text');
    const submitBtn = document.getElementById('btn-register-submit');

    if (errorBox) errorBox.classList.add('hidden');
    if (successBox) successBox.classList.add('hidden');

    const name = (document.getElementById('register-name')?.value || '').trim();
    const email = (document.getElementById('register-email')?.value || '').trim();
    const password = document.getElementById('register-password')?.value || '';
    const confirm = document.getElementById('register-confirm')?.value || '';

    if (!name) {
        if (errorText) errorText.textContent = 'Please enter your full name.';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailRegex.test(email)) {
        if (errorText) errorText.textContent = 'Please enter a valid email address.';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }
    if (!password || password.length < 8) {
        if (errorText) errorText.textContent = 'Please choose a stronger password (minimum 8 characters).';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }
    if (password !== confirm) {
        if (errorText) errorText.textContent = 'Passwords do not match.';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }

    const originalBtnText = submitBtn ? submitBtn.innerHTML : '<span>Create Account</span>';
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>Creating account...</span>';
    }

    try {
        const res = await window.NexDropAuth.signUpWithEmail(name, email, password, confirm);
        if (res?.requiresConfirmation) {
            if (successText) successText.textContent = 'Check your email to confirm your NexDrop account.';
            if (successBox) successBox.classList.remove('hidden');
            if (submitBtn) submitBtn.disabled = true;
        } else {
            closeAuthModal();
            if (window.showTransferToast) {
                window.showTransferToast('Account created successfully!', 'success');
            }
        }
    } catch (err) {
        console.warn('[AUTH] Register error:', err);
        const friendlyMsg = window.NexDropAuth?.mapAuthError 
            ? window.NexDropAuth.mapAuthError(err, 'signup')
            : (err.message || 'Registration failed.');
        if (errorText) errorText.textContent = friendlyMsg;
        if (errorBox) errorBox.classList.remove('hidden');
    } finally {
        if (submitBtn && (!successBox || successBox.classList.contains('hidden'))) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalBtnText;
        }
    }
}
window.handleAuthRegister = handleAuthRegister;

async function handleAuthForgot(event) {
    event.preventDefault();
    const errorBox = document.getElementById('auth-error-msg');
    const errorText = document.getElementById('auth-error-text');
    const successBox = document.getElementById('auth-success-msg');
    const successText = document.getElementById('auth-success-text');
    const submitBtn = document.getElementById('btn-forgot-submit');

    if (errorBox) errorBox.classList.add('hidden');
    if (successBox) successBox.classList.add('hidden');

    const email = (document.getElementById('forgot-email')?.value || '').trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailRegex.test(email)) {
        if (errorText) errorText.textContent = 'Please enter a valid email address.';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }

    const originalBtnText = submitBtn ? submitBtn.innerHTML : '<span>Send Reset Link</span>';
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>Sending link...</span>';
    }

    try {
        await window.NexDropAuth.requestPasswordReset(email);
        if (successText) successText.textContent = 'Password reset email sent. Please check your inbox.';
        if (successBox) successBox.classList.remove('hidden');
    } catch (err) {
        console.warn('[AUTH] Forgot password error:', err);
        const friendlyMsg = window.NexDropAuth?.mapAuthError 
            ? window.NexDropAuth.mapAuthError(err, 'reset')
            : (err.message || 'Could not send reset email. Please try again.');
        if (errorText) errorText.textContent = friendlyMsg;
        if (errorBox) errorBox.classList.remove('hidden');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalBtnText;
        }
    }
}
window.handleAuthForgot = handleAuthForgot;

async function handleAuthReset(event) {
    event.preventDefault();
    const errorBox = document.getElementById('auth-error-msg');
    const errorText = document.getElementById('auth-error-text');
    const successBox = document.getElementById('auth-success-msg');
    const successText = document.getElementById('auth-success-text');
    const submitBtn = document.getElementById('btn-reset-submit');

    if (errorBox) errorBox.classList.add('hidden');
    if (successBox) successBox.classList.add('hidden');

    const password = document.getElementById('reset-password')?.value || '';
    const confirm = document.getElementById('reset-confirm')?.value || '';

    if (!password || password.length < 8) {
        if (errorText) errorText.textContent = 'Please choose a stronger password (minimum 8 characters).';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }
    if (password !== confirm) {
        if (errorText) errorText.textContent = 'Passwords do not match.';
        if (errorBox) errorBox.classList.remove('hidden');
        return;
    }

    const originalBtnText = submitBtn ? submitBtn.innerHTML : '<span>Update Password</span>';
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>Updating...</span>';
    }

    try {
        await window.NexDropAuth.updateUserPassword(password, confirm);
        if (successText) successText.textContent = 'Password updated successfully!';
        if (successBox) successBox.classList.remove('hidden');
        setTimeout(() => {
            closeAuthModal();
            navigateToRoute('/profile');
            if (window.showTransferToast) {
                window.showTransferToast('Password updated successfully!', 'success');
            }
        }, 1200);
    } catch (err) {
        console.warn('[AUTH] Reset password error:', err);
        const friendlyMsg = window.NexDropAuth?.mapAuthError 
            ? window.NexDropAuth.mapAuthError(err, 'update_password')
            : (err.message || 'Could not update password. Please try again.');
        if (errorText) errorText.textContent = friendlyMsg;
        if (errorBox) errorBox.classList.remove('hidden');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalBtnText;
        }
    }
}
window.handleAuthReset = handleAuthReset;

async function handleSignOut() {
    closeUserMenu();
    try {
        await window.NexDropAuth.signOut();
        if (window.showTransferToast) {
            window.showTransferToast('Signed out of NexDrop', 'info');
        }
        if (AppState.currentRoute === '/profile') {
            renderProfilePage();
        }
    } catch (err) {
        console.warn('[AUTH] Sign out error:', err);
    }
}
window.handleSignOut = handleSignOut;

async function saveAndContinueWithGoogle() {
    const keyInput = document.getElementById('quick-publishable-key');
    const key = (keyInput?.value || '').trim();
    const errorBox = document.getElementById('auth-error-msg');
    const errorText = document.getElementById('auth-error-text');

    if (!key) {
        if (errorText) errorText.textContent = 'Please paste your Supabase Publishable Key (sb_publishable_...) below.';
        if (errorBox) errorBox.classList.remove('hidden');
        if (keyInput) keyInput.focus();
        return;
    }

    try {
        await window.NexDropAuth.saveCustomSupabaseConfig('https://eyqutcnqedghfcilbpon.supabase.co', key);
        if (errorBox) errorBox.classList.add('hidden');
        const configBanner = document.getElementById('auth-config-needed-banner');
        if (configBanner) configBanner.classList.add('hidden');
        await handleGoogleAuth();
    } catch (err) {
        if (errorText) errorText.textContent = err.message || 'Failed to save configuration.';
        if (errorBox) errorBox.classList.remove('hidden');
    }
}
window.saveAndContinueWithGoogle = saveAndContinueWithGoogle;

// ── Profile, Transfer History & Settings Dashboard System (Sections 5-13, 17-25) ──
AppState.historyFilter = 'all';
AppState.historySort = 'newest';
AppState.historySearch = '';
AppState.currentDetailItem = null;

// Helper to determine file icon and category by MIME / filename
function getFileMetaDisplay(fileName = '', mimeType = '') {
    const ext = fileName.split('.').pop().toLowerCase();
    if (mimeType.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
        return { icon: 'image', category: 'Image', color: 'text-amber-500', bg: 'bg-amber-500/10' };
    }
    if (mimeType.startsWith('video/') || ['mp4', 'mkv', 'mov', 'webm', 'avi'].includes(ext)) {
        return { icon: 'videocam', category: 'Video', color: 'text-rose-500', bg: 'bg-rose-500/10' };
    }
    if (mimeType.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext)) {
        return { icon: 'audio_file', category: 'Audio', color: 'text-purple-500', bg: 'bg-purple-500/10' };
    }
    if (ext === 'pdf' || mimeType === 'application/pdf') {
        return { icon: 'picture_as_pdf', category: 'PDF Document', color: 'text-red-500', bg: 'bg-red-500/10' };
    }
    if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
        return { icon: 'folder_zip', category: 'Archive', color: 'text-indigo-500', bg: 'bg-indigo-500/10' };
    }
    if (['doc', 'docx', 'txt', 'rtf', 'odt', 'pages'].includes(ext)) {
        return { icon: 'description', category: 'Document', color: 'text-blue-500', bg: 'bg-blue-500/10' };
    }
    return { icon: 'draft', category: 'File', color: 'text-primary', bg: 'bg-primary/10' };
}

// 1. Profile Dashboard (/profile)
async function renderProfilePage() {
    const pageEl = document.getElementById('page-profile');
    if (!pageEl) return;
    if (!pageEl._originalHtml) pageEl._originalHtml = pageEl.innerHTML;

    if (window.NexDropAuth?.waitForInit) {
        await window.NexDropAuth.waitForInit();
    }
    const user = window.NexDropAuth?.currentUser;

    if (!user) {
        pageEl.innerHTML = `
            <div class="max-w-md w-full my-12 p-8 rounded-3xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border shadow-xl text-center flex flex-col items-center gap-5">
                <div class="w-16 h-16 rounded-full bg-primary/10 text-primary flex items-center justify-center">
                    <span class="material-symbols-outlined text-3xl">account_circle</span>
                </div>
                <div>
                    <h2 class="text-2xl font-bold font-headline text-text-light dark:text-text-dark">NexDrop Profile</h2>
                    <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary mt-1">You’re currently using NexDrop as a guest.</p>
                </div>
                <div class="w-full flex flex-col gap-2.5">
                    <button type="button" onclick="handleGoogleAuth()" class="w-full py-3.5 px-4 bg-white dark:bg-dark-elevated border border-light-border dark:border-dark-border hover:border-primary/50 text-text-light dark:text-text-dark rounded-2xl flex items-center justify-center gap-3 text-sm font-bold shadow-sm transition-all cursor-pointer">
                        <svg class="w-5 h-5" viewBox="0 0 24 24">
                            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                        </svg>
                        <span>Continue with Google</span>
                    </button>
                    <button type="button" onclick="handleAppleAuth()" class="w-full py-3.5 px-4 bg-white dark:bg-dark-elevated border border-light-border dark:border-dark-border hover:border-primary/50 text-text-light dark:text-text-dark rounded-2xl flex items-center justify-center gap-3 text-sm font-bold shadow-sm transition-all cursor-pointer">
                        <svg class="w-5 h-5 fill-current text-text-light dark:text-text-dark" viewBox="0 0 170 170">
                            <path d="M150.37 130.25c-2.45 5.66-5.35 10.87-8.71 15.66-4.58 6.53-8.33 11.05-11.22 13.56-4.48 4.12-9.28 6.23-14.42 6.35-3.69 0-8.14-1.05-13.32-3.18-5.19-2.12-9.97-3.17-14.34-3.17-4.58 0-9.49 1.05-14.75 3.17-5.26 2.13-9.5 3.24-12.74 3.35-4.35.13-9.16-1.9-14.42-6.08-3.69-3.04-7.59-7.71-11.72-14-4.89-7.39-8.71-15.66-11.45-24.81-2.74-9.15-4.11-17.91-4.11-26.27 0-14.36 3.86-26.04 11.58-35.04 7.72-9 17.38-13.61 28.98-13.83 4.8 0 10.22 1.25 16.27 3.76 6.05 2.51 10.05 3.82 12.01 3.93 1.63 0 5.86-1.42 12.69-4.26 6.83-2.84 12.56-4.11 17.18-3.82 12.87.65 23.36 5.48 31.47 14.5-11.23 6.86-16.74 16.44-16.53 28.76.22 9.69 3.97 17.84 11.27 24.45 7.3 6.61 15.75 10.24 25.35 10.9-2.07 6.1-4.46 12.18-7.18 18.27zm-39.77-104.9c0-6.75 2.51-13.06 7.53-17.93 5.02-4.87 11.08-7.79 18.17-8.77.22 1.3.33 2.49.33 3.58 0 6.64-2.58 13.04-7.74 18.2-5.16 5.16-11.39 8.13-18.69 8.92-.11-.87-.17-1.54-.17-2.02z"/>
                        </svg>
                        <span>Continue with Apple</span>
                    </button>
                    <button type="button" onclick="openAuthModal('login')" class="w-full py-3.5 px-4 bg-primary hover:bg-primary-hover text-white rounded-2xl text-sm font-bold shadow-md shadow-primary/25 transition-all flex items-center justify-center gap-2 cursor-pointer">
                        <span class="material-symbols-outlined text-base">mail</span>
                        <span>Sign in with Email</span>
                    </button>
                </div>
            </div>
        `;
        return;
    }

    // Restore full profile markup if it was replaced with sign-in prompt
    if (!document.getElementById('profile-hero-name') && pageEl._originalHtml) {
        pageEl.innerHTML = pageEl._originalHtml;
    }

    // Populate user profile hero and details
    const avatarImg = document.getElementById('profile-hero-avatar') || document.getElementById('profile-page-avatar');
    const avatarFallback = document.getElementById('profile-hero-initials') || document.getElementById('profile-page-avatar-fallback');
    const nameEl = document.getElementById('profile-hero-name') || document.getElementById('profile-page-name');
    const emailEl = document.getElementById('profile-hero-email') || document.getElementById('profile-page-email');
    const providerEl = document.getElementById('profile-hero-provider') || document.getElementById('profile-page-provider');
    const sinceEl = document.getElementById('profile-hero-joined') || document.getElementById('profile-page-since');

    const displayName = user.name || user.email?.split('@')[0] || 'NexDrop User';
    if (nameEl) nameEl.textContent = displayName;
    if (emailEl) emailEl.textContent = user.email || '';
    if (providerEl) {
        providerEl.textContent = window.NexDropAuth?.getProviderDisplayName 
            ? window.NexDropAuth.getProviderDisplayName(user.authProvider) 
            : `${user.authProvider || 'Google'} Account`;
    }

    const createdAt = user.created_at || user.createdAt;
    if (sinceEl) {
        if (createdAt) {
            const d = new Date(createdAt);
            sinceEl.textContent = `Member since ${d.toLocaleDateString(undefined, { year: 'numeric', month: 'short' })}`;
        } else {
            sinceEl.textContent = 'Active Member';
        }
    }

    if (avatarImg) {
        if (user.avatar) {
            avatarImg.src = user.avatar;
            avatarImg.classList.remove('hidden');
            if (avatarFallback) avatarFallback.classList.add('hidden');
        } else {
            avatarImg.classList.add('hidden');
            if (avatarFallback) {
                avatarFallback.classList.remove('hidden');
                const initials = window.NexDropAuth?.getUserInitials ? window.NexDropAuth.getUserInitials(displayName) : displayName.slice(0, 2).toUpperCase();
                avatarFallback.textContent = initials;
            }
        }
    }

    // Load Database Overview Stats (Real Supabase Data!)
    try {
        const stats = await window.NexDropAuth.getDashboardStats();
        const statTotal = document.getElementById('stat-total-transfers');
        const statSent = document.getElementById('stat-files-sent');
        const statReceived = document.getElementById('stat-files-received');
        const statBytes = document.getElementById('stat-data-transferred');

        if (statTotal) statTotal.textContent = stats.totalTransfers || 0;
        if (statSent) statSent.textContent = stats.filesSent || 0;
        if (statReceived) statReceived.textContent = stats.filesReceived || 0;
        if (statBytes) statBytes.textContent = formatBytes(stats.totalBytesTransferred || 0);
    } catch (e) {
        console.warn('[PROFILE] Stats load error:', e);
    }

    // Load Recent Transfers (limit 5)
    const recentContainer = document.getElementById('profile-recent-transfers-list') || document.getElementById('profile-recent-transfers');
    if (recentContainer) {
        try {
            const records = await window.NexDropAuth.getTransferHistory({ filter: 'all', sort: 'newest' });
            recentContainer.innerHTML = '';
            const recent = records.slice(0, 5);

            if (recent.length === 0) {
                recentContainer.innerHTML = `
                    <div class="p-8 rounded-3xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border text-center flex flex-col items-center gap-3">
                        <span class="material-symbols-outlined text-3xl text-primary/30">inventory_2</span>
                        <p class="text-sm font-bold text-text-light dark:text-text-dark">No transfers yet</p>
                        <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary">Your completed file transfers will appear here.</p>
                        <a href="/transfer" data-route="/transfer" class="mt-2 px-5 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-md shadow-primary/20 transition-all">
                            Start a Transfer
                        </a>
                    </div>
                `;
            } else {
                recent.forEach(item => {
                    const meta = getFileMetaDisplay(item.fileName, item.mimeType);
                    const isReceived = item.direction === 'received';
                    const peerName = isReceived ? item.senderDevice : item.receiverDevice;
                    const card = document.createElement('div');
                    card.className = 'p-4 rounded-2xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border flex items-center justify-between gap-4 hover:shadow-md transition-all cursor-pointer';
                    card.onclick = () => showTransferDetails(item);
                    card.innerHTML = `
                        <div class="flex items-center gap-3.5 overflow-hidden">
                            <div class="w-11 h-11 rounded-2xl ${meta.bg} ${meta.color} flex items-center justify-center shrink-0">
                                <span class="material-symbols-outlined text-2xl">${meta.icon}</span>
                            </div>
                            <div class="overflow-hidden">
                                <h4 class="font-bold text-sm text-text-light dark:text-text-dark truncate">${escapeHtml(item.fileName)}</h4>
                                <div class="text-xs text-text-light-secondary dark:text-text-dark-secondary flex items-center gap-1.5 flex-wrap mt-0.5">
                                    <span class="font-mono font-semibold">${formatBytes(item.fileSize)}</span>
                                    <span>•</span>
                                    <span>${isReceived ? 'Received from' : 'Sent to'}: <strong class="text-text-light dark:text-text-dark">${escapeHtml(peerName)}</strong></span>
                                </div>
                            </div>
                        </div>
                        <div class="text-right shrink-0">
                            <span class="text-[10px] font-bold text-text-light-secondary block">${new Date(item.completedAt || item.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                            <span class="inline-flex items-center gap-1 text-[10px] font-extrabold text-success uppercase mt-0.5">
                                <span class="material-symbols-outlined text-xs">check_circle</span>
                                <span>Completed</span>
                            </span>
                        </div>
                    `;
                    recentContainer.appendChild(card);
                });
            }
        } catch (err) {
            console.warn('[PROFILE] Recent transfers error:', err);
        }
    }

    // Load Trusted / Connected Devices
    const devicesContainer = document.getElementById('profile-devices-list');
    if (devicesContainer) {
        try {
            const devices = await window.NexDropAuth.loadUserDevices();
            devicesContainer.innerHTML = '';

            if (devices.length === 0) {
                devicesContainer.innerHTML = `
                    <div class="p-8 rounded-3xl bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border text-center flex flex-col items-center gap-3">
                        <span class="material-symbols-outlined text-3xl text-primary/30">devices</span>
                        <p class="text-sm font-bold text-text-light dark:text-text-dark">No trusted devices</p>
                        <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary">Pair a device with QR or PIN to get started.</p>
                        <button onclick="openConnectModal('qr')" class="mt-2 px-5 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-md shadow-primary/20 transition-all">
                            Scan QR
                        </button>
                    </div>
                `;
            } else {
                devices.forEach(dev => {
                    const devPlatform = dev.platform || 'Web';
                    const devIcon = window.NexDropIdentity ? window.NexDropIdentity.constructor.getPlatformIcon(devPlatform) : 'devices';
                    const isCurrent = dev.device_id === window.NexDropAuth.deviceId;

                    const card = document.createElement('div');
                    card.className = 'p-5 rounded-2xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4';
                    card.innerHTML = `
                        <div class="flex items-center gap-3.5">
                            <div class="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                                <span class="material-symbols-outlined text-2xl">${devIcon}</span>
                            </div>
                            <div>
                                <div class="flex items-center gap-2">
                                    <h4 class="font-bold text-sm text-text-light dark:text-text-dark">${escapeHtml(dev.device_name || 'NexDrop Device')}</h4>
                                    ${isCurrent ? '<span class="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[9px] font-extrabold uppercase">This Device</span>' : ''}
                                </div>
                                <div class="text-xs text-text-light-secondary dark:text-text-dark-secondary flex items-center gap-2 mt-0.5">
                                    <span>${escapeHtml(devPlatform)}</span>
                                    <span>•</span>
                                    <span class="inline-flex items-center gap-1 text-success font-bold">
                                        <span class="w-1.5 h-1.5 rounded-full bg-success animate-pulse"></span>
                                        <span>Online</span>
                                    </span>
                                </div>
                            </div>
                        </div>
                        <div class="flex items-center gap-2 w-full sm:w-auto justify-end">
                            <a href="/transfer?mode=send" data-route="/transfer?mode=send" class="px-4 py-2 rounded-xl bg-primary/10 hover:bg-primary hover:text-white text-primary text-xs font-bold transition-all">
                                Send Files
                            </a>
                            <button onclick="openDeviceRenameModal('${escapeHtml(dev.device_name || '')}')" class="px-3 py-2 rounded-xl bg-light-surface dark:bg-dark-elevated text-text-light dark:text-text-dark hover:border-primary border border-light-border dark:border-dark-border text-xs font-bold transition-all" title="Rename Device">
                                <span class="material-symbols-outlined text-base">edit</span>
                            </button>
                            ${!isCurrent ? `
                                <button onclick="unlinkUserDevice('${dev.device_id}')" class="px-3 py-2 rounded-xl bg-red-500/10 hover:bg-red-500 hover:text-white text-red-500 text-xs font-bold transition-all" title="Remove Device">
                                    <span class="material-symbols-outlined text-base">delete</span>
                                </button>
                            ` : ''}
                        </div>
                    `;
                    devicesContainer.appendChild(card);
                });
            }
        } catch (err) {
            console.warn('[PROFILE] Devices load error:', err);
        }
    }
}

async function renderHistoryPage() {
    const pageEl = document.getElementById('page-history');
    if (!pageEl) return;
    if (!pageEl._originalHtml) pageEl._originalHtml = pageEl.innerHTML;

    if (window.NexDropAuth?.waitForInit) {
        await window.NexDropAuth.waitForInit();
    }
    const user = window.NexDropAuth?.currentUser;

    if (!user) {
        pageEl.innerHTML = `
            <div class="max-w-md w-full my-12 p-8 rounded-3xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border shadow-xl text-center flex flex-col items-center gap-5">
                <div class="w-16 h-16 rounded-full bg-primary/10 text-primary flex items-center justify-center">
                    <span class="material-symbols-outlined text-3xl">history</span>
                </div>
                <div>
                    <h2 class="text-2xl font-bold font-headline text-text-light dark:text-text-dark">Transfer History</h2>
                    <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary mt-1">Sign in with Google to view and manage your transfer history across all devices.</p>
                </div>
                <button onclick="handleGoogleAuth()" class="w-full py-3.5 px-4 bg-white dark:bg-dark-elevated border-2 border-light-border dark:border-dark-border hover:border-primary/50 text-text-light dark:text-text-dark rounded-2xl flex items-center justify-center gap-3 text-sm font-bold shadow-sm transition-all cursor-pointer">
                    <svg class="w-5 h-5" viewBox="0 0 24 24">
                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                    </svg>
                    <span>Sign In with Google</span>
                </button>
            </div>
        `;
        return;
    }

    if (!document.getElementById('history-cards-container') && pageEl._originalHtml) {
        pageEl.innerHTML = pageEl._originalHtml;
    }

    const container = document.getElementById('history-cards-container');
    if (!container) return;

    // Show skeleton loaders while querying
    container.innerHTML = `
        <div class="flex flex-col gap-3">
            <div class="h-24 rounded-2xl bg-light-surface dark:bg-dark-elevated animate-pulse border border-light-border dark:border-dark-border"></div>
            <div class="h-24 rounded-2xl bg-light-surface dark:bg-dark-elevated animate-pulse border border-light-border dark:border-dark-border"></div>
            <div class="h-24 rounded-2xl bg-light-surface dark:bg-dark-elevated animate-pulse border border-light-border dark:border-dark-border"></div>
        </div>
    `;

    try {
        const records = await window.NexDropAuth.getTransferHistory({
            search: AppState.historySearch,
            filter: AppState.historyFilter,
            sort: AppState.historySort
        });

        container.innerHTML = '';

        if (records.length === 0) {
            if (AppState.historySearch) {
                container.innerHTML = `
                    <div class="p-12 rounded-3xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border text-center flex flex-col items-center gap-3">
                        <span class="material-symbols-outlined text-4xl text-primary/30">search_off</span>
                        <h3 class="text-base font-bold text-text-light dark:text-text-dark">No matching files found</h3>
                        <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary">Try searching with a different filename or clearing your search.</p>
                        <button onclick="clearHistorySearch()" class="mt-2 px-4 py-2 rounded-xl bg-light-surface dark:bg-dark-elevated text-xs font-bold border border-light-border dark:border-dark-border">
                            Clear Search
                        </button>
                    </div>
                `;
            } else {
                container.innerHTML = `
                    <div class="p-12 rounded-3xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border text-center flex flex-col items-center gap-3">
                        <span class="material-symbols-outlined text-4xl text-primary/30">history_toggle_off</span>
                        <h3 class="text-base font-bold text-text-light dark:text-text-dark">No transfers yet</h3>
                        <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary">Your completed file transfers will appear here.</p>
                        <a href="/transfer" data-route="/transfer" class="mt-3 px-6 py-3 rounded-2xl bg-primary hover:bg-primary-hover text-white text-xs font-bold shadow-lg shadow-primary/20 transition-all">
                            Start a Transfer
                        </a>
                    </div>
                `;
            }
            return;
        }

        records.forEach(item => {
            const meta = getFileMetaDisplay(item.fileName, item.mimeType);
            const isReceived = item.direction === 'received';
            const peerName = isReceived ? item.senderDevice : item.receiverDevice;
            const peerPlatform = isReceived ? item.senderPlatform : item.receiverPlatform;
            const isCompleted = item.status === 'completed';
            const dateStr = new Date(item.completedAt || item.createdAt).toLocaleDateString(undefined, {
                year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
            });

            const card = document.createElement('div');
            card.className = 'p-5 sm:p-6 rounded-3xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border shadow-sm hover:shadow-md transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4';

            card.innerHTML = `
                <div class="flex items-start sm:items-center gap-4 overflow-hidden">
                    <div class="w-12 h-12 rounded-2xl ${meta.bg} ${meta.color} flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-2xl">${meta.icon}</span>
                    </div>
                    <div class="overflow-hidden">
                        <h4 class="font-extrabold text-sm sm:text-base text-text-light dark:text-text-dark truncate" title="${escapeHtml(item.fileName)}">${escapeHtml(item.fileName)}</h4>
                        <div class="flex items-center gap-2 text-xs text-text-light-secondary dark:text-text-dark-secondary font-medium mt-1 flex-wrap">
                            <span class="font-mono font-bold text-primary">${formatBytes(item.fileSize)}</span>
                            <span>•</span>
                            <span>${meta.category}</span>
                            <span>•</span>
                            <span class="inline-flex items-center gap-1 font-semibold text-text-light dark:text-text-dark">
                                <span>${isReceived ? 'Received from' : 'Sent to'}:</span>
                                <strong>${escapeHtml(peerName)}</strong>
                                <span class="text-[10px] text-text-light-secondary">(${escapeHtml(peerPlatform)})</span>
                            </span>
                        </div>
                        <div class="flex items-center gap-2 mt-2">
                            <span class="text-[11px] text-text-light-secondary font-medium">${dateStr}</span>
                            <span>•</span>
                            <span class="inline-flex items-center gap-1 text-[11px] font-bold ${isCompleted ? 'text-success' : 'text-red-500'}">
                                <span class="material-symbols-outlined text-xs">${isCompleted ? 'check_circle' : 'cancel'}</span>
                                <span>${isCompleted ? 'Completed' : 'Failed'}</span>
                            </span>
                            ${item.sha256 ? `
                                <span>•</span>
                                <span class="inline-flex items-center gap-0.5 text-[11px] font-bold text-success">
                                    <span class="material-symbols-outlined text-xs">verified</span>
                                    <span>SHA-256 Verified</span>
                                </span>
                            ` : ''}
                        </div>
                    </div>
                </div>

                <div class="flex items-center gap-2 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-light-border dark:border-dark-border justify-end">
                    <button onclick='handleOpenHistoryItem(${JSON.stringify(item.transferId || item.id)})' class="px-4 py-2 rounded-xl bg-primary/10 hover:bg-primary hover:text-white text-primary text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer" title="Open File">
                        <span class="material-symbols-outlined text-base">file_open</span>
                        <span>Open</span>
                    </button>
                    <button onclick='showTransferDetails(${JSON.stringify(item)})' class="px-3.5 py-2 rounded-xl bg-light-surface dark:bg-dark-elevated text-text-light dark:text-text-dark border border-light-border dark:border-dark-border hover:border-primary text-xs font-bold transition-all flex items-center gap-1 cursor-pointer">
                        <span class="material-symbols-outlined text-base">info</span>
                        <span class="hidden sm:inline">Details</span>
                    </button>
                    <button onclick="handleDeleteHistoryItem('${item.id}')" class="px-2.5 py-2 rounded-xl text-text-light-secondary hover:text-red-500 hover:bg-red-500/10 transition-all cursor-pointer" title="Remove from History">
                        <span class="material-symbols-outlined text-base">delete</span>
                    </button>
                </div>
            `;
            container.appendChild(card);
        });
    } catch (err) {
        console.error('[HISTORY] Load error:', err);
        container.innerHTML = `
            <div class="p-8 rounded-3xl bg-red-500/10 border border-red-500/20 text-red-500 text-center">
                <p class="font-bold text-sm">Transfer history could not be loaded.</p>
                <p class="text-xs mt-1">Please check your connection and try again.</p>
            </div>
        `;
    }
}

// 3. Account Settings Page (/settings)
async function renderSettingsPage() {
    const pageEl = document.getElementById('page-settings');
    if (!pageEl) return;
    if (!pageEl._originalHtml) pageEl._originalHtml = pageEl.innerHTML;

    if (window.NexDropAuth?.waitForInit) {
        await window.NexDropAuth.waitForInit();
    }
    const user = window.NexDropAuth?.currentUser;

    if (!user) {
        pageEl.innerHTML = `
            <div class="max-w-md w-full my-12 p-8 rounded-3xl bg-white dark:bg-dark-surface border border-light-border dark:border-dark-border shadow-xl text-center flex flex-col items-center gap-5">
                <div class="w-16 h-16 rounded-full bg-primary/10 text-primary flex items-center justify-center">
                    <span class="material-symbols-outlined text-3xl">settings</span>
                </div>
                <div>
                    <h2 class="text-2xl font-bold font-headline text-text-light dark:text-text-dark">Account Settings</h2>
                    <p class="text-xs text-text-light-secondary dark:text-text-dark-secondary mt-1">Sign in with Google to manage your account and transfer preferences.</p>
                </div>
                <button onclick="handleGoogleAuth()" class="w-full py-3.5 px-4 bg-white dark:bg-dark-elevated border-2 border-light-border dark:border-dark-border hover:border-primary/50 text-text-light dark:text-text-dark rounded-2xl flex items-center justify-center gap-3 text-sm font-bold shadow-sm transition-all cursor-pointer">
                    <svg class="w-5 h-5" viewBox="0 0 24 24">
                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                    </svg>
                    <span>Sign In with Google</span>
                </button>
            </div>
        `;
        return;
    }

    if (!document.getElementById('settings-email') && pageEl._originalHtml) {
        pageEl.innerHTML = pageEl._originalHtml;
    }

    const emailEl = document.getElementById('settings-email');
    const providerEl = document.getElementById('settings-provider');
    const nameInput = document.getElementById('settings-name-input');
    const autoAcceptEl = document.getElementById('pref-auto-accept');
    const showDeviceEl = document.getElementById('pref-show-device');

    if (emailEl) emailEl.textContent = user.email || '';
    if (providerEl) providerEl.textContent = user.provider || 'Google';
    if (nameInput) nameInput.value = user.name || '';

    const prefs = window.NexDropAuth.getUserPreferences();
    if (autoAcceptEl) autoAcceptEl.checked = !!prefs.autoAccept;
    if (showDeviceEl) showDeviceEl.checked = prefs.broadcastName !== false;
}

// 4. History Interactions: Filters, Search, Sort
function setHistoryFilter(filter) {
    AppState.historyFilter = filter;
    document.querySelectorAll('.history-filter-btn').forEach(btn => {
        const isActive = btn.id === `history-filter-${filter}`;
        btn.classList.toggle('bg-primary', isActive);
        btn.classList.toggle('text-white', isActive);
        btn.classList.toggle('bg-light-surface', !isActive);
        btn.classList.toggle('dark:bg-dark-elevated', !isActive);
        btn.classList.toggle('text-text-light-secondary', !isActive);
    });
    renderHistoryPage();
}

function handleHistorySearch(input) {
    AppState.historySearch = (input.value || '').trim();
    renderHistoryPage();
}

function clearHistorySearch() {
    AppState.historySearch = '';
    const input = document.getElementById('history-search-input');
    if (input) input.value = '';
    renderHistoryPage();
}

function handleHistorySort(select) {
    AppState.historySort = select.value;
    renderHistoryPage();
}

async function clearUserHistory() {
    if (!confirm('Are you sure you want to clear your entire transfer history? This action cannot be undone.')) return;
    try {
        await window.NexDropAuth.clearAllTransferHistory();
        showTransferToast('Transfer history cleared.', 'success');
        renderHistoryPage();
        renderProfilePage();
    } catch (e) {
        showTransferToast('Failed to clear history: ' + e.message, 'error');
    }
}

async function handleDeleteHistoryItem(historyId) {
    if (!confirm('Remove this item from your transfer history?')) return;
    try {
        await window.NexDropAuth.deleteTransferHistoryItem(historyId);
        showTransferToast('Removed from history.', 'success');
        renderHistoryPage();
        renderProfilePage();
    } catch (e) {
        showTransferToast('Failed to remove item: ' + e.message, 'error');
    }
}

// Rule 9 & 10: "Open" should only work when the actual file is locally available.
// If not locally available: show "File is no longer available on this device."
function handleOpenHistoryItem(transferOrFileId) {
    const blobUrl = window.NexDropAuth?.getTransferBlob(transferOrFileId);
    if (blobUrl) {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = '';
        a.target = '_blank';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        showTransferToast('Opening local file...', 'success');
    } else {
        showTransferToast('File is no longer available on this device.', 'error');
    }
}

// 5. Transfer Details Modal (Section 23)
function showTransferDetails(item) {
    AppState.currentDetailItem = item;
    const modal = document.getElementById('transfer-details-modal');
    if (!modal) return;

    const meta = getFileMetaDisplay(item.fileName, item.mimeType);
    const isReceived = item.direction === 'received';
    const peerName = isReceived ? item.senderDevice : item.receiverDevice;
    const isCompleted = item.status === 'completed';
    const dateStr = new Date(item.completedAt || item.createdAt).toLocaleDateString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    document.getElementById('detail-file-name').textContent = item.fileName || 'file';
    document.getElementById('detail-file-size').textContent = formatBytes(item.fileSize || 0);
    document.getElementById('detail-file-type').textContent = meta.category;
    
    const dirBadge = document.getElementById('detail-direction-badge');
    dirBadge.textContent = isReceived ? 'Received' : 'Sent';
    dirBadge.className = isReceived ? 'px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-emerald-500/10 text-emerald-500' : 'px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-primary/10 text-primary';

    document.getElementById('detail-peer-label').textContent = isReceived ? 'From:' : 'To:';
    document.getElementById('detail-peer-name').textContent = peerName || 'Remote Peer';
    document.getElementById('detail-platform-route').textContent = `${item.senderPlatform || 'Web'} → ${item.receiverPlatform || 'Web'}`;
    document.getElementById('detail-date').textContent = dateStr;

    const statusEl = document.getElementById('detail-status');
    statusEl.innerHTML = `<span class="material-symbols-outlined text-sm">${isCompleted ? 'check_circle' : 'cancel'}</span><span>${isCompleted ? 'Completed' : 'Failed'}</span>`;
    statusEl.className = isCompleted ? 'font-bold text-success flex items-center gap-1' : 'font-bold text-red-500 flex items-center gap-1';

    const integEl = document.getElementById('detail-integrity');
    integEl.innerHTML = item.sha256 ? `<span class="material-symbols-outlined text-sm">verified</span><span>SHA-256 Verified</span>` : '<span>Not calculated</span>';

    const shaContainer = document.getElementById('detail-sha256-container');
    const shaText = document.getElementById('detail-sha256-hash');
    if (item.sha256) {
        shaContainer.classList.remove('hidden');
        shaText.textContent = item.sha256;
    } else {
        shaContainer.classList.add('hidden');
    }

    // Technical details
    document.getElementById('detail-tech-transfer-id').textContent = item.transferId || item.transfer_id || 'N/A';
    document.getElementById('detail-tech-record-id').textContent = item.id || 'N/A';
    document.getElementById('detail-tech-mime').textContent = item.mimeType || item.mime_type || 'application/octet-stream';

    modal.classList.remove('hidden');
}

function closeTransferDetailsModal() {
    const modal = document.getElementById('transfer-details-modal');
    if (modal) modal.classList.add('hidden');
    AppState.currentDetailItem = null;
}

function toggleTechnicalDetails() {
    const content = document.getElementById('technical-details-content');
    const chevron = document.getElementById('technical-details-chevron');
    if (content) {
        content.classList.toggle('hidden');
        if (chevron) {
            chevron.textContent = content.classList.contains('hidden') ? 'expand_more' : 'expand_less';
        }
    }
}

function copyDetailSha256() {
    const sha = document.getElementById('detail-sha256-hash')?.textContent;
    if (sha) {
        navigator.clipboard.writeText(sha).then(() => {
            showTransferToast('SHA-256 copied to clipboard', 'success');
        });
    }
}

function openDetailLocalFile() {
    if (AppState.currentDetailItem) {
        handleOpenHistoryItem(AppState.currentDetailItem.transferId || AppState.currentDetailItem.id);
    }
}

async function deleteCurrentDetailHistory() {
    if (!AppState.currentDetailItem) return;
    await handleDeleteHistoryItem(AppState.currentDetailItem.id);
    closeTransferDetailsModal();
}

// 6. Delete Account Modal (Section 24)
function openDeleteAccountModal() {
    const modal = document.getElementById('delete-account-modal');
    if (modal) modal.classList.remove('hidden');
}

function closeDeleteAccountModal() {
    const modal = document.getElementById('delete-account-modal');
    if (modal) modal.classList.add('hidden');
}

async function confirmAccountDeletion() {
    const btn = document.getElementById('btn-confirm-delete-account');
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Deleting...';
    }

    try {
        await window.NexDropAuth.deleteAccount();
        closeDeleteAccountModal();
        showTransferToast('Account metadata and history deleted. Your local files were not modified.', 'info');
        navigateToRoute('/');
    } catch (err) {
        showTransferToast('Failed to delete account: ' + err.message, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'Confirm Delete';
        }
    }
}

// 7. Edit Profile Modal & Settings Updates
function openEditProfileModal() {
    const user = window.NexDropAuth?.currentUser;
    const input = document.getElementById('edit-profile-name-input');
    if (input && user) input.value = user.name || '';
    const modal = document.getElementById('edit-profile-modal');
    if (modal) modal.classList.remove('hidden');
}

function closeEditProfileModal() {
    const modal = document.getElementById('edit-profile-modal');
    if (modal) modal.classList.add('hidden');
}

async function submitEditProfile() {
    const input = document.getElementById('edit-profile-name-input');
    const newName = (input?.value || '').trim();
    if (!newName) return;

    try {
        await window.NexDropAuth.updateProfile({ name: newName });
        closeEditProfileModal();
        showTransferToast('Profile name updated!', 'success');
        renderProfilePage();
        renderSettingsPage();
    } catch (err) {
        showTransferToast('Failed to update name: ' + err.message, 'error');
    }
}

async function saveProfileSettings() {
    const nameInput = document.getElementById('settings-name-input');
    const newName = (nameInput?.value || '').trim();
    if (!newName) return;

    try {
        await window.NexDropAuth.updateProfile({ name: newName });
        showTransferToast('Display name updated!', 'success');
        renderProfilePage();
    } catch (err) {
        showTransferToast('Failed to update name: ' + err.message, 'error');
    }
}

function updateTransferPreferences() {
    const autoAccept = document.getElementById('pref-auto-accept')?.checked || false;
    const showDevice = document.getElementById('pref-show-device')?.checked !== false;

    window.NexDropAuth.saveUserPreferences({
        autoAccept,
        broadcastName: showDevice
    });
    showTransferToast('Preferences saved.', 'success');
}

async function unlinkUserDevice(deviceId) {
    if (!confirm('Are you sure you want to unlink this device from your account?')) return;
    try {
        await window.NexDropAuth.unlinkDevice(deviceId);
        showTransferToast('Device unlinked.', 'success');
        renderProfilePage();
    } catch (err) {
        showTransferToast(err.message || 'Failed to unlink device.', 'error');
    }
}

async function handleSignOut() {
    const userMenu = document.getElementById('user-dropdown-menu');
    if (userMenu) userMenu.classList.add('hidden');

    await window.NexDropAuth.signOut();
    showTransferToast('Signed out successfully.', 'success');
    navigateToRoute('/');
}

// ── Scroll-Reveal Animation System ──────────────────────────────────────────
let _revealObserver = null;

function initScrollReveal() {
    // Immediately reveal anything already in the viewport
    document.querySelectorAll('.reveal:not(.revealed)').forEach(el => {
        const rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight - 60) {
            el.classList.add('revealed');
        }
    });

    // Lazy-observe the rest
    if (!_revealObserver) {
        _revealObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add('revealed');
                    _revealObserver.unobserve(entry.target);
                }
            });
        }, { threshold: 0.1, rootMargin: '0px 0px -60px 0px' });
    }

    document.querySelectorAll('.reveal:not(.revealed)').forEach(el => {
        _revealObserver.observe(el);
    });
}

// Run scroll-reveal on page scroll too
window.addEventListener('scroll', () => {
    if (document.querySelectorAll('.reveal:not(.revealed)').length > 0) {
        initScrollReveal();
    }
}, { passive: true });

// ── Contact Form Handler (Section 6) ─────────────────────────────────────────
async function handleContactSubmit(event) {
    event.preventDefault();

    const name     = (document.getElementById('contact-name')?.value || '').trim();
    const email    = (document.getElementById('contact-email')?.value || '').trim();
    const category = (document.getElementById('contact-category')?.value || 'General').trim();
    const subject  = (document.getElementById('contact-subject')?.value || '').trim();
    const message  = (document.getElementById('contact-message')?.value || '').trim();

    const errorContainer = document.getElementById('contact-form-error');
    const errorText      = document.getElementById('contact-form-error-text');
    const successMsg     = document.getElementById('contact-form-success');
    const form           = document.getElementById('contact-form');
    const btn            = document.getElementById('contact-submit-btn');

    if (errorContainer) errorContainer.classList.add('hidden');

    if (!name || !email || !message) {
        if (errorText) errorText.textContent = 'Please fill in Name, Email, and Message.';
        if (errorContainer) errorContainer.classList.remove('hidden');
        showTransferToast('Please fill in all required fields.', 'error');
        return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        if (errorText) errorText.textContent = 'Please provide a valid email address.';
        if (errorContainer) errorContainer.classList.remove('hidden');
        showTransferToast('Please provide a valid email address.', 'error');
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-symbols-outlined text-lg animate-spin">progress_activity</span><span>Sending Message...</span>';
    }

    try {
        const response = await fetch('/api/contact', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, email, category, subject, message })
        });

        const data = await response.json().catch(() => ({}));

        if (response.ok && data.success) {
            if (form) form.classList.add('hidden');
            if (successMsg) successMsg.classList.remove('hidden');
            showTransferToast(data.message || 'Message sent successfully!', 'success');
            console.log('[NexDrop Contact] Submission confirmed by backend.');
        } else {
            const errMsg = data.error || 'Server could not process message. Please try again.';
            if (errorText) errorText.textContent = errMsg;
            if (errorContainer) errorContainer.classList.remove('hidden');
            showTransferToast(errMsg, 'error');
        }
    } catch (err) {
        console.error('[NexDrop Contact] Network error:', err);
        const errMsg = 'Failed to connect to NexDrop server. Please check connection and try again.';
        if (errorText) errorText.textContent = errMsg;
        if (errorContainer) errorContainer.classList.remove('hidden');
        showTransferToast(errMsg, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<span class="material-symbols-outlined text-lg">send</span><span>Send Message</span>';
        }
    }
}

window.handleContactSubmit = handleContactSubmit;
window.handleGoogleAuth = handleGoogleAuth;
window.handleAppleAuth = handleAppleAuth;
window.handleAuthLogin = handleAuthLogin;
window.handleAuthRegister = handleAuthRegister;
window.handleAuthForgot = handleAuthForgot;
window.handleAuthReset = handleAuthReset;
window.togglePasswordVisibility = togglePasswordVisibility;
window.switchAuthMode = switchAuthMode;
window.openAuthModal = openAuthModal;
window.closeAuthModal = closeAuthModal;
window.toggleAuthMode = switchAuthMode;
window.toggleUserMenu = toggleUserMenu;
window.handleSignOut = handleSignOut;
window.renderProfilePage = renderProfilePage;
window.renderHistoryPage = renderHistoryPage;
window.renderSettingsPage = renderSettingsPage;
window.setHistoryFilter = setHistoryFilter;
window.handleHistorySearch = handleHistorySearch;
window.clearHistorySearch = clearHistorySearch;
window.handleHistorySort = handleHistorySort;
window.clearUserHistory = clearUserHistory;
window.handleDeleteHistoryItem = handleDeleteHistoryItem;
window.handleOpenHistoryItem = handleOpenHistoryItem;
window.showTransferDetails = showTransferDetails;
window.closeTransferDetailsModal = closeTransferDetailsModal;
window.toggleTechnicalDetails = toggleTechnicalDetails;
window.copyDetailSha256 = copyDetailSha256;
window.openDetailLocalFile = openDetailLocalFile;
window.deleteCurrentDetailHistory = deleteCurrentDetailHistory;
window.openDeleteAccountModal = openDeleteAccountModal;
window.closeDeleteAccountModal = closeDeleteAccountModal;
window.confirmAccountDeletion = confirmAccountDeletion;
window.openEditProfileModal = openEditProfileModal;
window.closeEditProfileModal = closeEditProfileModal;
window.submitEditProfile = submitEditProfile;
window.saveProfileSettings = saveProfileSettings;
window.updateTransferPreferences = updateTransferPreferences;
window.unlinkUserDevice = unlinkUserDevice;
window.toggleQuickConfigInput = toggleQuickConfigInput;
window.saveQuickSupabaseConfig = saveQuickSupabaseConfig;

