// Public key that signs the production branch's manifest.json (Ed25519, PEM). Written by
// `node scripts/publish.mjs keygen`; the private key stays on the publisher's computer, outside the repository.
// While it is null this Memi accepts no online update.
export const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAxR7gzbumkc3u8hch/B90tjmYeJMQgzcQeezJ3NwK/XY=
-----END PUBLIC KEY-----
`;
