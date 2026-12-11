const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

// Check and load from candidate locations (.env.local overrides .env)
const envPaths = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../../.env.local'),
    path.resolve(__dirname, '../../../.env'),
    path.resolve(__dirname, '../../.env.local'),
    path.resolve(__dirname, '../../.env')
];

for (const envPath of envPaths) {
    if (fs.existsSync(envPath)) {
        dotenv.config({ path: envPath, override: false });
    }
}

// Normalize Supabase credentials (supports Vite, Next/Vercel integration, and backend env names)
const supabaseUrl = process.env.VITE_SUPABASE_URL
    || process.env.NEXT_PUBLIC_NEXDROP_SUPABASE_URL
    || process.env.NEXDROP_SUPABASE_URL
    || process.env.SUPABASE_URL
    || '';
const supabasePublishableKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXT_PUBLIC_NEXDROP_SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXDROP_SUPABASE_PUBLISHABLE_KEY
    || process.env.SUPABASE_PUBLISHABLE_KEY
    || '';
const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY
    || process.env.NEXT_PUBLIC_NEXDROP_SUPABASE_ANON_KEY
    || process.env.NEXDROP_SUPABASE_ANON_KEY
    || process.env.SUPABASE_ANON_KEY
    || '';
const supabasePublicKey = supabasePublishableKey || supabaseAnonKey;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY
    || process.env.NEXDROP_SUPABASE_SECRET_KEY
    || process.env.SUPABASE_SERVICE_ROLE_KEY
    || process.env.NEXDROP_SUPABASE_SERVICE_ROLE_KEY
    || '';

const isServerless = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NOW_REGION);
const defaultSiteUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : (process.env.VERCEL_URL
        ? `https://${process.env.VERCEL_URL}`
        : `http://localhost:${process.env.PORT || 4000}`);

module.exports = {
    PORT: process.env.PORT || 4000,
    HTTPS_PORT: process.env.HTTPS_PORT || 4443,
    ENABLE_HTTPS: !isServerless && process.env.ENABLE_HTTPS !== 'false',
    CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
    SIGNALING_URL: process.env.SIGNALING_URL || process.env.NEXDROP_SIGNALING_URL || '',
    STUN_SERVER: process.env.STUN_SERVER || 'stun:stun.l.google.com:19302',
    TURN_SERVER: process.env.TURN_SERVER || process.env.TURN_URLS || '',
    TURN_SHARED_SECRET: process.env.TURN_SHARED_SECRET || process.env.TURN_SECRET || '',
    TURN_TTL_SECONDS: parseInt(process.env.TURN_TTL_SECONDS || '3600', 10) || 3600,
    TURN_USERNAME: process.env.TURN_USERNAME || '',
    TURN_PASSWORD: process.env.TURN_PASSWORD || '',
    METERED_APP_NAME: process.env.METERED_APP_NAME || '',
    METERED_API_KEY: process.env.METERED_API_KEY || '',
    CLOUDFLARE_TURN_TOKEN_ID: process.env.CLOUDFLARE_TURN_TOKEN_ID || '',
    CLOUDFLARE_TURN_API_TOKEN: process.env.CLOUDFLARE_TURN_API_TOKEN || '',
    SESSION_TTL_MS: 10 * 60 * 1000, // 10 minutes session expiration
    // Supabase Auth & Database Configuration
    supabaseUrl: supabaseUrl,
    supabasePublishableKey: supabasePublishableKey,
    supabaseAnonKey: supabaseAnonKey,
    supabasePublicKey: supabasePublicKey,
    SUPABASE_URL: supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: supabasePublishableKey,
    SUPABASE_ANON_KEY: supabaseAnonKey,
    // Server-only elevated secret key (NEVER sent to browser or VITE_* variables)
    SUPABASE_SECRET_KEY: supabaseSecretKey,
    SITE_URL: process.env.SITE_URL || process.env.AUTH_REDIRECT_URL || defaultSiteUrl,
    IS_SERVERLESS: isServerless
};
