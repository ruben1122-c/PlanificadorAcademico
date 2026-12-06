-- Aplicar antes de desplegar el backend. Las cuentas existentes conservan acceso.
BEGIN;
CREATE TABLE public.user_access (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
    requested_at timestamptz NOT NULL DEFAULT now(),
    reviewed_at timestamptz,
    reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
ALTER TABLE public.user_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_access FROM PUBLIC, anon, authenticated;

-- Filas preexistentes se aprueban para no bloquear cuentas actuales.
INSERT INTO public.user_access (user_id, status)
SELECT id, 'approved' FROM auth.users;

CREATE FUNCTION public.create_pending_user_access()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    INSERT INTO public.user_access (user_id) VALUES (NEW.id);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.create_pending_user_access() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER create_pending_user_access
AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.create_pending_user_access();
COMMIT;
