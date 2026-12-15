-- Additive, Idempotent Supabase Schema Migration for ZST AI Multi-User Personal Assistant
-- Safely adds user-isolated tables with strict RLS policies scoped to auth.uid() = user_id.
-- Does NOT drop, alter, or overwrite any existing ecommerce tables.

CREATE TABLE IF NOT EXISTS public.ai_chat_sessions (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New Conversation',
  mode TEXT NOT NULL DEFAULT 'website',
  summary TEXT DEFAULT '',
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_user_updated
  ON public.ai_chat_sessions (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.ai_user_memory (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_key TEXT NOT NULL,
  label TEXT NOT NULL,
  memory_value TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'preference',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, memory_key)
);

CREATE INDEX IF NOT EXISTS idx_ai_user_memory_user
  ON public.ai_user_memory (user_id);

CREATE TABLE IF NOT EXISTS public.ai_plans (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  goal TEXT DEFAULT '',
  budget_pkr NUMERIC,
  summary TEXT DEFAULT '',
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  estimated_expenses JSONB NOT NULL DEFAULT '[]'::jsonb,
  tools_recommended JSONB NOT NULL DEFAULT '[]'::jsonb,
  risks_and_tips JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_plans_user_updated
  ON public.ai_plans (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.ai_tasks (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'medium',
  due_date TEXT,
  plan_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_tasks_user_updated
  ON public.ai_tasks (user_id, updated_at DESC);

-- Enable Row-Level Security (Strict per-user isolation)
ALTER TABLE public.ai_chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_user_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_tasks ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ai_chat_sessions' AND policyname = 'Users own ai_chat_sessions'
  ) THEN
    CREATE POLICY "Users own ai_chat_sessions" ON public.ai_chat_sessions
      FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ai_user_memory' AND policyname = 'Users own ai_user_memory'
  ) THEN
    CREATE POLICY "Users own ai_user_memory" ON public.ai_user_memory
      FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ai_plans' AND policyname = 'Users own ai_plans'
  ) THEN
    CREATE POLICY "Users own ai_plans" ON public.ai_plans
      FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ai_tasks' AND policyname = 'Users own ai_tasks'
  ) THEN
    CREATE POLICY "Users own ai_tasks" ON public.ai_tasks
      FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;
END $$;
