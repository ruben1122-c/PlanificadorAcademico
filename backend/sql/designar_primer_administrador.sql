-- Ejecutar DESPUÉS de la migración 20261206165729_user_access_approval.sql.
-- Sustituye el correo de ejemplo por el de la cuenta existente que administrará el sistema.
-- Verifica el correo antes de ejecutar. No se crea ninguna cuenta en este paso.
BEGIN;
DO $$
DECLARE
    correo_administrador text := 'REEMPLAZAR_POR_CORREO_DEL_ADMINISTRADOR';
    usuario_id uuid;
    coincidencias integer;
BEGIN
    SELECT count(*) INTO coincidencias FROM auth.users WHERE lower(email) = lower(correo_administrador);
    IF coincidencias <> 1 THEN
        RAISE EXCEPTION 'Se esperaba una cuenta y se encontraron %; no se cambió nada.', coincidencias;
    END IF;
    SELECT id INTO usuario_id FROM auth.users WHERE lower(email) = lower(correo_administrador);
    UPDATE public.user_access SET role = 'admin', status = 'approved', reviewed_at = now()
    WHERE user_id = usuario_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'La cuenta no tiene registro de acceso; revisa la migración.';
    END IF;
END $$;
COMMIT;

-- Verificación: muestra las cuentas administradoras, sin credenciales.
SELECT u.email, a.role, a.status, a.reviewed_at
FROM public.user_access a JOIN auth.users u ON u.id = a.user_id
WHERE a.role = 'admin';
