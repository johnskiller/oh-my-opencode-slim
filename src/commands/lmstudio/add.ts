/**
 * `/lmstudio add <key> [short-name]` — add a single model to
 * `provider.lm-studio.models`.
 *
 * Fetches the model info by key from the LM Studio API, builds a compact
 * config entry, and merges it into the existing config (other models are
 * preserved). When a short name is given, the entry is stored under the
 * short name (selector) with `id` retaining the original key.
 */

import type { PluginInput } from '@opencode-ai/plugin';
import { createInternalAgentTextPart } from '../../utils';
import {
  ensureLmStudioProvider,
  fetchLmStudioModels,
  readLmStudioModels,
  readOpencodeConfig,
  resolveBaseURL,
  writeOpencodeConfig,
} from './client';
import { mapSingleModel } from './mapper';

export async function runAdd(
  ctx: PluginInput,
  args: string,
  output: { parts: Array<{ type: string; text?: string }> },
): Promise<void> {
  const tokens = args.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) {
    output.parts.push(
      createInternalAgentTextPart(
        [
          'Usage: `/lmstudio add <key> [short-name]`',
          '',
          'Fetches a model from LM Studio by its key and adds it to the config.',
          'A short name renames the model in the selector while keeping the',
          'original key for API requests.',
        ].join('\n'),
      ),
    );
    return;
  }

  const key = tokens[0];
  const shortName = tokens[1];

  if (tokens.length > 2) {
    output.parts.push(
      createInternalAgentTextPart(
        'Too many arguments. Usage: `/lmstudio add <key> [short-name]`',
      ),
    );
    return;
  }

  const cfg = await readOpencodeConfig(ctx);
  const baseURL = resolveBaseURL(cfg);
  const raw = await fetchLmStudioModels(baseURL);

  if (!raw) {
    output.parts.push(
      createInternalAgentTextPart(
        `LM Studio is unavailable. Tried: ${baseURL}`,
      ),
    );
    return;
  }

  const model = raw.models.find((m) => m.key === key);
  if (!model) {
    const llmKeys = raw.models
      .filter((m) => m.type !== 'embedding')
      .map((m) => m.key);
    output.parts.push(
      createInternalAgentTextPart(
        [
          `Model "${key}" not found in LM Studio.`,
          '',
          'Available chat models:',
          ...llmKeys.map((k) => `  ${k}`),
        ].join('\n'),
      ),
    );
    return;
  }

  if (model.type === 'embedding') {
    output.parts.push(
      createInternalAgentTextPart(
        `Model "${key}" is an embedding model and cannot be added as a chat model.`,
      ),
    );
    return;
  }

  const selectorId = shortName ?? key;
  const modelEntry = mapSingleModel(model, selectorId);

  // Merge into existing models (preserve others; overwrite this selector).
  const models = readLmStudioModels(cfg);
  models[selectorId] = modelEntry as unknown as Record<string, unknown>;

  const entry = ensureLmStudioProvider(cfg, baseURL);
  entry.models = models as unknown as Record<string, unknown>;
  await writeOpencodeConfig(ctx, cfg);

  const aliasNote =
    shortName && shortName !== key ? `\nAlias: ${shortName} → ${key} (id)` : '';
  output.parts.push(
    createInternalAgentTextPart(
      [
        `Added "${selectorId}" to provider.lm-studio.models.`,
        `  name: ${model.display_name}`,
        `  context: ${model.max_context_length}`,
        `  loaded: ${model.loaded_instances.length > 0}`,
        aliasNote,
        '',
        'Config file updated. Restart OpenCode to apply changes.',
      ]
        .filter((l) => l.length > 0)
        .join('\n'),
    ),
  );
}
