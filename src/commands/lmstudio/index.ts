/**
 * `/lmstudio` command — manage LM Studio model discovery and aliases.
 *
 * Registered declaratively via the `config` hook
 * (`opencodeConfig.command.lm-studio`) and executed through the
 * `command.execute.before` hook, matching the pattern used by `/loop`,
 * `/reflect`, `/preset`, etc. Subcommands are passed as arguments:
 *
 *   /lmstudio                        — show help
 *   /lmstudio sync                   — import all models from LM Studio
 *   /lmstudio list [--all|--available]
 *   /lmstudio add <key> [short-name]
 *   /lmstudio alias <key> <short-name>
 *
 * Config writes go through `client.config.update()` which triggers
 * OpenCode's native hot-reload.
 */

import type { PluginInput } from '@opencode-ai/plugin';
import type { PluginConfig, ProviderModelDiscoveryEntry } from '../../config';
import { createInternalAgentTextPart } from '../../utils';
import { runAdd } from './add';
import { runAlias } from './alias';
import { runList } from './list';
import { runSync } from './sync';

const COMMAND_NAME = 'lmstudio';
const LM_STUDIO_PROVIDER_KEY = 'lm-studio';

export interface LmStudioCommand {
  registerCommand: (config: Record<string, unknown>) => void;
  handleCommandExecuteBefore: (
    input: { command: string; sessionID: string; arguments: string },
    output: { parts: Array<{ type: string; text?: string }> },
  ) => Promise<void>;
}

export function createLmStudioCommand(
  ctx: PluginInput,
  config: PluginConfig,
): LmStudioCommand {
  const discovery: ProviderModelDiscoveryEntry | undefined =
    config.providerModelDiscovery?.[LM_STUDIO_PROVIDER_KEY];

  return {
    registerCommand: (opencodeConfig) => {
      const commandConfig = opencodeConfig.command as
        | Record<string, unknown>
        | undefined;
      if (commandConfig?.[COMMAND_NAME]) return;
      if (!opencodeConfig.command) opencodeConfig.command = {};
      (opencodeConfig.command as Record<string, unknown>)[COMMAND_NAME] = {
        template: 'Manage LM Studio model discovery and aliases',
        description:
          'Sync, list, add, and alias LM Studio models. Subcommands: sync, list, add, alias.',
      };
    },

    handleCommandExecuteBefore: async (input, output) => {
      if (input.command !== COMMAND_NAME) return;

      output.parts.length = 0;

      const raw = input.arguments.trim();
      const firstSpace = raw.search(/\s/);
      const subcommand =
        firstSpace === -1 ? raw : raw.slice(0, firstSpace).toLowerCase();
      const subArgs = firstSpace === -1 ? '' : raw.slice(firstSpace + 1).trim();

      try {
        switch (subcommand) {
          case 'sync':
          case 's':
            await runSync(ctx, discovery, output);
            return;
          case 'list':
          case 'ls':
            await runList(ctx, subArgs, output);
            return;
          case 'add':
            await runAdd(ctx, subArgs, output);
            return;
          case 'alias':
            await runAlias(ctx, subArgs, output);
            return;
          case '':
          case 'help':
            output.parts.push(createInternalAgentTextPart(helpText()));
            return;
          default:
            output.parts.push(
              createInternalAgentTextPart(
                `Unknown subcommand "${subcommand}".\n\n${helpText()}`,
              ),
            );
            return;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        output.parts.push(
          createInternalAgentTextPart(
            `/lmstudio ${subcommand || 'sync'} failed: ${message}`,
          ),
        );
      }
    },
  };
}

function helpText(): string {
  return [
    '/lmstudio — manage LM Studio model discovery',
    '',
    'Subcommands:',
    '  /lmstudio sync                 Fetch all models from LM Studio and write them to config.',
    '  /lmstudio list [--all|--available]',
    '                                  List configured models, or all/available models in LM Studio.',
    '  /lmstudio add <key> [short-name]',
    '                                  Add a single model by key. Optional short name aliases it.',
    '  /lmstudio alias <key> <short-name>',
    '                                  Rename a configured model in the selector (keeps api.id).',
    '',
    'Models are written to provider.lm-studio.models. Restart OpenCode to apply.',
  ].join('\n');
}
