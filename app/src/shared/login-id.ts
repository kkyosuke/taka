// Better Auth requires a unique email. Password accounts have no verified
// mailbox. Keep even email-shaped login IDs inside the reserved namespace.
const suffix = "@id.taka.invalid";
const emailSuffix = ".id.taka.invalid";

export function emailAddress(raw: string) {
  const address = raw.trim().toLowerCase();
  if (address.length > 254 || loginId(address) !== undefined) return;
  if (!/^(?:[a-z0-9_'+-]+\.)*[a-z0-9_'+-]*[a-z0-9_+-]@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(address))
    return;
  if (address.split("@")[0].length > 64) return;
  return address;
}

export function loginAddress(raw: string) {
  const id = raw.trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9_-]{2,63}$/.test(id)) return id + suffix;
  const email = emailAddress(id);
  if (email && email.length + emailSuffix.length <= 254)
    return email + emailSuffix;
}

export function loginId(email: string) {
  const address = email.trim().toLowerCase();
  if (address.endsWith(suffix)) return address.slice(0, -suffix.length);
  if (address.endsWith(emailSuffix)) return address.slice(0, -emailSuffix.length);
}
