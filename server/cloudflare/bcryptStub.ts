// Stands in for the native `bcrypt` module in the Worker bundle (wrangler.jsonc `alias`), which
// can't load there. With no `compare`, server/lib/password.ts reports a stored bcrypt hash as
// unsupported instead of crashing; new hashes use PBKDF2 (PASSWORD_HASH=pbkdf2).
export default {};
