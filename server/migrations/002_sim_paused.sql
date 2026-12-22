-- An admin pause lives in the database so every running instance obeys it.
ALTER TABLE matches ADD COLUMN IF NOT EXISTS sim_paused boolean NOT NULL DEFAULT false;
