/**
 * Engineering Phase E4B: deterministic ids for an onboarding batch.
 *
 * A row the batch creates gets a UUIDv5 derived from the organization and the item's stable key (for a machine, the
 * shared code key). The same plan therefore always names the same ids: an approved plan is reproducible, a resume
 * after a crash finds the rows it already wrote, and nothing is ever created twice.
 */
import { createHash } from "node:crypto";

/** Fixed namespace for Mulemark onboarding ids (a random v4 value, never changed). */
export const ONBOARDING_NAMESPACE = "6c2f1d8e-4b0a-4e57-9c3d-0e4b5a7f9d21";

/** RFC 4122 version-5 UUID (SHA-1 of namespace + name). */
export function uuidV5(name: string, namespace: string = ONBOARDING_NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
  if (ns.length !== 16) throw new Error("namespace must be a UUID");
  const hash = createHash("sha1").update(ns).update(name, "utf8").digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const assetIdFor = (organizationId: string, codeKey: string) => uuidV5(`asset:${organizationId}:${codeKey}`);
export const pageIdFor = (organizationId: string, codeKey: string) => uuidV5(`page:${organizationId}:${codeKey}`);
export const documentIdFor = (organizationId: string, codeKey: string, modelKey: string) =>
  uuidV5(`document:${organizationId}:${codeKey}:${modelKey}`);
