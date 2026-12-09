import { jwtVerify, type JWTVerifyGetKey } from 'jose';

export type AuthOptions = {
  issuer: string; // who issued the token (the login provider)
  audience: string; // who the token is for (our API)
  keys: JWTVerifyGetKey; // public keys to check the signature
};

// Reads "Authorization: Bearer <token>" and checks the token's signature,
// issuer, audience and expiry. Returns the user id from the token, or null.
export async function verifyBearer(
  header: string | undefined,
  options: AuthOptions,
): Promise<string | null> {
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length);

  try {
    const { payload } = await jwtVerify(token, options.keys, {
      issuer: options.issuer,
      audience: options.audience,
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}