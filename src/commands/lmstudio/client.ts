/**
 * LM Studio REST API client + OpenCode config access helpers.
 *
 * The LM Studio native model listing endpoint is `/api/v1/models` (distinct
 * from the OpenAI-compatible `/v1/models`). The provider's `options.baseURL`
 * usually points at the OpenAI-compatible base (e.g.
 * `http://127.0.0.1:1234/v1`), so we strip the `/v1` suffix and append
 * `/api/v1/models`.
 *
 * This module also exposes thin helpers to read/write the OpenCode project
 * config so the `/lmstudio` subcommands can inspect and mutate
 * `provider.lm-studio.models`. Config writes go directly to the config file
 * on disk (NOT via `client.config.update()`, which would trigger instance
 * disposal and abort the running command).
 */

import type { PluginInput } from '@opencode-ai/plugin';
import { stripJsonComments } from '../../cli/config-io';

/** Default LM Studio OpenAI-compatible base URL. */
export const DEFAULT_LMSTUDIO_BASE_URL = 'http://127.0.0.1:1234/v1';

/** Provider id used in `opencode.jsonc` `provider.<id>`. */
export const LM_STUDIO_PROVIDER_ID = 'lm-studio';

/** npm package for OpenAI-compatible providers. */
export const LM_STUDIO_NPM = '@ai-sdk/openai-compatible';

export interface LmStudioModel {
  key: string;
  display_name: string;
  /** `"llm"` | `"embedding"` | ... */
  type: string;
  architecture?: string;
  format?: string;
  max_context_length: number;
  quantization?: { name?: string; bits_per_weight?: number };
  size_bytes?: number;
  params_string?: string;
  capabilities?: {
    vision?: boolean;
    trained_for_tool_use?: boolean;
  };
  loaded_instances: Array<{
    id: string;
    config?: Record<string, unknown>;
  }>;
}

export interface LmStudioResponse {
  models: LmStudioModel[];
}

/**
 * Build the native LM Studio `/api/v1/models` URL from a provider baseURL.
 * Strips a trailing `/v1` (and any trailing slashes) before appending.
 */
export function resolveApiUrl(baseURL: string): string {
  return `${baseURL.replace(/\/v1\/?$/, '').replace(/\/+$/, '')}/api/v1/models`;
}

/**
 * Resolve the LM Studio provider's OpenAI-compatible baseURL from the
 * OpenCode config. Falls back to the default when the provider or its
 * `options.baseURL` is not configured.
 */
export function resolveBaseURL(cfg: Record<string, unknown>): string {
  const provider = cfg.provider as
    | Record<string, { options?: { baseURL?: unknown } }>
    | undefined;
  const entry = provider?.[LM_STUDIO_PROVIDER_ID];
  const baseURL = entry?.options?.baseURL;
  return typeof baseURL === 'string' && baseURL.length > 0
    ? baseURL
    : DEFAULT_LMSTUDIO_BASE_URL;
}

/**
 * Fetch all models from the LM Studio native API.
 * Returns `null` when LM Studio is unavailable (offline, timeout, non-JSON
 * response) so callers can degrade gracefully.
 */
export async function fetchLmStudioModels(
  baseURL: string,
  signal?: AbortSignal,
): Promise<LmStudioResponse | null> {
  try {
    const apiUrl = resolveApiUrl(baseURL);
    const res = await fetch(apiUrl, {
      signal: signal ?? AbortSignal.timeout(4000),
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      return null;
    }

    const json = (await res.json()) as LmStudioResponse;
    if (!json || !Array.isArray(json.models)) {
      return null;
    }
    return json;
  } catch {
    // Offline / connection refused / timeout / abort — treat as unavailable.
    return null;
  }
}

/** Shape of a `provider.lm-studio` config entry we manipulate. */
export interface LmStudioProviderEntry {
  npm?: string;
  name?: string;
  api?: string;
  options?: { baseURL?: string; [key: string]: unknown };
  models?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Read the current OpenCode project config.
 * Returns an empty object when the config cannot be read.
 */
export async function readOpencodeConfig(
  ctx: PluginInput,
): Promise<Record<string, unknown>> {
  const result = await ctx.client.config.get({
    query: { directory: ctx.directory },
  });
  const data = (result as { data?: unknown }).data;
  return (data as Record<string, unknown> | undefined) ?? {};
}

/**
 * Write the OpenCode config directly to the config file on disk.
 *
 * CRITICAL: We must NOT use `ctx.client.config.update()` from within a
 * `command.execute.before` hook. That call triggers
 * `markInstanceForDisposal` → `store.dispose()`, which tears down the
 * instance while the agent is still processing the command output —
 * causing an "Aborted" error and UI freeze.
 *
 * Instead, we write directly to the config file. The change takes effect
 * on next instance load (restart or session switch). This is safe because
 * `readOpencodeConfig()` already read the current config via the API, so
 * we have the full picture; we only mutate `provider.lm-studio.models`
 * and write it back.
 */
export async function writeOpencodeConfig(
  ctx: PluginInput,
  cfg: Record<string, unknown>,
): Promise<void> {
  const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
  const path = await import('node:path');

  // Resolve config file path: check project dir first, then global config.
  const projectConfig = path.join(ctx.directory, 'opencode.jsonc');
  const globalConfig = path.join(
    process.env.HOME ?? '~',
    '.config',
    'opencode',
    'opencode.jsonc',
  );

  const targetPath = existsSync(projectConfig) ? projectConfig : globalConfig;

  // Read and parse the existing config file (JSONC → JSON).
  const raw = readFileSync(targetPath, 'utf-8');
  const stripped = stripJsonComments(raw);
  const existing = JSON.parse(stripped) as Record<string, unknown>;

  // Only update the provider.lm-studio.models section.
  if (!existing.provider) existing.provider = {};
  const provider = existing.provider as Record<string, unknown>;
  if (!provider['lm-studio']) provider['lm-studio'] = {};
  const lmStudio = provider['lm-studio'] as Record<string, unknown>;
  const lmStudioConfig = cfg.provider as Record<string, unknown> | undefined;
  const lmStudioEntry = lmStudioConfig?.['lm-studio'] as
    | { models?: unknown }
    | undefined;
  if (lmStudioEntry?.models) {
    lmStudio.models = lmStudioEntry.models;
  }

  writeFileSync(targetPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf-8');
}

/**
 * Get or create the `provider.lm-studio` entry on a config object.
 * The entry is created in place with sensible defaults when missing so
 * callers can safely set `models` on it.
 */
export function ensureLmStudioProvider(
  cfg: Record<string, unknown>,
  baseURL: string,
): LmStudioProviderEntry {
  if (typeof cfg.provider !== 'object' || cfg.provider === null) {
    cfg.provider = {};
  }
  const provider = cfg.provider as Record<string, LmStudioProviderEntry>;
  if (!provider[LM_STUDIO_PROVIDER_ID]) {
    provider[LM_STUDIO_PROVIDER_ID] = {
      npm: LM_STUDIO_NPM,
      name: 'LM Studio',
      options: { baseURL },
      models: {},
    };
  }
  const entry = provider[LM_STUDIO_PROVIDER_ID];
  if (!entry.options || typeof entry.options !== 'object') {
    entry.options = { baseURL };
  } else if (
    typeof entry.options.baseURL !== 'string' ||
    entry.options.baseURL.length === 0
  ) {
    entry.options.baseURL = baseURL;
  }
  if (!entry.models || typeof entry.models !== 'object') {
    entry.models = {};
  }
  return entry;
}

/**
 * Read the existing `provider.lm-studio.models` map (as raw records) from
 * the config. Returns an empty object when absent.
 */
export function readLmStudioModels(
  cfg: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const provider = cfg.provider as
    | Record<string, LmStudioProviderEntry>
    | undefined;
  const models = provider?.[LM_STUDIO_PROVIDER_ID]?.models;
  if (!models || typeof models !== 'object') return {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(models)) {
    if (value && typeof value === 'object') {
      out[key] = value as Record<string, unknown>;
    }
  }
  return out;
}
