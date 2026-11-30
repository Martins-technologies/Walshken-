ALTER TABLE employees ALTER COLUMN email DROP NOT NULL;
ALTER TABLE employees ADD COLUMN login_username text
    CONSTRAINT employees_login_username_check CHECK (login_username IS NULL OR login_username ~ '^[a-z0-9][a-z0-9._-]{0,59}$');
CREATE UNIQUE INDEX employees_org_login_username_unique ON employees (org_id, login_username)
    WHERE login_username IS NOT NULL;

ALTER TABLE credentials ADD COLUMN temporary_password_expires_at text;
ALTER TABLE sessions ADD COLUMN mfa_verified_at text;
