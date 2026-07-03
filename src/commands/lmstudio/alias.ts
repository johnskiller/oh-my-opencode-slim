/**
 * `/lmstudio alias <key> <short-name>` — set or change a model's short name.
 *
 * Reads `provider.lm-studio.models`, finds the model whose object key OR
 * `id` field matches `<key>`, then renames its selector to `<short-name>`:
 * the entry is re-keyed under the short name, and `id` is set to the
 * original model key (so API requests use the right model).
 */

import type { PluginInput } from '@opencode-ai/plugin';
import { createInternalAgentTextPart } from '../../utils';
import {
  ensureLmStudioProvider,
  readLmStudioModels,
  readOpencodeConfig,
  resolveBaseURL,
  writeOpencodeConfig,
} from './client';

export async function runAlias(
  ctx: PluginInput,
  args: string,
  output: { parts: Array<{ type: string; text?: string }> },
): Promise<void> {
  const tokens = args.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length < 2) {
    output.parts.push(
      createInternalAgentTextPart(
        [
          'Usage: `/lmstudio alias <key> <short-name>`',
          '',
          'Renames a configured model in the selector. The original model key',
          'is kept as `id` so API requests are unaffected.',
          '',
          '<key> can be the current selector (object key) or the original model',
          'key (id field).',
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
        'Too many arguments. Usage: `/lmstudio alias <key> <short-name>`',
      ),
    );
    return;
  }

  const cfg = await readOpencodeConfig(ctx);
  const baseURL = resolveBaseURL(cfg);
  const models = readLmStudioModels(cfg);

  // Find the entry: match by object key first, then by id field.
  let currentKey: string | undefined;
  let originalId: string | undefined;
  for (const [selector, entry] of Object.entries(models)) {
    if (selector === key) {
      currentKey = selector;
      originalId = (entry.id as string | undefined) ?? selector;
      break;
    }
    const id = entry.id as string | undefined;
    if (typeof id === 'string' && id === key) {
      currentKey = selector;
      originalId = id;
      break;
    }
  }

  if (!currentKey) {
    output.parts.push(
      createInternalAgentTextPart(
        [
          `No configured model matched "${key}".`,
          '',
          'Configured models:',
          ...Object.keys(models).map((k) => `  ${k}`),
          '',
          'Use `/lmstudio list` to see current models, or `/lmstudio add` first.',
        ].join('\n'),
      ),
    );
    return;
  }

  if (currentKey === shortName) {
    output.parts.push(
      createInternalAgentTextPart(
        `The model is already named "${shortName}". Nothing to change.`,
      ),
    );
    return;
  }

  // Re-key the entry under the short name.
  // Set id to the original model key (if not already set).
  const entry = models[currentKey];
  if (!entry.id) {
    entry.id = originalId;
  }
  delete models[currentKey];
  models[shortName] = entry;

  const entry2 = ensureLmStudioProvider(cfg, baseURL);
  entry2.models = models as unknown as Record<string, unknown>;
  await writeOpencodeConfig(ctx, cfg);

  output.parts.push(
    createInternalAgentTextPart(
      [
        `Renamed "${currentKey}" → "${shortName}".`,
        `  id (API key): ${originalId}`,
        '',
        'Config file updated. Restart OpenCode to apply changes.',
      ].join('\n'),
    ),
  );
}
