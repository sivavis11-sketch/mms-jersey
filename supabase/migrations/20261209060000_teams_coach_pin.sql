-- MMS Jersey: teams, "already has a jersey", coach PIN, one number per team.
--
-- • Each player can belong to a team (e.g. "U12 A"). Inside one team a jersey number can't be
--   used twice; Team A and Team B of a category can share numbers.
-- • Players who already own a jersey are marked has_jersey (they keep their number).
-- • The coach opens /measure with a PIN (no admin login) and saves chest, number and name.
--   The PIN is stored hashed. After 10 wrong PINs in a row the coach screen locks for 10 minutes.
-- • Parents see the coach's number and name already filled in and may change them (not the size).
--
-- Safe to run more than once.

-- 1. Columns ------------------------------------------------------------------------

ALTER TABLE jersey.players ADD COLUMN IF NOT EXISTS team TEXT;
ALTER TABLE jersey.players ADD COLUMN IF NOT EXISTS has_jersey BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE jersey.settings ADD COLUMN IF NOT EXISTS coach_pin_hash TEXT;
ALTER TABLE jersey.settings ADD COLUMN IF NOT EXISTS coach_pin_fails INT NOT NULL DEFAULT 0;
ALTER TABLE jersey.settings ADD COLUMN IF NOT EXISTS coach_locked_until TIMESTAMPTZ;

-- Coach PIN 0011 (only set if none is set yet).
UPDATE jersey.settings SET coach_pin_hash = extensions.crypt('0011', extensions.gen_salt('bf'))
WHERE id = 1 AND coach_pin_hash IS NULL;

-- 2. Challengers Cup 2026-27 teams (from Siva's list, 2026-12-09) ----------------------

WITH v(adm, team, has_jersey) AS (VALUES
  ('41542023','U10',false),
  ('43572025','U10',false),
  ('41362023','U10',false),
  ('45922026','U10',false),
  ('37662021','U10',false),
  ('45672025','U10',false),
  ('46282026','U10',false),
  ('38412022','U10',false),
  ('45972026','U12 A',false),
  ('38482022','U12 B',false),
  ('46492026','U12 B',false),
  ('39662022','U12 B',false),
  ('37162021','U12 B',true),
  ('43592025','U12 B',false),
  ('44862025','U12 B',false),
  ('44632025','U14 A',false),
  ('39262022','U14 A',false),
  ('40192023','U14 A',false),
  ('45912026','U14 A',false),
  ('46072026','U14 A',false),
  ('36972021','U14 B',true),
  ('33282018','U14 B',false),
  ('33372022','U14 B',true),
  ('43812025','U14 B',true),
  ('40152023','U14 B',false),
  ('37562021','U14 B',false),
  ('42672024','U16 Boys',true),
  ('25062016','U16 Boys',true),
  ('40222023','U16 Boys',true),
  ('46382026','U16 Boys',true),
  ('24952016','U16 Boys',true),
  ('45072025','U16 Boys',true),
  ('22102015','U16 Boys',true),
  ('46322026','U16 Boys',true),
  ('26892017','U16 Girls',false),
  ('41842024','U16 Girls',false),
  ('26012016','U16 Girls',false),
  ('39552022','U16 Girls',false),
  ('25032016','U16 Girls',false),
  ('31332018','U16 Girls',false),
  ('24472016','U16 Girls',false),
  ('21472015','U16 Girls',false),
  ('42292024','U16 Girls',false),
  ('32312018','U16 Girls',false),
  ('46602026','U18',false),
  ('45242025','U18',true),
  ('43552025','U18',true),
  ('43942025','U18',false),
  ('44692025','U18',true),
  ('44112025','U18',false),
  ('44722025','U18',true),
  ('43692025','U18',false)
)
UPDATE jersey.players p
SET team = v.team, has_jersey = p.has_jersey OR v.has_jersey, is_football = true, updated_at = now()
FROM v WHERE p.admission_no = v.adm;

-- Nuthan N S already has a jersey (No. 25) but is not on the cup list.
UPDATE jersey.players SET has_jersey = true WHERE admission_no = '30922018';

-- 3. Helpers --------------------------------------------------------------------------

-- Another active player in the same team already has this number?
CREATE OR REPLACE FUNCTION jersey.number_taken_by(p_team TEXT, p_number INT, p_player UUID)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT full_name FROM jersey.players
  WHERE p_team IS NOT NULL AND p_number IS NOT NULL
    AND team = p_team AND jersey_number = p_number AND is_active AND id <> p_player
  LIMIT 1;
$$;

-- Admin login or the right coach PIN: returns 'ok', 'wrong' or 'locked'. It never raises, so
-- the wrong-PIN count is saved; 10 wrong PINs in a row lock the coach screen for 10 minutes.
DROP FUNCTION IF EXISTS jersey.require_coach(TEXT);
CREATE OR REPLACE FUNCTION jersey.coach_pin_state(p_pin TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  cfg jersey.settings;
BEGIN
  IF public.jersey_is_admin() THEN
    RETURN 'ok';
  END IF;
  SELECT * INTO cfg FROM jersey.settings WHERE id = 1 FOR UPDATE;
  IF cfg.coach_locked_until IS NOT NULL AND cfg.coach_locked_until > now() THEN
    RETURN 'locked';
  END IF;
  IF cfg.coach_pin_hash IS NULL OR p_pin IS NULL
     OR extensions.crypt(p_pin, cfg.coach_pin_hash) <> cfg.coach_pin_hash THEN
    UPDATE jersey.settings SET
      coach_pin_fails = CASE WHEN coach_pin_fails + 1 >= 10 THEN 0 ELSE coach_pin_fails + 1 END,
      coach_locked_until = CASE WHEN coach_pin_fails + 1 >= 10 THEN now() + interval '10 minutes'
                                ELSE coach_locked_until END
    WHERE id = 1;
    RETURN 'wrong';
  END IF;
  IF cfg.coach_pin_fails <> 0 THEN
    UPDATE jersey.settings SET coach_pin_fails = 0 WHERE id = 1;
  END IF;
  RETURN 'ok';
END;
$$;

-- 4. Coach: list players and save chest, number and name --------------------------------

DROP FUNCTION IF EXISTS public.jersey_coach_list_players(TEXT);
CREATE OR REPLACE FUNCTION public.jersey_coach_list_players(p_pin TEXT)
RETURNS TABLE (
  id UUID, full_name TEXT, class_name TEXT, admission_no TEXT, jersey_number INT, print_name TEXT,
  jersey_size TEXT, chest_in NUMERIC, is_active BOOLEAN, is_football BOOLEAN, team TEXT,
  has_jersey BOOLEAN, order_state TEXT
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF jersey.coach_pin_state(p_pin) <> 'ok' THEN
    RETURN;  -- wrong PIN: no rows (the count of wrong PINs is kept)
  END IF;
  RETURN QUERY
    SELECT p.id, p.full_name, p.class_name, p.admission_no, p.jersey_number, p.print_name,
           p.jersey_size, p.chest_in, p.is_active, p.is_football, p.team, p.has_jersey,
           coalesce(o.payment_status, 'none')
    FROM jersey.players p
    LEFT JOIN LATERAL (
      SELECT lo.payment_status FROM jersey.orders lo
      WHERE lo.player_id = p.id AND lo.order_status <> 'cancelled'
      ORDER BY lo.created_at DESC LIMIT 1
    ) o ON true
    WHERE p.is_active
    ORDER BY p.team NULLS LAST, p.full_name;
END;
$$;

DROP FUNCTION IF EXISTS public.jersey_coach_save_player(TEXT, UUID, NUMERIC, INT, TEXT);
CREATE OR REPLACE FUNCTION public.jersey_coach_save_player(
  p_pin TEXT, p_id UUID, p_chest_in NUMERIC, p_jersey_number INT, p_print_name TEXT
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  pl jersey.players;
  taken TEXT;
  clean_print TEXT := nullif(upper(regexp_replace(trim(coalesce(p_print_name, '')), '\s+', ' ', 'g')), '');
BEGIN
  IF jersey.coach_pin_state(p_pin) <> 'ok' THEN
    RETURN jsonb_build_object('error', 'Wrong PIN. Please open the coach page again.');
  END IF;
  SELECT * INTO pl FROM jersey.players WHERE id = p_id FOR UPDATE;
  IF pl.id IS NULL THEN
    RAISE EXCEPTION 'Player not found';
  END IF;
  IF p_chest_in IS NOT NULL AND p_chest_in <> 0 AND NOT (p_chest_in BETWEEN 5 AND 40) THEN
    RAISE EXCEPTION 'Chest size must be between 5 and 40 inches';
  END IF;
  IF p_jersey_number IS NOT NULL AND p_jersey_number NOT BETWEEN 0 AND 99 THEN
    RAISE EXCEPTION 'Jersey number must be from 0 to 99';
  END IF;
  IF clean_print IS NOT NULL AND (length(clean_print) > 12 OR clean_print !~ '^[A-Z][A-Z .''-]*$') THEN
    RAISE EXCEPTION 'Name to print: up to 12 letters';
  END IF;
  taken := jersey.number_taken_by(pl.team, p_jersey_number, pl.id);
  IF taken IS NOT NULL THEN
    RAISE EXCEPTION 'No. % is already taken in % by %.', p_jersey_number, pl.team, taken;
  END IF;

  UPDATE jersey.players SET
    chest_in = nullif(p_chest_in, 0),
    jersey_size = jersey.size_for_chest(nullif(p_chest_in, 0)),
    jersey_number = p_jersey_number,
    print_name = clean_print,
    updated_at = now()
  WHERE id = pl.id
  RETURNING * INTO pl;

  RETURN jsonb_build_object('id', pl.id, 'chest_in', pl.chest_in, 'jersey_size', pl.jersey_size,
    'jersey_number', pl.jersey_number, 'print_name', pl.print_name);
END;
$$;

DROP FUNCTION IF EXISTS public.jersey_coach_check_pin(TEXT);
CREATE OR REPLACE FUNCTION public.jersey_coach_check_pin(p_pin TEXT)
RETURNS TEXT LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT jersey.coach_pin_state(p_pin); $$;

-- 5. Parent search returns the coach's number, name and team ----------------------------

DROP FUNCTION IF EXISTS public.jersey_search_players(TEXT);
CREATE OR REPLACE FUNCTION public.jersey_search_players(p_query TEXT)
RETURNS TABLE (
  id UUID, full_name TEXT, class_name TEXT, admission_no TEXT, order_state TEXT,
  order_count INT, last_order_id TEXT, last_jersey_number INT, last_jersey_size TEXT,
  jersey_size TEXT, jersey_number INT, print_name TEXT, team TEXT, has_jersey BOOLEAN
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH q AS (
    SELECT translate(lower(regexp_replace(trim(coalesce(p_query, '')), '\s+', ' ', 'g')), '%_\', '') AS t
  )
  SELECT p.id, p.full_name, p.class_name, p.admission_no, coalesce(o.payment_status, 'none'),
         coalesce(o.n, 0), o.order_id, o.jersey_number, o.jersey_size, p.jersey_size,
         p.jersey_number, p.print_name, p.team, p.has_jersey
  FROM jersey.players p
  CROSS JOIN q
  LEFT JOIN LATERAL (
    SELECT lo.payment_status, lo.order_id, lo.jersey_number, lo.jersey_size,
           count(*) OVER ()::INT AS n
    FROM jersey.orders lo
    WHERE lo.player_id = p.id AND lo.order_status <> 'cancelled'
    ORDER BY lo.created_at DESC
    LIMIT 1
  ) o ON true
  WHERE p.is_active
    AND length(q.t) >= 3
    AND (lower(p.full_name) LIKE '%' || q.t || '%'
         OR (q.t ~ '^[0-9]+$' AND p.admission_no LIKE q.t || '%'))
  ORDER BY (lower(p.full_name) LIKE q.t || '%') DESC, p.full_name
  LIMIT 8;
$$;

-- 6. Place order: one number per team; the parent's number and name go back on the player --

CREATE OR REPLACE FUNCTION public.jersey_place_order(
  p_player_id UUID,
  p_jersey_number INT,
  p_print_name TEXT,
  p_jersey_size TEXT,
  p_new_set BOOLEAN DEFAULT false
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  cfg jersey.settings;
  pl jersey.players;
  existing jersey.orders;
  result jersey.orders;
  final_size TEXT;
  taken TEXT;
  clean_print TEXT := upper(regexp_replace(trim(coalesce(p_print_name, '')), '\s+', ' ', 'g'));
BEGIN
  SELECT * INTO cfg FROM jersey.settings WHERE id = 1;
  IF NOT cfg.orders_open THEN
    RAISE EXCEPTION 'Orders are closed right now. Please contact the school.';
  END IF;

  SELECT * INTO pl FROM jersey.players WHERE id = p_player_id AND is_active FOR UPDATE;
  IF pl.id IS NULL THEN
    RAISE EXCEPTION 'Student not found. Please search for the name again.';
  END IF;

  IF p_jersey_number IS NULL OR p_jersey_number NOT BETWEEN 0 AND 99 THEN
    RAISE EXCEPTION 'Enter a jersey number from 0 to 99.';
  END IF;
  IF clean_print = '' OR length(clean_print) > 12 OR clean_print !~ '^[A-Z][A-Z .''-]*$' THEN
    RAISE EXCEPTION 'Enter the name to print: up to 12 letters.';
  END IF;
  IF pl.jersey_size IS NULL THEN
    RAISE EXCEPTION 'The coach has not set the jersey size for % yet. Please check back later.', pl.full_name;
  END IF;
  final_size := pl.jersey_size;

  taken := jersey.number_taken_by(pl.team, p_jersey_number, pl.id);
  IF taken IS NOT NULL THEN
    RAISE EXCEPTION 'No. % is already taken in %. Please pick another number.', p_jersey_number, pl.team;
  END IF;

  IF NOT coalesce(p_new_set, false) THEN
    SELECT * INTO existing FROM jersey.orders
    WHERE player_id = pl.id AND order_status <> 'cancelled' AND payment_status IN ('pending','rejected')
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF existing.id IS NOT NULL THEN
    UPDATE jersey.orders SET
      jersey_number = p_jersey_number,
      print_name = clean_print,
      jersey_size = final_size,
      amount = cfg.unit_price
    WHERE id = existing.id
    RETURNING * INTO result;
  ELSE
    INSERT INTO jersey.orders (
      order_id, access_token, player_id, player_name, class_name, admission_no,
      jersey_number, print_name, jersey_size, amount, payment_status, order_status
    ) VALUES (
      'MMS-' || to_char(now(), 'YY') || '-' || nextval('jersey.order_seq'),
      encode(extensions.gen_random_bytes(24), 'hex'),
      pl.id, pl.full_name, pl.class_name, pl.admission_no,
      p_jersey_number, clean_print, final_size, cfg.unit_price, 'pending', 'new'
    )
    RETURNING * INTO result;
  END IF;

  -- Keep the player's number and name in step, so the team's numbers stay unique.
  UPDATE jersey.players SET jersey_number = p_jersey_number, print_name = clean_print, updated_at = now()
  WHERE id = pl.id;

  RETURN jersey.order_json(result) - 'payment_proof' - 'payment_verified_by' - 'admin_notes'
    || jsonb_build_object('access_token', result.access_token);
END;
$$;

REVOKE ALL ON FUNCTION jersey.number_taken_by(TEXT, INT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION jersey.coach_pin_state(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jersey_coach_list_players(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jersey_coach_save_player(TEXT, UUID, NUMERIC, INT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jersey_coach_check_pin(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jersey_search_players(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jersey_place_order(UUID, INT, TEXT, TEXT, BOOLEAN) TO anon, authenticated;
