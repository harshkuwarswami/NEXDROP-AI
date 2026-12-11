/**
 * NexDrop Local Development SSL/TLS Certificate Manager
 * 
 * Automatically ensures locally valid self-signed SSL certificates for LAN testing.
 * Configures Subject Alternative Names (SAN) for localhost and all detected LAN IPv4 addresses
 * so that mobile phones (e.g. Android Chrome) can access via HTTPS and unlock Camera/WebRTC.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

function getAllLocalIps() {
    const ips = ['127.0.0.1'];
    const interfaces = os.networkInterfaces();
    for (const devName in interfaces) {
        const iface = interfaces[devName];
        for (let i = 0; i < iface.length; i++) {
            const alias = iface[i];
            if (alias.family === 'IPv4' && !alias.internal && !ips.includes(alias.address)) {
                ips.push(alias.address);
            }
        }
    }
    return ips;
}

function getOrCreateDevCert(certDir = path.join(__dirname, '../../certs')) {
    // In serverless environments (Vercel / Lambda), SSL is terminated at edge; skip local dev certificates
    if (process.env.VERCEL || process.env.NOW_REGION || process.env.AWS_LAMBDA_FUNCTION_NAME) {
        return null;
    }

    try {
        if (!fs.existsSync(certDir)) {
            try {
                fs.mkdirSync(certDir, { recursive: true });
            } catch (err) {
                // If default certDir is read-only, try temporary directory
                certDir = path.join(os.tmpdir(), 'nexdrop-certs');
                if (!fs.existsSync(certDir)) {
                    fs.mkdirSync(certDir, { recursive: true });
                }
            }
        }

        const keyPath = path.join(certDir, 'nexdrop-dev.key');
        const certPath = path.join(certDir, 'nexdrop-dev.crt');

        // If both files exist and are non-empty, load them
        if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
            try {
                const key = fs.readFileSync(keyPath);
                const cert = fs.readFileSync(certPath);
                if (key.length > 0 && cert.length > 0) {
                    return { key, cert, keyPath, certPath };
                }
            } catch (e) {
                console.warn('[CertManager] Failed to read existing certs, regenerating:', e.message);
            }
        }

        console.log('[CertManager] Generating new self-signed certificate for local HTTPS development...');

        const ips = getAllLocalIps();
        const sanList = ['DNS:localhost', ...ips.map(ip => `IP:${ip}`)].join(',');
        const sanArg = `subjectAltName=${sanList}`;

        const cmd = `openssl req -x509 -newkey rsa:2048 -nodes -sha256 -subj "/CN=NexDrop Local Dev/O=NexDrop" -days 365 -keyout "${keyPath}" -out "${certPath}" -addext "${sanArg}"`;
        execSync(cmd, { stdio: 'pipe' });

        const key = fs.readFileSync(keyPath);
        const cert = fs.readFileSync(certPath);
        console.log(`[CertManager] SSL certificate created with SAN: ${sanList}`);
        return { key, cert, keyPath, certPath };
    } catch (err) {
        console.warn('[CertManager] OpenSSL certificate generation skipped:', err.message);
        return null;
    }
}

module.exports = {
    getAllLocalIps,
    getOrCreateDevCert
};
