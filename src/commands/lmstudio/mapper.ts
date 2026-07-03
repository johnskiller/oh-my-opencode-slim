/**
 * Map LM Studio API models → OpenCode compact config model records.
 *
 * The records are written to `provider.lm-studio.models` in the compact
 * config-file format (not the runtime ModelV2 shape). This matches what
 * users would manually write in opencode.jsonc:
 *
 *   "model-key": {
 *     "name": "Display Name",
 *     "attachment": true,          // when vision-capable
 *     "modalities": { "input": ["text", "image"] },
 *     "limit": { "context": 1048576, "output": 0 },
 *     "cost": { "input": 0, "output": 0 }
 *   }
 *
 * For aliases, the object key is the short name and an `id` field holds
 * the original model key sent to the LM Studio API:
 *
 *   "short-name": {
 *     "name": "Display Name",
 *     "id": "original/huggingface-key"
 *   }
 */

import {
  LM_STUDIO_NPM,
  LM_STUDIO_PROVIDER_ID,
  type LmStudioModel,
} from './client';

/** Discovery-time filtering/aliasing configuration. */
export interface DiscoveryConfig {
  /** short name → original model key */
  aliases?: Record<string, string>;
  /** model keys to exclude */
  blacklist?: string[];
  /** when non-empty, only these model keys are included */
  whitelist?: string[];
}

/** npm package used for LM Studio models. */
export const LM_STUDIO_API_NPM = LM_STUDIO_NPM;

/** Provider id stamped onto every mapped model. */
export const PROVIDER_ID = LM_STUDIO_PROVIDER_ID;

/**
 * Compact config model entry — matches what users write in opencode.jsonc.
 */
export interface CompactModelEntry {
  /** Display name shown in the model selector. */
  name: string;
  /** Original API model key (only set when aliased). */
  id?: string;
  /** Image attachment support. */
  attachment?: boolean;
  /** Input/output modalities. */
  modalities?: { input?: string[]; output?: string[] };
  /** Context/output limits. */
  limit?: { context?: number; output?: number };
  /** Cost rates. */
  cost?: { input?: number; output?: number };
  /** Tool call support. */
  tool_call?: boolean;
}

/**
 * Build a single compact config model entry from a raw LM Studio model.
 *
 * @param model     Raw LM Studio model entry.
 * @param selectorId  The id shown in the model selector. Defaults to the
 *   original `model.key`. When aliased, pass the short name.
 */
export function mapSingleModel(
  model: LmStudioModel,
  selectorId: string = model.key,
): CompactModelEntry {
  const vision = model.capabilities?.vision ?? false;
  const toolcall = model.capabilities?.trained_for_tool_use ?? false;

  const entry: CompactModelEntry = {
    name: model.display_name,
  };

  // Only set id when aliased (selector differs from original key)
  if (selectorId !== model.key) {
    entry.id = model.key;
  }

  if (vision) {
    entry.attachment = true;
    entry.modalities = { input: ['text', 'image'] };
  }

  if (toolcall) {
    entry.tool_call = true;
  }

  if (model.max_context_length && model.max_context_length > 0) {
    entry.limit = { context: model.max_context_length, output: 0 };
  }

  entry.cost = { input: 0, output: 0 };

  return entry;
}

/**
 * Map a full LM Studio API response into a `Record<string, CompactModelEntry>`.
 *
 * - Embedding models (`type === "embedding"`) are skipped.
 * - `blacklist` keys are excluded.
 * - When `whitelist` is non-empty, only those keys are included.
 * - When an alias maps `short → key`, the entry is stored under the short
 *   name (selector), with `id` retaining the original key.
 */
export function mapToModelV2(
  models: LmStudioModel[],
  config?: DiscoveryConfig,
): Record<string, CompactModelEntry> {
  const aliases = config?.aliases ?? {};
  const blacklist = new Set(config?.blacklist ?? []);
  const whitelist = config?.whitelist;

  // Reverse lookup: original key → short name (first alias wins).
  const keyToAlias: Record<string, string> = {};
  for (const [short, original] of Object.entries(aliases)) {
    if (!(original in keyToAlias)) {
      keyToAlias[original] = short;
    }
  }

  const result: Record<string, CompactModelEntry> = {};

  for (const model of models) {
    if (model.type === 'embedding') continue;
    if (blacklist.has(model.key)) continue;
    if (whitelist && whitelist.length > 0 && !whitelist.includes(model.key)) {
      continue;
    }

    const selectorId = keyToAlias[model.key] ?? model.key;
    result[selectorId] = mapSingleModel(model, selectorId);
  }

  return result;
}

/**
 * Build an aliases map (short → original) from an existing
 * `provider.lm-studio.models` config block. Used by `/lmstudio sync` to
 * preserve aliases the user already configured via `/lmstudio alias` or
 * `/lmstudio add <key> <short-name>`.
 *
 * An entry is considered aliased when its `id` field differs from its object
 * key (i.e. the selector was renamed away from the original model key).
 */
export function aliasesFromConfigModels(
  models: Record<string, Record<string, unknown>>,
): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const [selector, entry] of Object.entries(models)) {
    const id = entry.id as string | undefined;
    if (typeof id === 'string' && id !== selector) {
      // short name (selector) → original key (id)
      if (!(selector in aliases)) {
        aliases[selector] = id;
      }
    }
  }
  return aliases;
}
