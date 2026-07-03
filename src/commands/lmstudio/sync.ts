/**
 * `/lmstudio sync` — re-fetch all models from the LM Studio API and write
 * the complete model table to `provider.lm-studio.models`.
 *
 * Semantics (per design doc):
 * - Store ONLY models listed in the API response (full replace).
 * - Do not merge in config's pre-existing models; the result is exactly the
 *   API model set.
 * - Aliases the user already configured (via `/lmstudio alias` or
 *   `/lmstudio add <key> <short-name>`) are preserved: if an existing config
 *   entry's `api.id` matches an API model key, its selector short name is
 *   kept ("migration strategy: if key exists, use short name").
 * - Discovery aliases/blacklist/whitelist from the plugin config are applied.
 * - Embedding models are skipped.
 */

import type { PluginInput } from '@opencode-ai/plugin';
import type { ProviderModelDiscoveryEntry } from '../../config';
import { createInternalAgentTextPart } from '../../utils';
import {
  ensureLmStudioProvider,
  fetchLmStudioModels,
  readLmStudioModels,
  readOpencodeConfig,
  resolveBaseURL,
  writeOpencodeConfig,
} from './client';
import { aliasesFromConfigModels, mapToModelV2 } from './mapper';

export async function runSync(
  ctx: PluginInput,
  discovery: ProviderModelDiscoveryEntry | undefined,
  output: { parts: Array<{ type: string; text?: string }> },
): Promise<void> {
  const cfg = await readOpencodeConfig(ctx);
  const baseURL = resolveBaseURL(cfg);

  const raw = await fetchLmStudioModels(baseURL);
  if (!raw) {
    output.parts.push(
      createInternalAgentTextPart(
        [
          'LM Studio is unavailable.',
          '',
          `Tried: ${baseURL}`,
          'Make sure LM Studio is running and the server is started.',
          'Configure the base URL under provider.lm-studio.options.baseURL in opencode.jsonc.',
        ].join('\n'),
      ),
    );
    return;
  }

  const llmModels = raw.models.filter((m) => m.type !== 'embedding');
  if (llmModels.length === 0) {
    output.parts.push(
      createInternalAgentTextPart(
        'No chat (llm) models found in LM Studio. Embedding models are skipped.',
      ),
    );
    return;
  }

  // Preserve aliases already present in the config (short → original key),
  // then layer discovery aliases on top (discovery wins on conflict).
  const existingModels = readLmStudioModels(cfg);
  const preservedAliases = aliasesFromConfigModels(existingModels);
  const mergedAliases: Record<string, string> = {
    ...preservedAliases,
    ...(discovery?.aliases ?? {}),
  };

  const newModels = mapToModelV2(llmModels, {
    aliases: mergedAliases,
    blacklist: discovery?.blacklist,
    whitelist: discovery?.whitelist,
  });

  // Diff report against the previously configured models.
  const newKeys = new Set(Object.keys(newModels));
  const oldKeys = new Set(Object.keys(existingModels));
  const added: string[] = [];
  const removed: string[] = [];
  const kept: string[] = [];
  for (const k of newKeys) {
    if (!oldKeys.has(k)) added.push(k);
    else kept.push(k);
  }
  for (const k of oldKeys) {
    if (!newKeys.has(k)) removed.push(k);
  }

  // Write the full config back with the replaced models table.
  const entry = ensureLmStudioProvider(cfg, baseURL);
  entry.models = newModels as unknown as Record<string, unknown>;
  await writeOpencodeConfig(ctx, cfg);

  const lines: string[] = [
    `Synced ${Object.keys(newModels).length} model(s) from LM Studio → provider.lm-studio.models.`,
    '',
    `+ ${added.length} new | = ${kept.length} kept | - ${removed.length} removed`,
  ];
  if (added.length > 0) {
    lines.push('', 'Added:');
    for (const k of added) {
      lines.push(`  ${k} — ${newModels[k].name}`);
    }
  }
  if (removed.length > 0) {
    lines.push('', 'Removed (no longer in LM Studio):');
    for (const k of removed) lines.push(`  ${k}`);
  }
  const skipped = raw.models.length - llmModels.length;
  if (skipped > 0) {
    lines.push('', `(${skipped} embedding model(s) skipped)`);
  }
  lines.push('', 'Config file updated. Restart OpenCode to apply changes.');

  output.parts.push(createInternalAgentTextPart(lines.join('\n')));
}
