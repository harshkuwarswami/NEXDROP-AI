-- ==============================================================================
-- NexDrop Supabase PostgreSQL Schema & Row Level Security (RLS) Policies
-- ==============================================================================
-- Run this script in your Supabase SQL Editor (https://app.supabase.com)
-- to create all production tables, indexes, triggers, and security policies.

-- 1. Create PROFILES Table
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name TEXT,
    email TEXT,
    avatar_url TEXT,
    provider TEXT DEFAULT 'google',
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 2. Create TRANSFER_HISTORY Table (Zero Cloud File Storage - Metadata Only!)
CREATE TABLE IF NOT EXISTS public.transfer_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    transfer_id TEXT NOT NULL,
    file_id TEXT,
    file_name TEXT NOT NULL,
    file_size BIGINT NOT NULL DEFAULT 0,
    mime_type TEXT,
    direction TEXT NOT NULL CHECK (direction IN ('sent', 'received')),
    sender_device TEXT,
    receiver_device TEXT,
    sender_platform TEXT,
    receiver_platform TEXT,
    status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('transferring', 'verifying', 'completed', 'failed', 'cancelled', 'interrupted')),
    sha256 TEXT,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    completed_at TIMESTAMPTZ
);

-- 3. Create CONNECTED_DEVICES Table
CREATE TABLE IF NOT EXISTS public.connected_devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    platform TEXT NOT NULL,
    last_seen TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    is_trusted BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    UNIQUE (user_id, device_id)
);

-- 4. Create Performance Indexes
CREATE INDEX IF NOT EXISTS idx_transfer_history_user_id ON public.transfer_history(user_id);
CREATE INDEX IF NOT EXISTS idx_transfer_history_created_at ON public.transfer_history(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfer_history_transfer_id ON public.transfer_history(transfer_id);
CREATE INDEX IF NOT EXISTS idx_connected_devices_user_id ON public.connected_devices(user_id);
CREATE INDEX IF NOT EXISTS idx_connected_devices_device_id ON public.connected_devices(device_id);

-- 5. Enable Row Level Security (RLS) on all tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connected_devices ENABLE ROW LEVEL SECURITY;

-- 6. Row Level Security Policies for PROFILES
-- Users can view their own profile
CREATE POLICY "Users can view own profile"
    ON public.profiles FOR SELECT
    USING (auth.uid() = id);

-- Users can update their own profile
CREATE POLICY "Users can update own profile"
    ON public.profiles FOR UPDATE
    USING (auth.uid() = id);

-- Users can insert their own profile
CREATE POLICY "Users can insert own profile"
    ON public.profiles FOR INSERT
    WITH CHECK (auth.uid() = id);

-- 7. Row Level Security Policies for TRANSFER_HISTORY
-- Users can view their own transfer history
CREATE POLICY "Users can view own transfer history"
    ON public.transfer_history FOR SELECT
    USING (auth.uid() = user_id);

-- Users can insert into their own transfer history
CREATE POLICY "Users can insert own transfer history"
    ON public.transfer_history FOR INSERT
    WITH CHECK (auth.uid() = user_id);

-- Users can update their own transfer history
CREATE POLICY "Users can update own transfer history"
    ON public.transfer_history FOR UPDATE
    USING (auth.uid() = user_id);

-- Users can delete items from their own transfer history
CREATE POLICY "Users can delete own transfer history"
    ON public.transfer_history FOR DELETE
    USING (auth.uid() = user_id);

-- 8. Row Level Security Policies for CONNECTED_DEVICES
-- Users can view their own devices
CREATE POLICY "Users can view own connected devices"
    ON public.connected_devices FOR SELECT
    USING (auth.uid() = user_id);

-- Users can insert their own devices
CREATE POLICY "Users can insert own connected devices"
    ON public.connected_devices FOR INSERT
    WITH CHECK (auth.uid() = user_id);

-- Users can update their own devices
CREATE POLICY "Users can update own connected devices"
    ON public.connected_devices FOR UPDATE
    USING (auth.uid() = user_id);

-- Users can delete their own devices
CREATE POLICY "Users can delete own connected devices"
    ON public.connected_devices FOR DELETE
    USING (auth.uid() = user_id);

-- 9. Trigger: Automatically create public.profiles record when new auth.users signs up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
    INSERT INTO public.profiles (id, full_name, email, avatar_url, provider)
    VALUES (
        new.id,
        COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'NexDrop User'),
        new.email,
        COALESCE(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture', NULL),
        COALESCE(new.app_metadata->>'provider', 'google')
    )
    ON CONFLICT (id) DO UPDATE SET
        full_name = EXCLUDED.full_name,
        email = EXCLUDED.email,
        avatar_url = COALESCE(EXCLUDED.avatar_url, public.profiles.avatar_url),
        updated_at = timezone('utc'::text, now());
    RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
