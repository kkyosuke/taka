// Better Auth requires a unique email. ID accounts have no mailbox and stay
// unverified, so they cannot receive notifications or become operators.
const suffix = "@id.taka.invalid";

export function loginAddress(raw: string) {
  const id = raw.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/.test(id)) return;
  return id.toLowerCase() + suffix;
}

export function loginId(email: string) {
  const address = email.trim().toLowerCase();
  if (address.endsWith(suffix)) return address.slice(0, -suffix.length);
}
