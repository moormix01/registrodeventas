-- ============================================================
--  REGISTRO DE VENTAS — Schema de base de datos propia
--  Corre este SQL en tu base de datos nueva (Supabase, Neon, etc.)
-- ============================================================

-- Cuentas de proveedor (tu stock comprado a proveedores)
CREATE TABLE IF NOT EXISTS provider_accounts (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL,
  password      TEXT,
  platform      TEXT NOT NULL,
  provider_name TEXT,
  status        TEXT NOT NULL DEFAULT 'active',
  -- status: 'active' = disponible, 'in_use' = asignada a un cliente
  created_at    TIMESTAMP DEFAULT NOW()
);

-- Cuentas propias (tu stock propio)
CREATE TABLE IF NOT EXISTS own_accounts (
  id         SERIAL PRIMARY KEY,
  email      TEXT NOT NULL,
  password   TEXT,
  platform   TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'available',
  -- status: 'available' = disponible, 'sold' = vendida
  created_at TIMESTAMP DEFAULT NOW()
);

-- Ventas de cuenta completa
CREATE TABLE IF NOT EXISTS full_account_sales (
  id             SERIAL PRIMARY KEY,
  email          TEXT,
  password       TEXT,
  platform       TEXT NOT NULL,
  client_name    TEXT,
  sale_price     NUMERIC(10,2),
  purchase_date  DATE,
  account_source TEXT,       -- 'provider' o 'own'
  account_id     INTEGER,    -- ID en provider_accounts u own_accounts
  status         TEXT DEFAULT 'active',
  duration       INTEGER,    -- meses de duración
  order_number   TEXT,
  created_at     TIMESTAMP DEFAULT NOW()
);

-- Grupo de perfiles (una cuenta usada para varios perfiles)
CREATE TABLE IF NOT EXISTS profile_groups (
  id                SERIAL PRIMARY KEY,
  email             TEXT,
  password          TEXT,
  platform          TEXT NOT NULL,
  duration          INTEGER,
  profiles_count    INTEGER DEFAULT 1,
  price_per_profile NUMERIC(10,2),
  sale_price        NUMERIC(10,2),
  account_source    TEXT,
  account_id        INTEGER,
  created_at        TIMESTAMP DEFAULT NOW()
);

-- Perfiles individuales vendidos
CREATE TABLE IF NOT EXISTS profile_sales (
  id            SERIAL PRIMARY KEY,
  group_id      INTEGER REFERENCES profile_groups(id),
  client_name   TEXT,
  purchase_date DATE,
  status        TEXT DEFAULT 'active',
  order_number  TEXT,
  created_at    TIMESTAMP DEFAULT NOW()
);

-- Índices para búsquedas rápidas
CREATE INDEX IF NOT EXISTS idx_provider_platform ON provider_accounts(platform, status);
CREATE INDEX IF NOT EXISTS idx_own_platform      ON own_accounts(platform, status);
CREATE INDEX IF NOT EXISTS idx_full_email        ON full_account_sales(email);
CREATE INDEX IF NOT EXISTS idx_full_client       ON full_account_sales(client_name);
CREATE INDEX IF NOT EXISTS idx_profile_group     ON profile_sales(group_id);
CREATE INDEX IF NOT EXISTS idx_profile_client    ON profile_sales(client_name);
