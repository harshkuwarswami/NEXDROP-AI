/**
 * NexDrop Memory-Safe Streaming SHA-256 Implementation (RFC 6234)
 * 
 * Provides:
 * - Constant O(1) memory usage regardless of file size (10 KB to 10 GB+)
 * - Incremental update(chunk) processing per 64 KiB frame
 * - Native Web Crypto acceleration when window.isSecureContext && crypto.subtle is present
 * - Reliable pure-JS streaming fallback for HTTP LAN development (e.g. Android Chrome on http://192.168.x.x:4000)
 */

class NexDropSha256 {
    constructor() {
        this.reset();
    }

    reset() {
        // Initial hash state (RFC 6234)
        this.h0 = 0x6a09e667;
        this.h1 = 0xbb67ae85;
        this.h2 = 0x3c6ef372;
        this.h3 = 0xa54ff53a;
        this.h4 = 0x510e527f;
        this.h5 = 0x9b05688c;
        this.h6 = 0x1f83d9ab;
        this.h7 = 0x5be0cd19;

        this.block = new Uint8Array(64);
        this.blockLength = 0;
        this.totalBytes = 0;
        this.isFinalized = false;
        this.finalHex = null;
    }

    /**
     * Incrementally updates hash with a chunk of binary data (Uint8Array or ArrayBuffer).
     */
    update(data) {
        if (this.isFinalized) throw new Error('SHA-256 already finalized');

        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        this.totalBytes += bytes.length;

        let offset = 0;
        let length = bytes.length;

        // If there's pending data in the block buffer, fill it first
        if (this.blockLength > 0) {
            const needed = 64 - this.blockLength;
            const toCopy = Math.min(needed, length);
            this.block.set(bytes.subarray(offset, offset + toCopy), this.blockLength);
            this.blockLength += toCopy;
            offset += toCopy;
            length -= toCopy;

            if (this.blockLength === 64) {
                this._processBlock(this.block, 0);
                this.blockLength = 0;
            }
        }

        // Process full 64-byte blocks directly from the input
        while (length >= 64) {
            this._processBlock(bytes, offset);
            offset += 64;
            length -= 64;
        }

        // Buffer any remaining bytes
        if (length > 0) {
            this.block.set(bytes.subarray(offset, offset + length), 0);
            this.blockLength = length;
        }

        return this;
    }

    /**
     * Finalizes the digest and returns 64-character lowercase hex string.
     */
    digest() {
        if (this.isFinalized) return this.finalHex;

        // Total bits (64-bit Big-Endian integer)
        const totalBits = BigInt(this.totalBytes) * 8n;

        // Append padding bit '1' (0x80)
        this.block[this.blockLength++] = 0x80;

        // If not enough room for 8-byte length at end of 64-byte block, pad and process
        if (this.blockLength > 56) {
            this.block.fill(0, this.blockLength);
            this._processBlock(this.block, 0);
            this.blockLength = 0;
        }

        // Pad with zeros up to 56 bytes
        this.block.fill(0, this.blockLength, 56);

        // Append 64-bit length in big-endian
        const view = new DataView(this.block.buffer, this.block.byteOffset, 64);
        view.setBigUint64(56, totalBits, false);

        this._processBlock(this.block, 0);

        // Produce final hex string
        const parts = [this.h0, this.h1, this.h2, this.h3, this.h4, this.h5, this.h6, this.h7];
        this.finalHex = parts.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
        this.isFinalized = true;

        return this.finalHex;
    }

    _processBlock(data, offset) {
        const K = NexDropSha256.K;
        const W = NexDropSha256.W;

        const view = new DataView(data.buffer, data.byteOffset + offset, 64);
        for (let t = 0; t < 16; t++) {
            W[t] = view.getUint32(t * 4, false);
        }

        for (let t = 16; t < 64; t++) {
            const s0 = NexDropSha256._gamma0(W[t - 15]);
            const s1 = NexDropSha256._gamma1(W[t - 2]);
            W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
        }

        let a = this.h0;
        let b = this.h1;
        let c = this.h2;
        let d = this.h3;
        let e = this.h4;
        let f = this.h5;
        let g = this.h6;
        let h = this.h7;

        for (let t = 0; t < 64; t++) {
            const S1 = NexDropSha256._sigma1(e);
            const ch = (e & f) ^ ((~e) & g);
            const temp1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
            const S0 = NexDropSha256._sigma0(a);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;

            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        this.h0 = (this.h0 + a) >>> 0;
        this.h1 = (this.h1 + b) >>> 0;
        this.h2 = (this.h2 + c) >>> 0;
        this.h3 = (this.h3 + d) >>> 0;
        this.h4 = (this.h4 + e) >>> 0;
        this.h5 = (this.h5 + f) >>> 0;
        this.h6 = (this.h6 + g) >>> 0;
        this.h7 = (this.h7 + h) >>> 0;
    }

    static _rotr(x, n) {
        return (x >>> n) | (x << (32 - n));
    }

    static _sigma0(x) {
        return NexDropSha256._rotr(x, 2) ^ NexDropSha256._rotr(x, 13) ^ NexDropSha256._rotr(x, 22);
    }

    static _sigma1(x) {
        return NexDropSha256._rotr(x, 6) ^ NexDropSha256._rotr(x, 11) ^ NexDropSha256._rotr(x, 25);
    }

    static _gamma0(x) {
        return NexDropSha256._rotr(x, 7) ^ NexDropSha256._rotr(x, 18) ^ (x >>> 3);
    }

    static _gamma1(x) {
        return NexDropSha256._rotr(x, 17) ^ NexDropSha256._rotr(x, 19) ^ (x >>> 10);
    }

    /**
     * Helper to compute SHA-256 for a buffer (using native Web Crypto if available, otherwise pure-JS).
     */
    static async digestBuffer(buffer) {
        if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle?.digest) {
            try {
                const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', buffer);
                return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
            } catch (e) {
                // Fallback to JS
            }
        }
        const hasher = new NexDropSha256();
        hasher.update(buffer);
        return hasher.digest();
    }

    static digest(buffer) {
        const hasher = new NexDropSha256();
        hasher.update(buffer);
        return hasher.digest();
    }

    static hash(buffer) {
        return NexDropSha256.digest(buffer);
    }
}

// Reusable scratch buffer for speed
NexDropSha256.W = new Uint32Array(64);

// SHA-256 Constants (RFC 6234)
NexDropSha256.K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

if (typeof window !== 'undefined') window.NexDropSha256 = NexDropSha256;
if (typeof module !== 'undefined') module.exports = NexDropSha256;
