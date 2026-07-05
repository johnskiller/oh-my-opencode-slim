/**
 * `/lmstudio list` — list configured LM Studio models.
 *
 * Modes:
 * - (default)  Read `provider.lm-studio.models` from config and list them.
 *              Shows the short name (alias) when the selector differs from
 *              the original model key, otherwise the original key.
 * - `--all`     Fetch every model from the LM Studio API (with load status).
 * - `--available` Fetch models that are loaded in LM Studio but not yet
 *              configured.
 */

import type { PluginInput } from '@opencode-ai/plugin';
import { createInternalAgentTextPart } from '../../utils';
import {
  fetchLmStudioModels,
  readLmStudioModels,
  readOpencodeConfig,
  resolveBaseURL,
} from './client';

export async function runList(
  ctx: PluginInput,
  args: string,
  output: { parts: Array<{ type: string; text?: string }> },
): Promise<void> {
  const flags = args.split(/\s+/).filter((f) => f.length > 0);
  const all = flags.includes('--all');
  const available = flags.includes('--available');

  if (all || available) {
    await listFromApi(ctx, available, output);
    return;
  }

  await listFromConfig(ctx, output);
}

async function listFromConfig(
  ctx: PluginInput,
  output: { parts: Array<{ type: string; text?: string }> },
): Promise<void> {
  const cfg = await readOpencodeConfig(ctx);
  const models = readLmStudioModels(cfg);
  const keys = Object.keys(models);

  if (keys.length === 0) {
    output.parts.push(
      createInternalAgentTextPart(
        [
          'No models configured under provider.lm-studio.models.',
          '',
          'Run `/lmstudio sync` to import models from LM Studio, or',
          '`/lmstudio add <key> [short-name]` to add a single model.',
        ].join('\n'),
      ),
    );
    return;
  }

  const lines: string[] = [`Configured LM Studio models (${keys.length}):`, ''];
  for (const selector of keys) {
    const entry = models[selector];
    const id = entry.id as string | undefined;
    const name = typeof entry.name === 'string' ? entry.name : '';

    if (typeof id === 'string' && id !== selector) {
      lines.push(`  ${selector} → ${id}  (${name})`);
    } else {
      lines.push(`  ${selector}  (${name})`);
    }
  }
  lines.push(
    '',
    'Usage: /lmstudio list --all | /lmstudio add <key> | /lmstudio alias <key> <short-name>',
  );

  output.parts.push(createInternalAgentTextPart(lines.join('\n')));
}

async function listFromApi(
  ctx: PluginInput,
  availableOnly: boolean,
  output: { parts: Array<{ type: string; text?: string }> },
): Promise<void> {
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

  const configured = new Set<string>();
  if (availableOnly) {
    const models = readLmStudioModels(cfg);
    for (const [selector, entry] of Object.entries(models)) {
      configured.add(selector);
      const id = entry.id as string | undefined;
      if (typeof id === 'string') configured.add(id);
    }
  }

  const llmModels = raw.models.filter((m) => m.type !== 'embedding');
  const rows: string[] = [];
  for (const model of llmModels) {
    const loaded = model.loaded_instances.length > 0;
    if (availableOnly && !loaded) continue;
    if (availableOnly && configured.has(model.key)) continue;

    const tag = loaded ? '[loaded]' : '[not loaded]';
    const arch = model.architecture ? ` ${model.architecture}` : '';
    const params = model.params_string ? ` ${model.params_string}` : '';
    rows.push(`  ${tag} ${model.key}${arch}${params}  (${model.display_name})`);
  }

  const title = availableOnly
    ? 'LM Studio models loaded but not configured'
    : 'All LM Studio models';
  const lines: string[] = [`${title} (${rows.length}):`, ''];
  if (rows.length === 0) {
    lines.push(
      availableOnly
        ? 'None. Every loaded model is already configured.'
        : 'No chat models found.',
    );
  } else {
    lines.push(...rows);
  }
  const skipped = raw.models.length - llmModels.length;
  if (skipped > 0) lines.push('', `(${skipped} embedding model(s) skipped)`);

  output.parts.push(createInternalAgentTextPart(lines.join('\n')));
}
