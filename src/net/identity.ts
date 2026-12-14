// Identita hráče (plán 01, §4.5): POST /hello vrátí id a token = HMAC-SHA256
// id klíčem serveru. Žádné účty, e-maily ani hesla; token jen dokládá, že id
// vydal tenhle server (výsledky v D1 nejde zapsat pod cizí nebo vymyšlené id).
// Čisté: WebCrypto je v prohlížeči, ve Workeru i v Node (testy).

const enc = new TextEncoder();

/** id hráče: UUID z crypto.randomUUID() */
export const PID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const b64u = (b: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function unb64u(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

export function hmacKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signId(key: CryptoKey, pid: string): Promise<string> {
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(pid)));
}

/** Token patří k id (porovnání v konstantním čase dělá WebCrypto) */
export async function verifyId(key: CryptoKey, pid: string, tok: string): Promise<boolean> {
  if (!PID_RE.test(pid)) return false;
  const sig = unb64u(tok);
  return !!sig && crypto.subtle.verify('HMAC', key, sig, enc.encode(pid));
}
