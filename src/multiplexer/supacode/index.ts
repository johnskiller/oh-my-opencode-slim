/**
 * Supacode multiplexer implementation
 *
 * Splits surfaces for sub-agent sessions in Supacode.
 *
 * Supacode is a terminal multiplexer (tabs → surfaces).
 * Surface IDs are UUIDs. The CLI outputs plain text;
 * `surface split` returns the new surface's UUID on stdout
 * (first line).
 *
 * Environment detection: Supacode injects `SUPACODE_SURFACE_ID`
 * and `SUPACODE_TAB_ID` into every surface it manages.
 */

import type { MultiplexerLayout } from '../../config/schema';
import { crossSpawn } from '../../utils/compat';
import { log } from '../../utils/logger';
import type { Multiplexer, PaneResult } from '../types';

type SupacodeDirection = 'v' | 'h';

export class SupacodeMultiplexer implements Multiplexer {
  readonly type = 'supacode' as const;

  private binaryPath: string | null = null;
  private hasChecked = false;
  private readonly parentSurfaceId = process.env.SUPACODE_SURFACE_ID
    ? stripAnsi(process.env.SUPACODE_SURFACE_ID)
    : undefined;
  private readonly tabId = process.env.SUPACODE_TAB_ID
    ? stripAnsi(process.env.SUPACODE_TAB_ID)
    : undefined;
  private readonly paneDirection: SupacodeDirection;
  private anchorSurfaceId: string | null = null;

  constructor(layout: MultiplexerLayout = 'main-vertical', mainPaneSize = 60) {
    // Supacode does not support exact main pane sizing like tmux.
    // Layout config is mapped to surface split direction.
    void mainPaneSize;
    this.paneDirection = getPaneDirection(layout);
  }

  async isAvailable(): Promise<boolean> {
    if (this.hasChecked) {
      return this.binaryPath !== null;
    }

    this.binaryPath = await this.findBinary();
    this.hasChecked = true;
    return this.binaryPath !== null;
  }

  isInsideSession(): boolean {
    return !!process.env.SUPACODE_SURFACE_ID;
  }

  async spawnPane(
    sessionId: string,
    description: string,
    serverUrl: string,
    directory: string,
  ): Promise<PaneResult> {
    void description;

    const supacode = await this.getBinary();
    if (!supacode) {
      log('[supacode] spawnPane: supacode binary not found');
      return { success: false };
    }

    if (!this.parentSurfaceId) {
      log('[supacode] spawnPane: SUPACODE_SURFACE_ID not set');
      return { success: false };
    }

    if (!this.tabId) {
      log('[supacode] spawnPane: SUPACODE_TAB_ID not set');
      return { success: false };
    }

    try {
      // Split surface and run opencode attach in one command.
      // First subagent splits from the parent surface in the configured
      // direction (e.g. right for main-vertical). Subsequent subagents
      // split from the first subagent's surface in the perpendicular
      // direction (e.g. down), stacking panes in a column.
      const opencodeCmd = buildOpencodeAttachCommand(
        sessionId,
        serverUrl,
        directory,
      );

      const isFirstChild = this.anchorSurfaceId === null;
      const splitSurfaceId = (
        isFirstChild ? this.parentSurfaceId : this.anchorSurfaceId
      ) as string;
      const direction: SupacodeDirection = isFirstChild
        ? this.paneDirection
        : this.paneDirection === 'h'
          ? 'v'
          : 'h';

      const splitArgs = [
        supacode,
        'surface',
        'split',
        '-t',
        this.tabId,
        '-s',
        splitSurfaceId,
        '-d',
        direction,
        '-i',
        opencodeCmd,
      ];

      log('[supacode] spawnPane: splitting surface', { args: splitArgs });

      const splitProc = crossSpawn(splitArgs, {
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const splitExitCode = await splitProc.exited;
      const splitStdout = await splitProc.stdout();
      const splitStderr = await splitProc.stderr();

      if (splitExitCode !== 0) {
        log('[supacode] spawnPane: split failed', {
          exitCode: splitExitCode,
          stderr: splitStderr.trim(),
        });
        return { success: false };
      }

      // Parse UUID from output (first non-empty line)
      const surfaceId = parseSurfaceId(splitStdout);
      if (!surfaceId) {
        log('[supacode] spawnPane: could not parse surface ID from output', {
          stdout: splitStdout.trim(),
        });
        return { success: false };
      }

      log('[supacode] spawnPane: SUCCESS', { surfaceId });

      if (isFirstChild) {
        this.anchorSurfaceId = surfaceId;
      }

      return { success: true, paneId: surfaceId };
    } catch (err) {
      log('[supacode] spawnPane: exception', { error: String(err) });
      return { success: false };
    }
  }

  async closePane(paneId: string): Promise<boolean> {
    if (!paneId || paneId === 'unknown') return true;

    const supacode = await this.getBinary();
    if (!supacode) {
      log('[supacode] closePane: supacode binary not found');
      return false;
    }

    if (!this.tabId) {
      log('[supacode] closePane: SUPACODE_TAB_ID not set');
      return false;
    }

    try {
      log('[supacode] closePane: closing surface', { paneId });
      const proc = crossSpawn(
        [supacode, 'surface', 'close', '-t', this.tabId, '-s', paneId],
        { stdout: 'pipe', stderr: 'pipe' },
      );

      const exitCode = await proc.exited;
      const stderr = await proc.stderr();

      log('[supacode] closePane: result', {
        exitCode,
        stderr: stderr.trim(),
      });

      if (paneId === this.anchorSurfaceId) {
        this.anchorSurfaceId = null;
      }

      if (exitCode === 0 || exitCode === 1) {
        return true;
      }

      // Surface might already be closed
      log('[supacode] closePane: failed (surface may already be closed)', {
        paneId,
      });
      return false;
    } catch (err) {
      log('[supacode] closePane: exception', { error: String(err) });
      return false;
    }
  }

  async applyLayout(
    _layout: MultiplexerLayout,
    _mainPaneSize: number,
  ): Promise<void> {
    // No-op for supacode. Supacode does not support tmux-like exact main
    // pane sizing/rebalancing; layout is applied to future surface creation
    // by mapping configured layouts to surface split directions.
  }

  private async getBinary(): Promise<string | null> {
    await this.isAvailable();
    return this.binaryPath;
  }

  private async findBinary(): Promise<string | null> {
    const cmd = process.platform === 'win32' ? 'where' : 'which';

    try {
      const proc = crossSpawn([cmd, 'supacode'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        log("[supacode] findBinary: 'which supacode' failed", { exitCode });
        return null;
      }

      const stdout = await proc.stdout();
      const path = stdout.trim().split('\n')[0];
      if (!path) {
        log('[supacode] findBinary: no path in output');
        return null;
      }

      log('[supacode] findBinary: found', { path });
      return path;
    } catch (err) {
      log('[supacode] findBinary: exception', { error: String(err) });
      return null;
    }
  }
}

/**
 * Parse the surface UUID from supacode CLI output.
 *
 * Supacode outputs the new surface's UUID as the first line of stdout.
 */
function parseSurfaceId(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;

  const firstLine = stripAnsi(trimmed.split('\n')[0]?.trim() ?? '');
  if (!firstLine) return null;

  return firstLine;
}

/**
 * Strip ANSI escape codes (colors, underline, etc.) from a string.
 *
 * Supacode CLI may output ANSI-formatted text (e.g. underlined tab IDs).
 * These must be removed before passing IDs to subsequent commands.
 */
function stripAnsi(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape codes
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

function getPaneDirection(layout: MultiplexerLayout): SupacodeDirection {
  switch (layout) {
    case 'main-horizontal':
    case 'even-vertical':
      return 'v';
    case 'main-vertical':
    case 'even-horizontal':
    case 'tiled':
      return 'h';
  }
}

function buildOpencodeAttachCommand(
  sessionId: string,
  serverUrl: string,
  directory: string,
): string {
  return [
    'opencode',
    'attach',
    quoteShellArg(serverUrl),
    '--session',
    quoteShellArg(sessionId),
    '--dir',
    quoteShellArg(directory),
  ].join(' ');
}

function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
