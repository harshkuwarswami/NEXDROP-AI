/**
 * NexDrop Memory-Safe Temporary Chunk Store
 * 
 * Uses IndexedDB to store transfer chunks in bounded batches (e.g. 1 MiB blocks).
 * Prevents memory blowouts and GC freezes when transferring files from 100 MB to 1 GB+
 * on mobile browsers (Android Chrome, iOS Safari) and desktop browsers.
 * 
 * Fallback to bounded in-memory Blob storage if IndexedDB is disabled or in test environments.
 */

class NexDropChunkStore {
    constructor() {
        this.dbName = 'NexDropTransferDB';
        this.dbVersion = 1;
        this.storeName = 'transfer_chunks';
        this.db = null;
        this.isSupported = typeof indexedDB !== 'undefined';
        this.fallbackStore = new Map(); // key -> Blob | Uint8Array
        this.initPromise = null;
    }

    async init() {
        if (!this.isSupported) {
            return false;
        }
        if (this.db) {
            return true;
        }
        if (this.initPromise) {
            return this.initPromise;
        }

        this.initPromise = new Promise((resolve) => {
            try {
                const request = indexedDB.open(this.dbName, this.dbVersion);

                request.onupgradeneeded = (event) => {
                    const db = event.target.result;
                    if (!db.objectStoreNames.contains(this.storeName)) {
                        const store = db.createObjectStore(this.storeName, { keyPath: 'key' });
                        store.createIndex('transferId', 'transferId', { unique: false });
                    }
                };

                request.onsuccess = (event) => {
                    this.db = event.target.result;
                    resolve(true);
                };

                request.onerror = (err) => {
                    console.warn('[ChunkStore] IndexedDB failed to open, using memory fallback:', err);
                    this.isSupported = false;
                    resolve(false);
                };
            } catch (err) {
                console.warn('[ChunkStore] IndexedDB open exception, using fallback:', err);
                this.isSupported = false;
                resolve(false);
            }
        });

        return this.initPromise;
    }

    getKey(transferId, fileId, batchIndex) {
        return `${transferId}::${fileId}::${batchIndex}`;
    }

    /**
     * Saves a chunk batch (Uint8Array or Blob) to storage.
     */
    async saveBatch(transferId, fileId, batchIndex, data) {
        await this.init();
        const key = this.getKey(transferId, fileId, batchIndex);

        // Convert Uint8Array to Blob to leverage browser disk-backed blob storage
        const blobData = (data instanceof Blob)
            ? data
            : new Blob([data], { type: 'application/octet-stream' });

        if (!this.isSupported || !this.db) {
            this.fallbackStore.set(key, blobData);
            return true;
        }

        return new Promise((resolve, reject) => {
            try {
                const tx = this.db.transaction([this.storeName], 'readwrite');
                const store = tx.objectStore(this.storeName);
                const record = {
                    key,
                    transferId,
                    fileId,
                    batchIndex,
                    data: blobData,
                    size: blobData.size,
                    timestamp: Date.now()
                };

                const req = store.put(record);
                req.onsuccess = () => resolve(true);
                req.onerror = (e) => {
                    console.warn('[ChunkStore] Error saving batch, falling back to memory:', e);
                    this.fallbackStore.set(key, blobData);
                    resolve(true);
                };
            } catch (e) {
                console.warn('[ChunkStore] Transaction error, using fallback:', e);
                this.fallbackStore.set(key, blobData);
                resolve(true);
            }
        });
    }

    /**
     * Retrieves all batches in sequence 0..totalBatches-1
     */
    async getAllBatches(transferId, fileId, totalBatches) {
        await this.init();

        if (totalBatches <= 0) return [];

        // If running in memory fallback or DB unavailable
        if (!this.isSupported || !this.db) {
            const batches = [];
            for (let i = 0; i < totalBatches; i++) {
                const key = this.getKey(transferId, fileId, i);
                const item = this.fallbackStore.get(key);
                if (!item) {
                    throw new Error(`Missing chunk batch ${i} of ${totalBatches}`);
                }
                batches.push(item);
            }
            return batches;
        }

        // Single transaction for all batches to prevent IndexedDB lock thrashing
        return new Promise((resolve, reject) => {
            try {
                const tx = this.db.transaction([this.storeName], 'readonly');
                const store = tx.objectStore(this.storeName);
                const results = new Array(totalBatches);
                let completed = 0;
                let hasFailed = false;

                for (let i = 0; i < totalBatches; i++) {
                    const key = this.getKey(transferId, fileId, i);
                    if (this.fallbackStore.has(key)) {
                        results[i] = this.fallbackStore.get(key);
                        completed++;
                        if (completed === totalBatches) resolve(results);
                        continue;
                    }

                    const req = store.get(key);
                    req.onsuccess = () => {
                        if (hasFailed) return;
                        if (!req.result || !req.result.data) {
                            // Check fallback store as backup
                            const fb = this.fallbackStore.get(key);
                            if (fb) {
                                results[i] = fb;
                            } else {
                                hasFailed = true;
                                reject(new Error(`Missing chunk batch ${i} of ${totalBatches}`));
                                return;
                            }
                        } else {
                            results[i] = req.result.data;
                        }
                        completed++;
                        if (completed === totalBatches) {
                            resolve(results);
                        }
                    };
                    req.onerror = (e) => {
                        if (hasFailed) return;
                        const fb = this.fallbackStore.get(key);
                        if (fb) {
                            results[i] = fb;
                            completed++;
                            if (completed === totalBatches) resolve(results);
                        } else {
                            hasFailed = true;
                            reject(e);
                        }
                    };
                }
            } catch (err) {
                // Fallback to memory store if transaction open throws
                const batches = [];
                for (let i = 0; i < totalBatches; i++) {
                    const key = this.getKey(transferId, fileId, i);
                    const item = this.fallbackStore.get(key);
                    if (!item) {
                        return reject(err);
                    }
                    batches.push(item);
                }
                resolve(batches);
            }
        });
    }

    /**
     * Assembles all batches into a final Blob without loading everything into an ArrayBuffer.
     */
    async assembleBlob(transferId, fileId, totalBatches, mimeType) {
        const batches = await this.getAllBatches(transferId, fileId, totalBatches);
        return new Blob(batches, { type: mimeType || 'application/octet-stream' });
    }

    /**
     * Cleans up stored chunks for a transfer or file.
     */
    async clear(transferId, fileId = null) {
        // Clear fallback
        for (const key of Array.from(this.fallbackStore.keys())) {
            if (fileId) {
                if (key.startsWith(`${transferId}::${fileId}::`)) {
                    this.fallbackStore.delete(key);
                }
            } else {
                if (key.startsWith(`${transferId}::`)) {
                    this.fallbackStore.delete(key);
                }
            }
        }

        if (!this.isSupported || !this.db) {
            return;
        }

        return new Promise((resolve) => {
            try {
                const tx = this.db.transaction([this.storeName], 'readwrite');
                const store = tx.objectStore(this.storeName);

                if (!fileId && store.indexNames.contains('transferId')) {
                    const index = store.index('transferId');
                    const req = index.openCursor(IDBKeyRange.only(transferId));
                    req.onsuccess = (e) => {
                        const cursor = e.target.result;
                        if (cursor) {
                            cursor.delete();
                            cursor.continue();
                        } else {
                            resolve();
                        }
                    };
                    req.onerror = () => resolve();
                } else {
                    // Scan and delete matching keys
                    const req = store.openCursor();
                    req.onsuccess = (e) => {
                        const cursor = e.target.result;
                        if (cursor) {
                            const key = cursor.key;
                            const match = fileId
                                ? key.startsWith(`${transferId}::${fileId}::`)
                                : key.startsWith(`${transferId}::`);
                            if (match) {
                                cursor.delete();
                            }
                            cursor.continue();
                        } else {
                            resolve();
                        }
                    };
                    req.onerror = () => resolve();
                }
            } catch (err) {
                resolve();
            }
        });
    }

    /**
     * Purges stale chunks on initialization
     */
    async purgeStale(maxAgeMs = 3600000) {
        if (!this.isSupported || !this.db) return;
        try {
            const tx = this.db.transaction([this.storeName], 'readwrite');
            const store = tx.objectStore(this.storeName);
            const cutoff = Date.now() - maxAgeMs;
            const req = store.openCursor();
            req.onsuccess = (e) => {
                const cursor = e.target.result;
                if (cursor) {
                    if (cursor.value && cursor.value.timestamp && cursor.value.timestamp < cutoff) {
                        cursor.delete();
                    }
                    cursor.continue();
                }
            };
        } catch (e) {}
    }
}

if (typeof window !== 'undefined') {
    window.NexDropChunkStore = NexDropChunkStore;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = NexDropChunkStore;
}
