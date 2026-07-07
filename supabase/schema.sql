-- Closing+ — Schéma Supabase
-- Exécuter dans l'éditeur SQL du dashboard Supabase

-- Table utilisateurs
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  nom TEXT,
  plan TEXT DEFAULT 'trial',
  trial_ends_at TIMESTAMPTZ,
  stripe_customer_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Profils business (configuration IA)
CREATE TABLE IF NOT EXISTS profils_business (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE UNIQUE,
  secteur TEXT,
  activite TEXT,
  produit_principal TEXT,
  prix_produit TEXT,
  cible_client TEXT,
  objections_courantes TEXT[],
  arguments_cles TEXT[],
  style_vente TEXT,
  onboarding_complete BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Sessions d'appel
CREATE TABLE IF NOT EXISTS sessions_appel (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  duree_secondes INTEGER,
  transcript TEXT,
  nb_objections INTEGER DEFAULT 0,
  nb_signaux_achat INTEGER DEFAULT 0,
  resume TEXT,
  score_appel INTEGER
);

-- Abonnements Stripe
CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE UNIQUE,
  stripe_subscription_id TEXT,
  plan TEXT,
  status TEXT,
  current_period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index pour les requêtes fréquentes
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions_appel(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id);
