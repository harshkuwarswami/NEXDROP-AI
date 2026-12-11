/**
 * NexDrop Production Authentication & Dashboard Service
 * 
 * Features:
 * - Supabase Auth (Google OAuth, Email/Password, Sessions)
 * - Row Level Security (RLS) PostgreSQL database sync:
 *   - public.profiles
 *   - public.transfer_history (Zero cloud file storage - metadata only!)
 *   - public.connected_devices
 * - Fallback to server-backed REST API when Supabase keys are not yet configured
 * - Seamless /auth/callback handler with preserved redirect destination
 * - Centralized authState: 'loading' | 'authenticated' | 'unauthenticated'
 * - Real-time statistics, search, filtering, and sorting
 */

class NexDropAuthService {
    constructor() {
        this.STORAGE_KEY_TOKEN = 'nexdrop_auth_token';
        this.STORAGE_KEY_DEVICE_ID = 'nexdrop_device_id';
        this.STORAGE_KEY_USER = 'nexdrop_user_session';
        this.STORAGE_KEY_REDIRECT = 'nexdrop_auth_redirect';
        this.STORAGE_KEY_PREFS = 'nexdrop_user_prefs';

        this.currentUser = null;
        this.registeredDevices = [];
        this.authLoading = true;
        this.authState = 'loading'; // 'loading' | 'authenticated' | 'unauthenticated'
        this.onAuthStateChanged = null;

        this.serverUrl = window.location.origin;
        this.siteUrl = window.location.origin;
        this.supabaseUrl = '';
        this.supabaseKey = '';
        this.supabasePublishableKey = '';
        this.supabaseAnonKey = '';
        this.supabase = null;

        this.deviceId = this._getOrCreateDeviceId();
        this.deviceName = this._detectDeviceName();
        this.platform = this._detectPlatform();

        // Local cache of transfer blobs for in-session 'Open' actions
        this.sessionBlobUrls = new Map(); // fileId/transferId -> blobUrl

        this.authStateListeners = [];
        this.initPromise = this.init();
    }

    async waitForInit() {
        if (this.initPromise) {
            try {
                await this.initPromise;
            } catch (e) {
                console.error('[NexDrop Auth] Init error:', e);
            }
        }
        return {
            state: this.authState,
            user: this.currentUser,
            supabase: this.supabase
        };
    }

    subscribeAuthChange(fn) {
        if (typeof fn === 'function') {
            this.authStateListeners.push(fn);
            // Immediately notify with current state
            fn(this.authState, this.currentUser);
            return () => {
                this.authStateListeners = this.authStateListeners.filter(l => l !== fn);
            };
        }
        return () => {};
    }

    _getOrCreateDeviceId() {
        let id = localStorage.getItem(this.STORAGE_KEY_DEVICE_ID);
        if (!id) {
            id = 'dev_' + Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
            localStorage.setItem(this.STORAGE_KEY_DEVICE_ID, id);
        }
        return id;
    }

    _detectDeviceName() {
        if (window.NexDropIdentity) {
            return window.NexDropIdentity.getDeviceName();
        }
        return 'Web Client';
    }

    _detectPlatform() {
        if (window.NexDropIdentity) {
            return window.NexDropIdentity.getPlatform();
        }
        return 'Web';
    }

    _detectSupabaseCredentials() {
        let url = '';
        let publishableKey = '';
        let anonKey = '';

        // 0. Support Vite import.meta.env
        try {
            const metaEnv = (new Function("try { return import.meta.env; } catch(e) { return null; }"))();
            if (metaEnv) {
                if (metaEnv.VITE_SUPABASE_URL) url = String(metaEnv.VITE_SUPABASE_URL).trim();
                if (metaEnv.VITE_SUPABASE_PUBLISHABLE_KEY) publishableKey = String(metaEnv.VITE_SUPABASE_PUBLISHABLE_KEY).trim();
                if (metaEnv.VITE_SUPABASE_ANON_KEY) anonKey = String(metaEnv.VITE_SUPABASE_ANON_KEY).trim();
            }
        } catch (e) {}

        // 1. Direct window global injection from /env.js or script
        if (typeof window !== 'undefined') {
            if (!url && window.VITE_SUPABASE_URL) url = String(window.VITE_SUPABASE_URL).trim();
            if (!publishableKey && window.VITE_SUPABASE_PUBLISHABLE_KEY) publishableKey = String(window.VITE_SUPABASE_PUBLISHABLE_KEY).trim();
            if (!anonKey && window.VITE_SUPABASE_ANON_KEY) anonKey = String(window.VITE_SUPABASE_ANON_KEY).trim();
            if (!url && window.env?.VITE_SUPABASE_URL) url = String(window.env.VITE_SUPABASE_URL).trim();
            if (!publishableKey && window.env?.VITE_SUPABASE_PUBLISHABLE_KEY) publishableKey = String(window.env.VITE_SUPABASE_PUBLISHABLE_KEY).trim();
            if (!anonKey && window.env?.VITE_SUPABASE_ANON_KEY) anonKey = String(window.env.VITE_SUPABASE_ANON_KEY).trim();
            if (!url && window.process?.env?.VITE_SUPABASE_URL) url = String(window.process.env.VITE_SUPABASE_URL).trim();
            if (!publishableKey && window.process?.env?.VITE_SUPABASE_PUBLISHABLE_KEY) publishableKey = String(window.process.env.VITE_SUPABASE_PUBLISHABLE_KEY).trim();
            if (!anonKey && window.process?.env?.VITE_SUPABASE_ANON_KEY) anonKey = String(window.process.env.VITE_SUPABASE_ANON_KEY).trim();
        }

        // 2. Local storage override (for developer configuration)
        if (!url || (!publishableKey && !anonKey)) {
            try {
                const localUrl = localStorage.getItem('VITE_SUPABASE_URL');
                const localPub = localStorage.getItem('VITE_SUPABASE_PUBLISHABLE_KEY');
                const localKey = localStorage.getItem('VITE_SUPABASE_ANON_KEY');
                if (localUrl && !url) url = localUrl.trim();
                if (localPub && !publishableKey) publishableKey = localPub.trim();
                if (localKey && !anonKey) anonKey = localKey.trim();
            } catch (e) {}
        }

        // Filter out placeholder templates and test dummy URLs
        if (url && (url.includes('your-project-id') || url.includes('placeholder') || url.includes('test-project') || url.includes('example.com'))) url = '';
        if (publishableKey && (publishableKey.includes('your-publishable-key') || publishableKey.includes('placeholder') || publishableKey.includes('xxx'))) publishableKey = '';
        if (anonKey && (anonKey.includes('your-anon-key') || anonKey.includes('placeholder') || anonKey.includes('mock_signature'))) anonKey = '';

        // Prefer VITE_SUPABASE_PUBLISHABLE_KEY with fallback to VITE_SUPABASE_ANON_KEY
        const key = publishableKey || anonKey;

        return { url, key, publishableKey, anonKey };
    }

    async init() {
        this.authState = 'loading';
        this.notifyAuthChange();

        // 1. Detect credentials from import.meta.env / window / localStorage
        const detected = this._detectSupabaseCredentials();
        this.supabaseUrl = detected.url;
        this.supabaseKey = detected.key;
        this.supabasePublishableKey = detected.publishableKey;
        this.supabaseAnonKey = detected.anonKey;

        // 2. Fetch public auth config from server if not already detected
        try {
            const configRes = await fetch(`${this.serverUrl}/api/auth/config`);
            if (configRes.ok) {
                const configData = await configRes.json();
                if (!this.supabaseUrl && configData.supabaseUrl && !configData.supabaseUrl.includes('your-project') && !configData.supabaseUrl.includes('test-project')) {
                    this.supabaseUrl = configData.supabaseUrl.trim();
                }
                if (!this.supabaseKey) {
                    if (configData.supabasePublishableKey && !configData.supabasePublishableKey.includes('xxx')) {
                        this.supabasePublishableKey = configData.supabasePublishableKey.trim();
                        this.supabaseKey = this.supabasePublishableKey;
                    } else if (configData.supabaseAnonKey && !configData.supabaseAnonKey.includes('your-anon-key')) {
                        this.supabaseAnonKey = configData.supabaseAnonKey.trim();
                        this.supabaseKey = this.supabaseAnonKey;
                    }
                }
                this.siteUrl = configData.siteUrl || window.location.origin;
            }
        } catch (e) {
            console.warn('[AUTH] Could not fetch server auth config:', e.message);
        }

        // 3. Startup validation
        if (!this.supabaseUrl || !this.supabaseKey) {
            const missing = [];
            if (!this.supabaseUrl) missing.push('VITE_SUPABASE_URL');
            if (!this.supabaseKey) missing.push('VITE_SUPABASE_PUBLISHABLE_KEY');
            console.warn(`[NexDrop Auth Startup] Supabase configuration required: ${missing.join(', ')} is missing in .env.`);
        }

        // 4. Initialize Supabase Client if configured
        const hasValidSupabase = this.supabaseUrl && 
                                 this.supabaseKey && 
                                 !this.supabaseUrl.includes('your-project') &&
                                 !this.supabaseUrl.includes('test-project') &&
                                 typeof window.supabase !== 'undefined';

        this.isSupabaseConfigured = !!hasValidSupabase;

        if (hasValidSupabase) {
            try {
                this.supabase = window.supabase.createClient(this.supabaseUrl, this.supabaseKey, {
                    auth: {
                        flowType: 'pkce',
                        persistSession: true,
                        autoRefreshToken: true,
                        detectSessionInUrl: true,
                        storage: window.localStorage
                    }
                });

                // Listen to Supabase Auth state changes
                this.supabase.auth.onAuthStateChange(async (event, session) => {
                    console.log('[NexDrop Auth] event:', event);
                    console.log('[NexDrop Auth] hasSession:', Boolean(session));
                    if (event === 'PASSWORD_RECOVERY') {
                        if (typeof window.openAuthModal === 'function') {
                            window.openAuthModal('reset');
                        }
                    }
                    if (session?.user) {
                        await this._handleSupabaseUserSession(session.user);
                    } else if (event === 'SIGNED_OUT') {
                        this.clearSessionData();
                        this.authState = 'guest';
                        this.notifyAuthChange();
                    }
                });

                // Check initial Supabase session
                try {
                    const { data: { session }, error: sessionError } = await this.supabase.auth.getSession();
                    if (sessionError) {
                        console.warn('[NexDrop Auth] getSession error on init:', sessionError.message);
                    }
                    if (session?.user) {
                        console.log('[NexDrop Auth] Session restored for:', session.user.email);
                        await this._handleSupabaseUserSession(session.user);
                        return;
                    }
                } catch (e) {
                    console.warn('[NexDrop Auth] Initial getSession exception:', e.message);
                }
            } catch (err) {
                console.error('[NexDrop Auth] Supabase client init error:', err);
                this.supabase = null;
                this.isSupabaseConfigured = false;
            }
        }

        // 4. Fallback to server session check if Supabase is not active
        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                const res = await fetch(`${this.serverUrl}/api/auth/me`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });

                if (res.ok) {
                    const data = await res.json();
                    this.currentUser = data.user;
                    this.registeredDevices = data.devices || [];
                    this.authState = 'authenticated';
                    localStorage.setItem(this.STORAGE_KEY_USER, JSON.stringify(this.currentUser));
                    this.syncCurrentDevice();
                } else {
                    this.clearSessionData();
                    this.authState = 'guest';
                }
            } catch (err) {
                console.warn('[AUTH] Session verification network error:', err);
                const cached = localStorage.getItem(this.STORAGE_KEY_USER);
                if (cached) {
                    try {
                        this.currentUser = JSON.parse(cached);
                        this.authState = 'authenticated';
                    } catch (e) {
                        this.authState = 'guest';
                    }
                } else {
                    this.authState = 'guest';
                }
            }
        } else {
            this.authState = 'guest';
        }

        this.authLoading = false;
        this.notifyAuthChange();
    }

    async saveCustomSupabaseConfig(url, key) {
        if (!url || !key) throw new Error('Supabase Project URL and API Key are required.');
        this.supabaseUrl = url.trim();
        this.supabaseKey = key.trim();
        if (key.startsWith('sb_publishable_')) {
            this.supabasePublishableKey = key.trim();
        } else {
            this.supabaseAnonKey = key.trim();
        }

        // Save to window globals & localStorage
        window.VITE_SUPABASE_URL = this.supabaseUrl;
        if (this.supabasePublishableKey) window.VITE_SUPABASE_PUBLISHABLE_KEY = this.supabasePublishableKey;
        if (this.supabaseAnonKey) window.VITE_SUPABASE_ANON_KEY = this.supabaseAnonKey;
        localStorage.setItem('VITE_SUPABASE_URL', this.supabaseUrl);
        if (this.supabasePublishableKey) localStorage.setItem('VITE_SUPABASE_PUBLISHABLE_KEY', this.supabasePublishableKey);
        if (this.supabaseAnonKey) localStorage.setItem('VITE_SUPABASE_ANON_KEY', this.supabaseAnonKey);

        // Persist to server .env
        try {
            await fetch(`${this.serverUrl}/api/auth/config`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    supabaseUrl: this.supabaseUrl,
                    supabasePublishableKey: this.supabasePublishableKey,
                    supabaseAnonKey: this.supabaseAnonKey
                })
            });
        } catch (e) {
            console.warn('[AUTH] Server config persistence note:', e.message);
        }

        await this.init();
        return this.isSupabaseConfigured;
    }

    async _handleSupabaseUserSession(supabaseUser) {
        const metadata = supabaseUser.user_metadata || {};
        const email = supabaseUser.email || '';
        const name = metadata.full_name || metadata.name || email.split('@')[0] || 'NexDrop User';
        const avatar = metadata.avatar_url || metadata.picture || this._getDefaultAvatar(name);

        let rawProvider = (supabaseUser.app_metadata?.provider || '').toLowerCase();
        if (!rawProvider && Array.isArray(supabaseUser.identities) && supabaseUser.identities.length > 0) {
            rawProvider = (supabaseUser.identities[0].provider || '').toLowerCase();
        }
        let detectedProvider = 'EMAIL';
        if (rawProvider.includes('google')) detectedProvider = 'GOOGLE';
        else if (rawProvider.includes('apple')) detectedProvider = 'APPLE';
        else if (rawProvider.includes('email') || rawProvider.includes('password')) detectedProvider = 'EMAIL';

        this.currentUser = {
            id: supabaseUser.id,
            email: email,
            name: name,
            avatar: avatar,
            authProvider: detectedProvider,
            accountStatus: 'Free',
            createdAt: new Date(supabaseUser.created_at).getTime()
        };

        localStorage.setItem(this.STORAGE_KEY_USER, JSON.stringify(this.currentUser));

        // Save active token for server endpoints
        if (this.supabase) {
            try {
                const { data: { session } } = await this.supabase.auth.getSession();
                if (session?.access_token) {
                    localStorage.setItem(this.STORAGE_KEY_TOKEN, session.access_token);
                }
            } catch (e) {}
        }

        this.authLoading = false;
        this.authState = 'authenticated';

        // Upsert profile in Supabase profiles table
        if (this.supabase) {
            try {
                await this.supabase.from('profiles').upsert({
                    id: supabaseUser.id,
                    full_name: name,
                    email: email,
                    avatar_url: avatar,
                    provider: this.currentUser.authProvider.toLowerCase(),
                    updated_at: new Date().toISOString()
                }, { onConflict: 'id' });
            } catch (e) {
                console.warn('[AUTH] Profile sync note:', e);
            }
        }

        await this.syncCurrentDevice();
        this.notifyAuthChange();
    }

    async getAuthenticatedUserId() {
        if (this.supabase) {
            try {
                const { data: { user }, error } = await this.supabase.auth.getUser();
                if (!error && user?.id) {
                    return user.id;
                }
            } catch (e) {}
        }
        if (this.currentUser?.id && this.authState === 'authenticated') {
            return this.currentUser.id;
        }
        return null;
    }

    _getDefaultAvatar(name) {
        const initial = (name || 'U').charAt(0).toUpperCase();
        return `https://ui-avatars.com/api/?name=${encodeURIComponent(initial)}&background=4F46E5&color=fff&bold=true&rounded=true`;
    }

    getUserInitials(name) {
        if (!name) return 'U';
        const parts = name.trim().split(/\s+/);
        if (parts.length >= 2) {
            return (parts[0][0] + parts[1][0]).toUpperCase();
        }
        return name.slice(0, 2).toUpperCase();
    }

    getProviderDisplayName(provider) {
        const p = String(provider || this.currentUser?.authProvider || '').toUpperCase();
        if (p === 'GOOGLE') return 'Google Account';
        if (p === 'APPLE') return 'Apple Account';
        if (p === 'EMAIL') return 'Email Account';
        return `${provider || 'NexDrop'} Account`;
    }

    mapAuthError(err, context = 'general') {
        const raw = (err?.message || err?.error_description || String(err || '')).toLowerCase();
        console.error(`[NexDrop Auth Error (${context})] Technical details:`, err);

        if (raw.includes('invalid login credentials') || raw.includes('invalid email or password') || raw.includes('wrong password') || raw.includes('user not found')) {
            return 'Email or password is incorrect.';
        }
        if (raw.includes('email not confirmed') || raw.includes('email_not_confirmed')) {
            return 'Please confirm your email before signing in.';
        }
        if (raw.includes('user already registered') || raw.includes('already exists') || raw.includes('already registered')) {
            return 'An account with this email already exists. Try signing in.';
        }
        if (raw.includes('password should be at least') || raw.includes('weak password') || raw.includes('password is too short')) {
            return 'Please choose a stronger password.';
        }
        if (raw.includes('rate limit') || raw.includes('too many requests') || raw.includes('over_email_send_rate_limit')) {
            return 'Too many attempts. Please try again later.';
        }
        if (raw.includes('network') || raw.includes('failed to fetch') || raw.includes('load failed') || raw.includes('connection refused')) {
            return 'Connection problem. Please check your internet connection.';
        }
        if (context === 'apple' || raw.includes('apple')) {
            if (raw.includes('not enabled') || raw.includes('provider is not enabled') || raw.includes('unsupported provider') || raw.includes('disabled') || raw.includes('not configured')) {
                return 'Apple Sign In is not configured yet.';
            }
            return 'Apple sign-in could not be completed. Please try again.';
        }
        if (context === 'google' || raw.includes('google')) {
            return 'Google sign-in could not be completed. Please try again.';
        }
        return err?.message || 'Authentication could not be completed. Please try again.';
    }

    // ── Google OAuth Flow ─────────────────────────────────────────────────────
    async triggerGoogleSignIn() {
        const currentPath = window.location.pathname + window.location.search;
        sessionStorage.setItem(this.STORAGE_KEY_REDIRECT, currentPath);

        if (!this.supabase || !this.isSupabaseConfigured) {
            const missing = [];
            if (!this.supabaseUrl) missing.push('VITE_SUPABASE_URL');
            if (!this.supabaseKey) missing.push('VITE_SUPABASE_PUBLISHABLE_KEY');
            const details = missing.length > 0 ? ` (${missing.join(', ')} missing)` : '';
            throw new Error(
                `Supabase frontend configuration is missing${details}. Please add your VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to your .env file to enable Google OAuth.`
            );
        }

        const redirectUrl = `${window.location.origin}/auth/callback`;
        console.log('[AUTH] Initiating Supabase Google OAuth redirect to:', redirectUrl);

        const { data, error } = await this.supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: redirectUrl
            }
        });

        if (error) {
            console.error('[AUTH] Supabase Google OAuth error:', error);
            throw new Error(this.mapAuthError(error, 'google'));
        }

        return data;
    }

    // ── Apple OAuth Flow ──────────────────────────────────────────────────────
    async triggerAppleSignIn() {
        const currentPath = window.location.pathname + window.location.search;
        sessionStorage.setItem(this.STORAGE_KEY_REDIRECT, currentPath);

        if (!this.supabase || !this.isSupabaseConfigured) {
            throw new Error('Supabase frontend configuration is missing.');
        }

        // Validate if Apple provider is enabled in the current Supabase project
        try {
            const checkRes = await fetch(`${this.supabaseUrl}/auth/v1/authorize?provider=apple`, {
                method: 'GET'
            });
            if (checkRes.status === 400) {
                const errData = await checkRes.json().catch(() => ({}));
                const msg = (errData?.msg || errData?.message || '').toLowerCase();
                if (msg.includes('not enabled') || msg.includes('unsupported provider') || msg.includes('not configured')) {
                    throw new Error('Apple Sign In is not configured yet.');
                }
            }
        } catch (e) {
            if (e.message === 'Apple Sign In is not configured yet.') {
                throw e;
            }
            console.warn('[AUTH] Apple preflight verification note:', e.message);
        }

        const redirectUrl = `${window.location.origin}/auth/callback`;
        console.log('[AUTH] Initiating Supabase Apple OAuth redirect to:', redirectUrl);

        const { data, error } = await this.supabase.auth.signInWithOAuth({
            provider: 'apple',
            options: {
                redirectTo: redirectUrl
            }
        });

        if (error) {
            console.error('[AUTH] Supabase Apple OAuth error:', error);
            const errMsg = (error.message || '').toLowerCase();
            if (errMsg.includes('not enabled') || errMsg.includes('unsupported provider') || errMsg.includes('disabled') || errMsg.includes('not configured')) {
                throw new Error('Apple Sign In is not configured yet.');
            }
            throw new Error(this.mapAuthError(error, 'apple'));
        }

        return data;
    }

    // ── OAuth & Recovery Callback Handler ──────────────────────────────────────
    async handleOAuthCallback() {
        console.log('[NexDrop Auth] Processing OAuth / Recovery callback...');
        await this.waitForInit();

        const redirectPath = sessionStorage.getItem(this.STORAGE_KEY_REDIRECT) || '/profile';
        sessionStorage.removeItem(this.STORAGE_KEY_REDIRECT);

        // Check for error parameters in URL hash or query
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const queryParams = new URLSearchParams(window.location.search);
        const errorParam = hashParams.get('error') || queryParams.get('error');
        const errorDesc = hashParams.get('error_description') || queryParams.get('error_description') || errorParam;

        if (errorParam || errorDesc) {
            const decoded = decodeURIComponent((errorDesc || errorParam || '').replace(/\+/g, ' '));
            const isCancelled = errorParam === 'access_denied' || 
                decoded.toLowerCase().includes('access_denied') || 
                decoded.toLowerCase().includes('cancelled') ||
                decoded.toLowerCase().includes('closed');

            window.history.replaceState({}, '', redirectPath || '/transfer');

            if (isCancelled) {
                console.log('[NexDrop Auth] User cancelled authentication.');
                return redirectPath || '/transfer';
            }

            console.error('[NexDrop Auth] OAuth callback error:', decoded);
            throw new Error(decoded || 'Authentication could not be completed.');
        }

        const isRecovery = queryParams.get('type') === 'recovery' || 
                           hashParams.get('type') === 'recovery' || 
                           window.location.hash.includes('type=recovery');

        // 1. Handle PKCE code exchange if present (?code=...)
        const code = queryParams.get('code');
        if (code && this.supabase) {
            try {
                console.log('[NexDrop Auth] Exchanging OAuth PKCE code for session...');
                const { data: exchangeData, error: exchangeError } = await this.supabase.auth.exchangeCodeForSession(code);
                if (exchangeError) {
                    console.warn('[NexDrop Auth] exchangeCodeForSession note:', exchangeError.message);
                }
                if (exchangeData?.session?.user) {
                    await this._handleSupabaseUserSession(exchangeData.session.user);
                    if (isRecovery) {
                        window.history.replaceState({}, '', '/');
                        return '__recovery__';
                    }
                    console.log('[NexDrop Auth] Code exchange successful for:', exchangeData.session.user.email);
                    window.history.replaceState({}, '', redirectPath);
                    return redirectPath;
                }
            } catch (e) {
                console.warn('[NexDrop Auth] Code exchange error:', e.message);
            }
        }

        // 2. Poll getSession() in case detectSessionInUrl handled it or is finishing
        if (this.supabase) {
            for (let attempt = 0; attempt < 5; attempt++) {
                try {
                    const { data: { session }, error: sessionError } = await this.supabase.auth.getSession();
                    if (session?.user) {
                        console.log('[NexDrop Auth] Supabase session verified for:', session.user.email);
                        await this._handleSupabaseUserSession(session.user);
                        if (isRecovery) {
                            window.history.replaceState({}, '', '/');
                            return '__recovery__';
                        }
                        window.history.replaceState({}, '', redirectPath);
                        return redirectPath;
                    }
                    if (sessionError) {
                        console.warn('[NexDrop Auth] getSession attempt note:', sessionError.message);
                    }
                } catch (err) {
                    console.warn('[NexDrop Auth] getSession attempt note:', err.message);
                }
                await new Promise(r => setTimeout(r, 200));
            }
        }

        // 3. Fallback check for current authenticated user
        if (this.currentUser) {
            if (isRecovery) {
                window.history.replaceState({}, '', '/');
                return '__recovery__';
            }
            window.history.replaceState({}, '', redirectPath);
            return redirectPath;
        }

        // 4. If all checks genuinely failed and no session exists:
        console.error('[NexDrop Auth] Supabase session could not be established after OAuth callback.');
        window.history.replaceState({}, '', '/transfer');
        throw new Error('Authentication could not be completed. Please try again.');
    }

    // ── Email / Password Auth ─────────────────────────────────────────────────
    async signInWithEmail(email, password) {
        if (!email || !password) throw new Error('Please enter both email and password.');

        if (this.supabase && this.isSupabaseConfigured) {
            const { data, error } = await this.supabase.auth.signInWithPassword({
                email: email.trim(),
                password
            });
            if (error) throw new Error(this.mapAuthError(error, 'login'));
            if (data.user) await this._handleSupabaseUserSession(data.user);
            return this.currentUser;
        }

        // Server fallback
        const res = await fetch(`${this.serverUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: email.trim(),
                password,
                deviceId: this.deviceId,
                deviceName: this.deviceName,
                platform: this.platform
            })
        });

        const data = await res.json();
        if (!res.ok) throw new Error(this.mapAuthError(data, 'login'));

        this.setSession(data.token, data.user, data.device);
        return data.user;
    }

    async signUpWithEmail(name, email, password, confirmPassword) {
        if (!name || !name.trim()) throw new Error('Please enter your full name.');
        if (!email || !email.includes('@')) throw new Error('Please enter a valid email address.');
        if (!password || password.length < 8) throw new Error('Please choose a stronger password.');
        if (confirmPassword !== undefined && password !== confirmPassword) {
            throw new Error('Passwords do not match.');
        }

        if (this.supabase && this.isSupabaseConfigured) {
            const { data, error } = await this.supabase.auth.signUp({
                email: email.trim(),
                password,
                options: {
                    data: {
                        full_name: name.trim(),
                        name: name.trim()
                    },
                    emailRedirectTo: `${window.location.origin}/auth/callback`
                }
            });
            if (error) throw new Error(this.mapAuthError(error, 'signup'));

            if (data?.user && !data?.session) {
                return {
                    user: data.user,
                    requiresConfirmation: true,
                    message: 'Check your email to confirm your NexDrop account.'
                };
            }

            if (data?.session?.user) {
                await this._handleSupabaseUserSession(data.session.user);
                return {
                    user: this.currentUser,
                    requiresConfirmation: false,
                    message: 'Account created successfully!'
                };
            }

            return { user: data.user, requiresConfirmation: false };
        }

        // Server fallback
        const res = await fetch(`${this.serverUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: name.trim(),
                email: email.trim(),
                password,
                deviceId: this.deviceId,
                deviceName: this.deviceName,
                platform: this.platform
            })
        });

        const data = await res.json();
        if (!res.ok) throw new Error(this.mapAuthError(data, 'signup'));

        this.setSession(data.token, data.user, data.device);
        return { user: data.user, requiresConfirmation: false };
    }

    async requestPasswordReset(email) {
        if (!email || !email.includes('@')) {
            throw new Error('Please enter a valid email address.');
        }
        if (!this.supabase || !this.isSupabaseConfigured) {
            throw new Error('Supabase configuration is missing.');
        }
        const redirectTo = `${window.location.origin}/auth/callback?type=recovery`;
        const { error } = await this.supabase.auth.resetPasswordForEmail(email.trim(), {
            redirectTo: redirectTo
        });
        if (error) {
            throw new Error(this.mapAuthError(error, 'reset'));
        }
        return { success: true, message: 'Password reset email sent.' };
    }

    async updateUserPassword(newPassword, confirmPassword) {
        if (!newPassword || newPassword.length < 8) {
            throw new Error('Please choose a stronger password.');
        }
        if (confirmPassword !== undefined && newPassword !== confirmPassword) {
            throw new Error('Passwords do not match.');
        }
        if (!this.supabase || !this.isSupabaseConfigured) {
            throw new Error('Supabase configuration is missing.');
        }
        const { data, error } = await this.supabase.auth.updateUser({
            password: newPassword
        });
        if (error) {
            throw new Error(this.mapAuthError(error, 'update_password'));
        }
        if (data?.user) {
            await this._handleSupabaseUserSession(data.user);
        }
        return { success: true, message: 'Password updated successfully!' };
    }

    async signOut() {
        if (this.supabase) {
            try {
                await this.supabase.auth.signOut();
            } catch (e) {
                console.warn('[AUTH] Supabase signOut note:', e);
            }
        }

        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                await fetch(`${this.serverUrl}/api/auth/logout`, {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${token}` }
                });
            } catch (e) {}
        }

        this.clearSessionData();
        this.authLoading = false;
        this.authState = 'guest';
        this.notifyAuthChange();
    }

    setSession(token, user, device) {
        localStorage.setItem(this.STORAGE_KEY_TOKEN, token);
        localStorage.setItem(this.STORAGE_KEY_USER, JSON.stringify(user));
        this.currentUser = user;
        if (device) this.registeredDevices = [device];
        this.authState = 'authenticated';
        this.notifyAuthChange();
    }

    clearSessionData() {
        localStorage.removeItem(this.STORAGE_KEY_TOKEN);
        localStorage.removeItem(this.STORAGE_KEY_USER);
        this.currentUser = null;
        this.registeredDevices = [];
    }

    notifyAuthChange() {
        if (typeof this.onAuthStateChanged === 'function') {
            try {
                this.onAuthStateChanged(this.authState, this.currentUser);
            } catch (e) {
                console.error('[NexDrop Auth] onAuthStateChanged error:', e);
            }
        }
        if (Array.isArray(this.authStateListeners)) {
            this.authStateListeners.forEach(listener => {
                try {
                    listener(this.authState, this.currentUser);
                } catch (e) {
                    console.error('[NexDrop Auth] listener error:', e);
                }
            });
        }
    }

    // ── Device Synchronization (Section 18, 19, 20) ───────────────────────────
    async syncCurrentDevice() {
        if (!this.currentUser) return;

        const currentName = this._detectDeviceName();
        const currentPlatform = this._detectPlatform();

        // 1. Supabase sync
        if (this.supabase) {
            try {
                await this.supabase.from('connected_devices').upsert({
                    user_id: this.currentUser.id,
                    device_id: this.deviceId,
                    device_name: currentName,
                    platform: currentPlatform,
                    last_seen: new Date().toISOString(),
                    is_trusted: true,
                    updated_at: new Date().toISOString()
                }, { onConflict: 'user_id, device_id' });
            } catch (e) {
                console.warn('[AUTH] Supabase device sync note:', e);
            }
        }

        // 2. Server fallback sync
        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                await fetch(`${this.serverUrl}/api/auth/devices/sync`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({
                        deviceId: this.deviceId,
                        deviceName: currentName,
                        platform: currentPlatform
                    })
                });
            } catch (e) {}
        }
    }

    async loadUserDevices() {
        if (!this.currentUser) return [];

        if (this.supabase) {
            try {
                const { data, error } = await this.supabase
                    .from('connected_devices')
                    .select('*')
                    .order('last_seen', { ascending: false });

                if (!error && data) {
                    this.registeredDevices = data.map(d => ({
                        deviceId: d.device_id,
                        deviceName: d.device_name,
                        platform: d.platform,
                        lastSeen: new Date(d.last_seen).getTime(),
                        isTrusted: d.is_trusted
                    }));
                    return this.registeredDevices;
                }
            } catch (e) {
                console.warn('[AUTH] Supabase device load error:', e);
            }
        }

        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (!token) return [];

        try {
            const res = await fetch(`${this.serverUrl}/api/auth/me`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                this.registeredDevices = data.devices || [];
                return this.registeredDevices;
            }
        } catch (e) {}
        return this.registeredDevices;
    }

    async unlinkDevice(targetDeviceId) {
        if (!this.currentUser) return;

        if (this.supabase) {
            try {
                const { error } = await this.supabase
                    .from('connected_devices')
                    .delete()
                    .eq('device_id', targetDeviceId);
                if (error) throw error;
                this.registeredDevices = this.registeredDevices.filter(d => d.deviceId !== targetDeviceId);
                return true;
            } catch (e) {
                console.error('[AUTH] Supabase unlink device error:', e);
            }
        }

        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            const res = await fetch(`${this.serverUrl}/api/auth/devices/${targetDeviceId}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (res.ok) {
                this.registeredDevices = this.registeredDevices.filter(d => d.deviceId !== targetDeviceId);
                return true;
            }
        }
        return false;
    }

    // ── Local Storage Helper for Authenticated User History ──────────────────
    _saveLocalUserHistory(userId, payload) {
        if (!userId) return;
        try {
            const key = `nexdrop_history_${userId}`;
            const existing = JSON.parse(localStorage.getItem(key) || '[]');
            const idx = existing.findIndex(h => (h.transferId === payload.transferId || h.transfer_id === payload.transferId) && (h.direction === payload.direction));
            if (idx >= 0) {
                existing[idx] = { ...existing[idx], ...payload };
            } else {
                existing.unshift(payload);
            }
            if (existing.length > 200) existing.length = 200;
            localStorage.setItem(key, JSON.stringify(existing));
        } catch (e) {}
    }

    _loadLocalUserHistory(userId) {
        if (!userId) return [];
        try {
            const key = `nexdrop_history_${userId}`;
            return JSON.parse(localStorage.getItem(key) || '[]');
        } catch (e) {
            return [];
        }
    }

    // ── Transfer History & Zero-Cloud-Storage Engine (Section 7, 8, 12, 13) ────
    async recordTransferHistory(data) {
        const userId = await this.getAuthenticatedUserId();
        const hasAuth = Boolean(userId);

        console.log('[NexDrop History] authenticated user:', hasAuth ? 'yes' : 'no');

        // Section 5: Anonymous users must still transfer normally; do not save history
        if (!userId) {
            return null;
        }

        const direction = (data.direction === 'received') ? 'received' : 'sent';
        const fileName = data.fileName || data.file_name || 'Unnamed File';
        const fileSize = Number(data.fileSize || data.file_size || 0);
        const status = data.status || 'completed';

        console.log('[NexDrop History] direction:', direction);
        console.log('[NexDrop History] file:', fileName);
        console.log('[NexDrop History] size:', fileSize);
        console.log('[NexDrop History] status:', status);
        console.log('[NexDrop History] saving history');

        const transferId = data.transferId || data.transfer_id || `tx_${Date.now()}`;
        const payload = {
            transferId: transferId,
            fileId: data.fileId || data.file_id || '',
            fileName: fileName,
            fileSize: fileSize,
            mimeType: data.mimeType || data.mime_type || 'application/octet-stream',
            direction: direction,
            senderDevice: data.senderDevice || data.sender_device || 'Connected Device',
            receiverDevice: data.receiverDevice || data.receiver_device || 'Connected Device',
            senderPlatform: data.senderPlatform || data.sender_platform || 'Web',
            receiverPlatform: data.receiverPlatform || data.receiver_platform || 'Web',
            status: status,
            sha256: data.sha256 || '',
            createdAt: data.createdAt || data.created_at || new Date().toISOString(),
            completedAt: data.completedAt || data.completed_at || new Date().toISOString()
        };

        // Cache blobUrl in memory for the active browser session
        if (data.blobUrl) {
            this.sessionBlobUrls.set(payload.transferId, data.blobUrl);
            if (payload.fileId) this.sessionBlobUrls.set(payload.fileId, data.blobUrl);
        }

        let saved = false;

        // 1. Supabase record
        if (this.supabase) {
            try {
                // Section 7: Avoid duplicate records by checking (user_id, transfer_id, direction)
                const { data: existing, error: selectErr } = await this.supabase
                    .from('transfer_history')
                    .select('id, status')
                    .eq('user_id', userId)
                    .eq('transfer_id', payload.transferId)
                    .eq('direction', payload.direction)
                    .maybeSingle();

                if (existing && existing.id) {
                    const { data: updated, error: updateErr } = await this.supabase
                        .from('transfer_history')
                        .update({
                            status: payload.status,
                            completed_at: payload.completedAt,
                            sha256: payload.sha256 || undefined,
                            file_size: payload.fileSize || undefined
                        })
                        .eq('id', existing.id)
                        .select()
                        .single();

                    if (!updateErr && updated) {
                        saved = true;
                    } else if (updateErr) {
                        console.error('[NexDrop History] Failed to save transfer history', updateErr.message || updateErr);
                    }
                } else {
                    const { data: inserted, error: insertErr } = await this.supabase
                        .from('transfer_history')
                        .insert({
                            user_id: userId,
                            transfer_id: payload.transferId,
                            file_id: payload.fileId,
                            file_name: payload.fileName,
                            file_size: payload.fileSize,
                            mime_type: payload.mimeType,
                            direction: payload.direction,
                            sender_device: payload.senderDevice,
                            receiver_device: payload.receiverDevice,
                            sender_platform: payload.senderPlatform,
                            receiver_platform: payload.receiverPlatform,
                            status: payload.status,
                            sha256: payload.sha256,
                            created_at: payload.createdAt,
                            completed_at: payload.completedAt
                        })
                        .select()
                        .single();

                    if (!insertErr && inserted) {
                        saved = true;
                    } else if (insertErr) {
                        console.error('[NexDrop History] Failed to save transfer history', insertErr.message || insertErr);
                    }
                }
            } catch (err) {
                console.error('[NexDrop History] Failed to save transfer history', err.message || err);
            }
        }

        // 2. Server fallback record
        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                const res = await fetch(`${this.serverUrl}/api/auth/history`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify(payload)
                });
                if (res.ok) {
                    saved = true;
                }
            } catch (e) {}
        }

        // 3. Local storage persistence per authenticated user
        this._saveLocalUserHistory(userId, payload);
        saved = true;

        if (saved) {
            console.log('[NexDrop History] history saved successfully');
        }

        return payload;
    }

    async getTransferHistory({ search = '', filter = 'all', sort = 'newest' } = {}) {
        const userId = await this.getAuthenticatedUserId();
        if (!userId) return [];

        // 1. Try Supabase
        if (this.supabase) {
            try {
                let query = this.supabase
                    .from('transfer_history')
                    .select('*')
                    .eq('user_id', userId);

                if (search && search.trim()) {
                    query = query.ilike('file_name', `%${search.trim()}%`);
                }

                if (filter && filter !== 'all') {
                    if (filter === 'sent' || filter === 'received') {
                        query = query.eq('direction', filter);
                    } else if (filter === 'completed') {
                        query = query.eq('status', 'completed');
                    } else if (filter === 'failed') {
                        query = query.in('status', ['failed', 'interrupted', 'cancelled']);
                    }
                }

                if (sort === 'oldest') {
                    query = query.order('created_at', { ascending: true });
                } else if (sort === 'largest') {
                    query = query.order('file_size', { ascending: false });
                } else if (sort === 'smallest') {
                    query = query.order('file_size', { ascending: true });
                } else {
                    query = query.order('created_at', { ascending: false });
                }

                const { data, error } = await query;
                if (!error && Array.isArray(data) && data.length > 0) {
                    return data.map(this._mapHistoryRow);
                }
            } catch (err) {
                console.warn('[NexDrop History] Supabase history exception:', err);
            }
        }

        // 2. Try Server fallback
        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                const queryParams = new URLSearchParams({ search, filter, sort });
                const res = await fetch(`${this.serverUrl}/api/auth/history?${queryParams}`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data.history) && data.history.length > 0) {
                        return data.history.map(this._mapHistoryRow);
                    }
                }
            } catch (e) {}
        }

        // 3. Fallback to Local Storage for this user
        let local = this._loadLocalUserHistory(userId).map(this._mapHistoryRow);
        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            local = local.filter(h => (h.fileName && h.fileName.toLowerCase().includes(q)));
        }
        if (filter && filter !== 'all') {
            if (filter === 'sent' || filter === 'received') {
                local = local.filter(h => h.direction === filter);
            } else if (filter === 'completed') {
                local = local.filter(h => h.status === 'completed');
            } else if (filter === 'failed') {
                local = local.filter(h => ['failed', 'interrupted', 'cancelled'].includes(h.status));
            }
        }
        if (sort === 'oldest') {
            local.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        } else if (sort === 'largest') {
            local.sort((a, b) => b.fileSize - a.fileSize);
        } else if (sort === 'smallest') {
            local.sort((a, b) => a.fileSize - b.fileSize);
        } else {
            local.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        }
        return local;
    }

    _mapHistoryRow(row) {
        return {
            id: row.id,
            transferId: row.transfer_id || row.transferId,
            fileId: row.file_id || row.fileId,
            fileName: row.file_name || row.fileName,
            fileSize: Number(row.file_size || row.fileSize || 0),
            mimeType: row.mime_type || row.mimeType || 'application/octet-stream',
            direction: (row.direction || 'sent').toLowerCase(),
            senderDevice: row.sender_device || row.senderDevice || 'MacBook Pro',
            receiverDevice: row.receiver_device || row.receiverDevice || 'Android Phone',
            senderPlatform: row.sender_platform || row.senderPlatform || 'macOS',
            receiverPlatform: row.receiver_platform || row.receiverPlatform || 'Android',
            status: row.status || 'completed',
            sha256: row.sha256 || '',
            createdAt: row.created_at || row.createdAt,
            completedAt: row.completed_at || row.completedAt
        };
    }

    async deleteTransferHistoryItem(historyId) {
        const userId = await this.getAuthenticatedUserId();
        if (!userId) return false;

        let success = false;
        if (this.supabase) {
            try {
                const { error } = await this.supabase
                    .from('transfer_history')
                    .delete()
                    .eq('id', historyId)
                    .eq('user_id', userId);
                if (!error) success = true;
            } catch (e) {}
        }

        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                const res = await fetch(`${this.serverUrl}/api/auth/history/${historyId}`, {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) success = true;
            } catch (e) {}
        }

        try {
            const key = `nexdrop_history_${userId}`;
            let existing = JSON.parse(localStorage.getItem(key) || '[]');
            existing = existing.filter(h => h.id !== historyId && h.transferId !== historyId);
            localStorage.setItem(key, JSON.stringify(existing));
            success = true;
        } catch (e) {}

        return success;
    }

    async clearAllTransferHistory() {
        const userId = await this.getAuthenticatedUserId();
        if (!userId) return false;

        let success = false;
        if (this.supabase) {
            try {
                const { error } = await this.supabase
                    .from('transfer_history')
                    .delete()
                    .eq('user_id', userId);
                if (!error) success = true;
            } catch (e) {}
        }

        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                const res = await fetch(`${this.serverUrl}/api/auth/history`, {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) success = true;
            } catch (e) {}
        }

        try {
            localStorage.removeItem(`nexdrop_history_${userId}`);
            success = true;
        } catch (e) {}

        return success;
    }

    // ── Analytics & Dashboard Overview ────────────────────────────────────────
    async getDashboardStats() {
        const userId = await this.getAuthenticatedUserId();
        if (!userId) {
            return { totalTransfers: 0, filesSent: 0, filesReceived: 0, totalBytesTransferred: 0 };
        }

        // 1. Try Supabase
        if (this.supabase) {
            try {
                const { data, error } = await this.supabase
                    .from('transfer_history')
                    .select('direction, file_size, status')
                    .eq('user_id', userId);

                if (!error && Array.isArray(data) && data.length > 0) {
                    const completed = data.filter(d => d.status === 'completed');
                    const totalTransfers = completed.length;
                    const filesSent = completed.filter(d => d.direction === 'sent').length;
                    const filesReceived = completed.filter(d => d.direction === 'received').length;
                    const totalBytes = completed.reduce((acc, curr) => acc + (Number(curr.file_size) || 0), 0);

                    return {
                        totalTransfers,
                        filesSent,
                        filesReceived,
                        totalBytesTransferred: totalBytes
                    };
                }
            } catch (e) {}
        }

        // 2. Try Server fallback
        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                const res = await fetch(`${this.serverUrl}/api/auth/stats`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) {
                    const stats = await res.json();
                    return stats;
                }
            } catch (e) {}
        }

        // 3. Fallback to Local Storage for this user
        const local = this._loadLocalUserHistory(userId);
        const completed = local.filter(d => d.status === 'completed');
        const totalTransfers = completed.length;
        const filesSent = completed.filter(d => d.direction === 'sent').length;
        const filesReceived = completed.filter(d => d.direction === 'received').length;
        const totalBytes = completed.reduce((acc, curr) => acc + (Number(curr.fileSize || curr.file_size) || 0), 0);

        return {
            totalTransfers,
            filesSent,
            filesReceived,
            totalBytesTransferred: totalBytes
        };
    }

    // ── Profile Updates & Account Deletion ────────────────────────────────────
    async updateProfile({ name, avatar }) {
        if (!this.currentUser) return;

        if (this.supabase) {
            try {
                await this.supabase.from('profiles').update({
                    full_name: name,
                    avatar_url: avatar,
                    updated_at: new Date().toISOString()
                }).eq('id', this.currentUser.id);

                await this.supabase.auth.updateUser({
                    data: { full_name: name, avatar_url: avatar }
                });
            } catch (e) {
                console.warn('[AUTH] Supabase update profile note:', e);
            }
        }

        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            await fetch(`${this.serverUrl}/api/auth/profile`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ name, avatar })
            });
        }

        if (name) this.currentUser.name = name;
        if (avatar) this.currentUser.avatar = avatar;
        localStorage.setItem(this.STORAGE_KEY_USER, JSON.stringify(this.currentUser));
        this.notifyAuthChange();
    }

    async deleteAccount() {
        if (!this.currentUser) return;

        if (this.supabase) {
            try {
                // Delete user's history and devices first
                await this.supabase.from('transfer_history').delete().eq('user_id', this.currentUser.id);
                await this.supabase.from('connected_devices').delete().eq('user_id', this.currentUser.id);
                await this.supabase.from('profiles').delete().eq('id', this.currentUser.id);
            } catch (e) {}
        }

        const token = localStorage.getItem(this.STORAGE_KEY_TOKEN);
        if (token) {
            try {
                await fetch(`${this.serverUrl}/api/auth/account`, {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${token}` }
                });
            } catch (e) {}
        }

        await this.signOut();
    }

    // ── User Transfer Preferences ─────────────────────────────────────────────
    getUserPreferences() {
        try {
            const raw = localStorage.getItem(this.STORAGE_KEY_PREFS);
            return raw ? JSON.parse(raw) : { autoAccept: false, showDeviceName: true };
        } catch (e) {
            return { autoAccept: false, showDeviceName: true };
        }
    }

    saveUserPreferences(prefs) {
        localStorage.setItem(this.STORAGE_KEY_PREFS, JSON.stringify(prefs));
        if (window.AppState) {
            window.AppState.autoAccept = !!prefs.autoAccept;
        }
    }
}

window.NexDropAuth = new NexDropAuthService();
