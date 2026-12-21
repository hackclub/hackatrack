import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const NONCE_BYTES = 12;
export const ENCRYPTION_KEY_BYTES = 32;

/**
 * Encrypts a Stripe key for storage with AES-256-GCM. The project ID is bound in as
 * associated data, so a stored value copied to another project's row does not decrypt.
 */
export function encryptKey(secret: Buffer, projectId: string, plaintext: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  cipher.setAAD(Buffer.from(projectId));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, nonce, body, cipher.getAuthTag()]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Throws when the value was altered, belongs to another project, or was made with another secret. */
export function decryptKey(secret: Buffer, projectId: string, stored: string): string {
  const [version, nonce, body, tag] = stored.split(".");
  if (version !== VERSION || !nonce || !body || !tag) {
    throw new Error("stored Stripe key is not in a known format");
  }
  const decipher = createDecipheriv("aes-256-gcm", secret, Buffer.from(nonce, "base64url"));
  decipher.setAAD(Buffer.from(projectId));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(body, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
