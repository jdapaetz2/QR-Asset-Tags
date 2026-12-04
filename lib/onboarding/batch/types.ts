/**
 * Engineering Phase E4B: shared types of the onboarding batch (lib/onboarding/batch). See
 * docs/phase-e/ONBOARDING_BATCH.md for the model.
 */

export type ReviewState = "READY" | "READY_WITH_WARNINGS" | "CUSTOMER_INPUT_REQUIRED" | "MULEMARK_REVIEW";

/** Worst state wins (the contract's order). */
export const STATE_ORDER: readonly ReviewState[] = ["READY", "READY_WITH_WARNINGS", "MULEMARK_REVIEW", "CUSTOMER_INPUT_REQUIRED"];

export function worstState(states: Iterable<ReviewState>): ReviewState {
  let worst: ReviewState = "READY";
  for (const s of states) if (STATE_ORDER.indexOf(s) > STATE_ORDER.indexOf(worst)) worst = s;
  return worst;
}

export type Who = "customer" | "mulemark" | "operator";

/** A blocker stops what it is about: a row (that machine), a model group (its machines' state), or the organization. */
export type Level = "row" | "model" | "organization";

export type Reason = {
  level: Level;
  /** Stable machine-readable code, e.g. "code-near-match", "plan-coverage-short". */
  code: string;
  severity: "blocker" | "warning";
  who: Who | null;
  message: string;
  /** The action that clears it, in plain words. */
  action?: string;
  /** Where it comes from: the customer's list, the setup workbook, a file. */
  ref?: { sheet?: string; row?: number; field?: string; file?: string };
};

export type TagIntent = { kind: "new" } | { kind: "reuse"; code: string } | { kind: "none" };

export type PlannedAsset = {
  item_key: string;
  code: string;
  code_key: string;
  model_key: string | null;
  /** create: ensure this batch's draft exists (deterministic id); adopt: an existing machine the operator adopted. */
  action: "create" | "adopt" | "conflict" | "skip";
  target_id: string;
  values: Record<string, string | number | null>;
  page: { item_key: string; target_id: string; template_key: string; values: Record<string, string | boolean | null> } | null;
  cover: { item_key: string; package_path: string; sha256: string; bytes: number } | null;
  tag: TagIntent;
  /** Approved field updates for an asset this batch created earlier (`--update=<code>.<field>`). */
  updates: Record<string, string | number | null>;
  review_state: ReviewState;
  reasons: Reason[];
  source_ref: { list_row?: number; list_sheet?: string; workbook_row?: number };
};

export type ManualPlan =
  | {
      kind: "hosted";
      entry: Record<string, unknown>;
      ingest_key: string;
      package_path: string;
      sha256: string;
      bytes: number;
      content_type: string;
      visibility: "public" | "private";
    }
  | { kind: "link"; entry: Record<string, unknown>; ingest_key: string; url: string; visibility: "public" }
  | { kind: "none" };

export type PlannedModel = {
  item_key: string;
  model_key: string;
  make: string | null;
  model: string | null;
  configuration: string | null;
  asset_codes: string[];
  manual: ManualPlan;
  review_state: ReviewState;
  reasons: Reason[];
};

export type PlannedDocument = {
  item_key: string;
  target_id: string;
  asset_item_key: string;
  asset_id: string;
  model_key: string;
  title: string;
  document_type: "manual";
  visibility: "public" | "private";
};

export const PLAN_SCHEMA = "mulemark-onboarding-plan/1.0";

export type BatchPlan = {
  schema: typeof PLAN_SCHEMA;
  target: "local" | "staging" | "production";
  organization: { id: string; slug: string; name: string };
  intake_ref: string;
  package_sha256: string;
  commit: string | null;
  policy: { forceDraft: true; chunkSize: number };
  assets: PlannedAsset[];
  models: PlannedModel[];
  documents: PlannedDocument[];
  tags: { requested: number; limit: number | null; covered: number; remaining: number | null; shortfall: number };
  new_categories: string[];
  organization_reasons: Reason[];
  review_state: ReviewState;
  counts: Record<string, number>;
};
