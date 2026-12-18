-- Password IDs written as email addresses use a reserved suffix. Enforce
-- uniqueness against the corresponding real mailbox in the same DB operation.
CREATE UNIQUE INDEX user_login_identity_uidx ON user (
  lower(CASE
    WHEN substr(lower(email), -length('.id.taka.invalid')) = '.id.taka.invalid'
    THEN substr(email, 1, length(email) - length('.id.taka.invalid'))
    ELSE email
  END)
);
