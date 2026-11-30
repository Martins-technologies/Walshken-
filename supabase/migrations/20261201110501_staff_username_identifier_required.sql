ALTER TABLE employees ADD CONSTRAINT employees_sign_in_identifier_required
    CHECK (email IS NOT NULL OR login_username IS NOT NULL);
