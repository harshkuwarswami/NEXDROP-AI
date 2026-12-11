# NexDrop Production Google Authentication & Supabase Setup Guide

This document provides complete instructions for configuring Google OAuth, Supabase Auth, Row Level Security (RLS), and database schemas for NexDrop in production.

---

## 1. Architecture Overview

- **Auth Engine**: Supabase Auth + Google OAuth 2.0.
- **Database Engine**: PostgreSQL with Row Level Security (RLS) enabled on all tables.
- **Zero Cloud File Storage Rule**: Only file **metadata** (`file_name`, `file_size`, `mime_type`, `direction`, `sha256`, `sender_device`, `receiver_device`, `timestamps`) is stored in `transfer_history`. Actual files remain strictly peer-to-peer on the local device via WebRTC DataChannel.
- **Decoupled P2P Transfers**: Direct P2P transfers never require mandatory authentication. Logged-in users automatically have their transfer history recorded on both sender and receiver devices.

---

## 2. Environment Variables

Create `.env` in the project root or in `server/`:

```env
# NexDrop Environment Configuration

# Server Ports
PORT=4000
HTTPS_PORT=4443

# Production Application URLs (Do not hardcode localhost)
SITE_URL=http://localhost:4000
AUTH_REDIRECT_URL=http://localhost:4000/auth/callback

# Supabase Project Credentials (from your Supabase Dashboard -> Project Settings -> API)
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_xxx
# Backward compatibility fallback:
VITE_SUPABASE_ANON_KEY=

# Server-side Supabase Secret Key (Server-only! Never expose to client!)
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SECRET_KEY=sb_secret_xxx
```

---

## 3. Google Cloud Console Configuration

### Step 1: Create Google OAuth 2.0 Credentials
1. Navigate to the [Google Cloud Console Credentials Page](https://console.cloud.google.com/apis/credentials).
2. Click **Create Credentials** -> **OAuth Client ID**.
3. Application Type: **Web application**.
4. Name: `NexDrop Web Client`.

### Step 2: Configure Authorized JavaScript Origins
Add both local development and your production domain:
- `http://localhost:4000`
- `https://localhost:4443`
- `https://your-production-domain.com`

### Step 3: Configure Authorized Redirect URIs
If routing through Supabase Auth (Recommended):
- Add your Supabase Auth callback URL:
  `https://<your-project-id>.supabase.co/auth/v1/callback`

If hosting custom OAuth callback:
- `http://localhost:4000/auth/callback`
- `https://your-production-domain.com/auth/callback`

### Step 4: Copy Client ID & Client Secret
- Copy your **Client ID** and **Client Secret** into your Supabase Dashboard under **Authentication -> Providers -> Google**.

---

## 4. Supabase Database Schema & RLS Policies

Run the SQL script located at [`server/data/supabase-schema.sql`](file:///Users/a/Documents/nexdrop/server/data/supabase-schema.sql) in the **Supabase SQL Editor**:

```sql
-- Enables RLS on all tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connected_devices ENABLE ROW LEVEL SECURITY;

-- Profiles: Users can view and update their own profile
CREATE POLICY "Users can read own profile" ON public.profiles FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users can update own profile" ON public.profiles FOR UPDATE USING (auth.uid() = id);

-- Transfer History: Users can only access their own history
CREATE POLICY "Users can select own history" ON public.transfer_history FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own history" ON public.transfer_history FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own history" ON public.transfer_history FOR DELETE USING (auth.uid() = user_id);

-- Connected Devices: Users can only manage their own devices
CREATE POLICY "Users can select own devices" ON public.connected_devices FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own devices" ON public.connected_devices FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own devices" ON public.connected_devices FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete own devices" ON public.connected_devices FOR DELETE USING (auth.uid() = user_id);
```

---

## 5. Supported Routes

| Route | View | Description |
|---|---|---|
| `/` | Home | Send/Receive files immediately with zero friction |
| `/transfer` | Transfer | Full P2P transfer workspace with radar, QR & PIN pairing |
| `/profile` | Profile Dashboard | Real database metrics (Transfers, Sent, Received, Data), Recent transfers, Connected Devices |
| `/history` | Transfer History | Modern file cards, search, filter (All, Sent, Received, Completed, Failed), sort (Newest, Oldest, Largest, Smallest), and Details modal |
| `/settings` | Settings | Account identity, display name, transfer preferences, and account deletion |
| `/auth/callback` | OAuth Callback | Authenticates session and restores user's originating page (e.g. `/transfer`) |
