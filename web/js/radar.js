/**
 * NexDrop Dynamic Peer Radar Visualizer
 * Animates real discovered peers around the central NexDrop beacon.
 * Never displays fake or static device cards.
 */

class PeerRadarVisualizer {
    constructor(containerId = 'radar-peers-container') {
        this.containerId = containerId;
        this.peers = new Map();
    }

    render(peersMap, onPeerSelect) {
        const container = document.getElementById(this.containerId);
        const emptyState = document.getElementById('radar-empty-state');
        if (!container) return;

        container.innerHTML = '';

        if (!peersMap || peersMap.size === 0) {
            if (emptyState) emptyState.classList.remove('hidden');
            return;
        }

        if (emptyState) emptyState.classList.add('hidden');

        const peerList = Array.from(peersMap.values());
        const total = peerList.length;
        const radius = 105; // px from center
        const centerX = 140;
        const centerY = 140;

        peerList.forEach((peer, index) => {
            const angle = (index * (2 * Math.PI / total)) - (Math.PI / 2);
            const x = centerX + radius * Math.cos(angle) - 36;
            const y = centerY + radius * Math.sin(angle) - 36;

            const node = document.createElement('div');
            node.className = 'absolute flex flex-col items-center cursor-pointer group transition-all duration-300 hover:scale-110 animate-in zoom-in-75 duration-200';
            node.style.left = `${x}px`;
            node.style.top = `${y}px`;
            node.onclick = () => onPeerSelect(peer);

            const icon = window.NexDropIdentity ? window.NexDropIdentity.constructor.getPlatformIcon(peer.platform) : 'devices';

            node.innerHTML = `
                <div class="relative">
                    <span class="absolute -inset-1 rounded-[1.25rem] bg-primary/20 opacity-75 animate-ping"></span>
                    <div class="w-16 h-16 rounded-[1.25rem] bg-white dark:bg-dark-surface border-2 border-primary/20 shadow-xl flex items-center justify-center text-primary group-hover:bg-primary group-hover:text-white transition-all">
                        <span class="material-symbols-outlined text-3xl font-bold">${icon}</span>
                    </div>
                </div>
                <div class="mt-2 flex flex-col items-center">
                    <span class="px-3 py-1 rounded-full bg-light-surface dark:bg-dark-elevated border border-light-border dark:border-dark-border text-[10px] font-extrabold text-text-light dark:text-text-dark truncate max-w-[110px] shadow-sm uppercase tracking-wider">${peer.name}</span>
                    <span class="text-[9px] text-success font-extrabold mt-0.5 uppercase tracking-widest">Ready</span>
                </div>
            `;

            container.appendChild(node);
        });
    }
}

window.NexDropRadar = new PeerRadarVisualizer();
