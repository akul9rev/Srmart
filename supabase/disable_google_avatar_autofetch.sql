-- Disable auto-fetching of Google profile pictures on signup and purge existing Google avatar URLs

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  v_name TEXT;
  v_dept TEXT;
  v_year TEXT;
BEGIN
  v_name := COALESCE(NULLIF(TRIM(new.raw_user_meta_data->>'full_name'), ''), split_part(new.email, '@', 1), 'Student');
  IF char_length(v_name) < 2 THEN
    v_name := v_name || ' Student';
  END IF;
  IF char_length(v_name) > 100 THEN
    v_name := substring(v_name from 1 for 100);
  END IF;

  v_dept := COALESCE(NULLIF(TRIM(new.raw_user_meta_data->>'department'), ''), 'Engineering');
  v_year := COALESCE(NULLIF(TRIM(new.raw_user_meta_data->>'year_of_study'), ''), 'Student');

  -- Insert profile with avatar_url = NULL so default campus initial badge is always used
  INSERT INTO public.profiles (id, full_name, email, department, year_of_study, phone, avatar_url)
  VALUES (
    new.id,
    v_name,
    new.email,
    v_dept,
    v_year,
    new.raw_user_meta_data->>'phone',
    NULL
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    email = EXCLUDED.email,
    updated_at = now();
  RETURN new;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    INSERT INTO public.profiles (id, full_name, email, department, year_of_study, avatar_url)
    VALUES (
      new.id,
      COALESCE(NULLIF(split_part(new.email, '@', 1), ''), 'Student') || ' User',
      new.email,
      'Engineering',
      'Student',
      NULL
    )
    ON CONFLICT (id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Purge any existing Google OAuth profile picture URLs from profiles
UPDATE public.profiles
SET avatar_url = NULL
WHERE avatar_url LIKE '%googleusercontent.com%'
   OR avatar_url LIKE '%ggpht.com%'
   OR avatar_url LIKE '%google.%';
