const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const AES_GCM_IV_LENGTH = 12;

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64.trim());
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

async function importEncryptionKey(base64Key: string): Promise<CryptoKey> {
  const rawKey = base64ToBytes(base64Key);
  if (rawKey.byteLength !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key (AES-256-GCM).");
  }
  return crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * Encrypts a secret string (e.g., OAuth token) using AES-256-GCM.
 * Returns `<base64(iv)>.<base64(ciphertext)>`.
 */
export async function encryptSecret(plaintext: string, base64Key: string): Promise<string> {
  const key = await importEncryptionKey(base64Key);
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_LENGTH));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    ENCODER.encode(plaintext),
  );
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ciphertext))}`;
}

/**
 * Decrypts a value previously produced by `encryptSecret`.
 */
export async function decryptSecret(payload: string, base64Key: string): Promise<string> {
  const parts = payload.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error("Malformed encrypted token payload.");
  }
  const key = await importEncryptionKey(base64Key);
  const iv = base64ToBytes(parts[0]);
  const ciphertext = base64ToBytes(parts[1]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return DECODER.decode(plaintext);
}

/**
 * Generates a URL-safe cryptographically random token for OAuth CSRF state.
 */
export function generateRandomState(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Constant-time string comparison using fixed-size SHA-256 digests so neither
 * value contents nor length leak via timing differences.
 */
export async function timingSafeEqualStrings(provided: string, expected: string): Promise<boolean> {
  if (!expected) {
    return false;
  }
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", ENCODER.encode(provided)),
    crypto.subtle.digest("SHA-256", ENCODER.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}
