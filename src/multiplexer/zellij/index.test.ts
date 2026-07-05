import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

type SpawnResult = {
  exited: Promise<number>;
  stdout: () => Promise<string>;
  stderr: () => Promise<string>;
  kill: () => boolean;
  exitCode: number | null;
  proc: never;
};

const crossSpawnMock = mock((_command: string[]) => createSpawnResult());

mock.module('../../utils/compat', () => ({
  crossSpawn: crossSpawnMock,
}));

let importCounter = 0;

function createSpawnResult(
  exitCode = 0,
  stdout = '',
  stderr = '',
): SpawnResult {
  return {
    exited: Promise.resolve(exitCode),
    stdout: () => Promise.resolve(stdout),
    stderr: () => Promise.resolve(stderr),
    kill: () => true,
    exitCode,
    proc: {} as never,
  };
}

function createPaneListJson(parentTabId = 0): string {
  return JSON.stringify([
    {
      id: 0,
      is_plugin: false,
      tab_id: parentTabId,
    },
    {
      id: 4,
      is_plugin: false,
      tab_id: 1,
    },
  ]);
}

async function importFreshZellij() {
  return import(`./index?test=${importCounter++}`);
}

function commands(): string[][] {
  return crossSpawnMock.mock.calls.map((call) => call[0] as string[]);
}

function directionOf(cmd: string[] | undefined): string | undefined {
  if (!cmd) return undefined;
  const index = cmd.indexOf('--direction');
  return index >= 0 ? cmd[index + 1] : undefined;
}

async function spawnSecondAgentTabPane(
  layout: 'main-vertical' | 'main-horizontal' | 'tiled',
): Promise<string[] | undefined> {
  const { ZellijMultiplexer } = await importFreshZellij();
  const zellij = new ZellijMultiplexer(layout, 60, 'agent-tab');

  crossSpawnMock.mockImplementation((command: string[]) => {
    if (command[0] === 'which') {
      return createSpawnResult(0, '/usr/bin/zellij\n');
    }
    if (command.includes('list-tabs')) {
      return createSpawnResult(
        0,
        JSON.stringify([{ name: 'opencode-agents', tab_id: 5 }]),
      );
    }
    if (command.includes('current-tab-info')) {
      return createSpawnResult(0, JSON.stringify({ tab_id: 0 }));
    }
    if (command.includes('list-panes')) {
      return createSpawnResult(0, 'PANE ID\nterminal_7\n');
    }
    if (command.includes('new-pane')) {
      return createSpawnResult(0, 'terminal_8\n');
    }
    return createSpawnResult();
  });

  await zellij.spawnPane(
    'session-1',
    'First agent worker',
    'http://localhost:4096',
    '/repo',
  );

  await zellij.spawnPane(
    'session-2',
    'Second agent worker',
    'http://localhost:4096',
    '/repo',
  );

  return commands().findLast((command) => command.includes('new-pane'));
}

describe('ZellijMultiplexer', () => {
  const originalZellij = process.env.ZELLIJ;
  const originalZellijPaneId = process.env.ZELLIJ_PANE_ID;

  beforeEach(() => {
    process.env.ZELLIJ = '1';
    process.env.ZELLIJ_PANE_ID = '0';

    crossSpawnMock.mockReset();
    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(0, createPaneListJson());
      }
      if (command.includes('new-pane')) {
        return createSpawnResult(0, 'terminal_2\n');
      }
      return createSpawnResult();
    });
  });

  afterEach(() => {
    process.env.ZELLIJ = originalZellij;
    process.env.ZELLIJ_PANE_ID = originalZellijPaneId;
  });

  test('current-tab mode spawns a pane in the parent OpenCode tab', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');

    const result = await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: true, paneId: 'terminal_2' });

    const allCommands = commands();
    const newPaneCommand = allCommands.find((command) =>
      command.includes('new-pane'),
    );

    expect(newPaneCommand).toEqual([
      '/usr/bin/zellij',
      'action',
      'new-pane',
      '--tab-id',
      '0',
      '--direction',
      'right',
      '--name',
      'Current tab worker',
      '--close-on-exit',
      '--',
      'sh',
      '-lc',
      "opencode attach 'http://localhost:4096' --session 'session-1' --dir '/repo'",
    ]);
    expect(allCommands.some((command) => command.includes('new-tab'))).toBe(
      false,
    );
    expect(
      allCommands.some((command) => command.includes('go-to-tab-by-id')),
    ).toBe(false);
  });

  test('current-tab mode reports failure when zellij does not return a terminal pane id', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(0, createPaneListJson());
      }
      if (command.includes('new-pane')) {
        return createSpawnResult(0, 'plugin_2\n');
      }
      return createSpawnResult();
    });

    const result = await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: false });
  });

  test('current-tab mode targets the parent OpenCode tab even when another tab is focused', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(0, createPaneListJson(0));
      }
      if (command.includes('current-tab-info')) {
        return createSpawnResult(0, JSON.stringify({ tab_id: 1 }));
      }
      if (command.includes('new-pane')) {
        return createSpawnResult(0, 'terminal_2\n');
      }
      return createSpawnResult();
    });

    const result = await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommand = commands().find((command) =>
      command.includes('new-pane'),
    );

    const tabIdArgIndex = newPaneCommand?.indexOf('--tab-id') ?? -1;
    expect(result).toEqual({ success: true, paneId: 'terminal_2' });
    expect(tabIdArgIndex).toBeGreaterThanOrEqual(0);
    expect(newPaneCommand?.[tabIdArgIndex + 1]).toBe('0');
  });

  test('current-tab mode accepts terminal-prefixed parent pane ids', async () => {
    process.env.ZELLIJ_PANE_ID = 'terminal_0';

    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');

    await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommand = commands().find((command) =>
      command.includes('new-pane'),
    );
    const tabIdArgIndex = newPaneCommand?.indexOf('--tab-id') ?? -1;

    expect(tabIdArgIndex).toBeGreaterThanOrEqual(0);
    expect(newPaneCommand?.[tabIdArgIndex + 1]).toBe('0');
  });

  test('current-tab mode falls back to the focused tab if parent tab lookup fails', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(1, '', 'list failed');
      }
      if (command.includes('current-tab-info')) {
        return createSpawnResult(0, JSON.stringify({ tab_id: 1 }));
      }
      if (command.includes('new-pane')) {
        return createSpawnResult(0, 'terminal_2\n');
      }
      return createSpawnResult();
    });

    await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommand = commands().find((command) =>
      command.includes('new-pane'),
    );
    const tabIdArgIndex = newPaneCommand?.indexOf('--tab-id') ?? -1;

    expect(tabIdArgIndex).toBeGreaterThanOrEqual(0);
    expect(newPaneCommand?.[tabIdArgIndex + 1]).toBe('1');
  });

  test('current-tab mode caches the fallback focused tab after parent tab lookup fails', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');
    let currentTabId = 1;

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(1, '', 'list failed');
      }
      if (command.includes('current-tab-info')) {
        return createSpawnResult(0, JSON.stringify({ tab_id: currentTabId++ }));
      }
      if (command.includes('new-pane')) {
        return createSpawnResult(0, 'terminal_2\n');
      }
      return createSpawnResult();
    });

    await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );
    await zellij.spawnPane(
      'session-2',
      'Current tab worker 2',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommands = commands().filter((command) =>
      command.includes('new-pane'),
    );

    expect(
      newPaneCommands.map((command) => {
        const tabIdArgIndex = command.indexOf('--tab-id');
        return command[tabIdArgIndex + 1];
      }),
    ).toEqual(['1', '1']);
  });

  test('main-horizontal layout opens current-tab panes down', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-horizontal', 60, 'current-tab');

    await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommand = commands().find((command) =>
      command.includes('new-pane'),
    );
    const directionArgIndex = newPaneCommand?.indexOf('--direction') ?? -1;

    expect(directionArgIndex).toBeGreaterThanOrEqual(0);
    expect(newPaneCommand?.[directionArgIndex + 1]).toBe('down');
  });

  test('even-horizontal layout uses zellij native current-tab pane placement', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('even-horizontal', 60, 'current-tab');

    await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommand = commands().find((command) =>
      command.includes('new-pane'),
    );
    expect(newPaneCommand).not.toContain('--direction');
  });

  test('even-vertical layout uses zellij native current-tab pane placement', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('even-vertical', 60, 'current-tab');

    await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommand = commands().find((command) =>
      command.includes('new-pane'),
    );
    expect(newPaneCommand).not.toContain('--direction');
  });

  test('tiled layout uses zellij native current-tab pane placement', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('tiled', 60, 'current-tab');

    await zellij.spawnPane(
      'session-1',
      'Current tab worker',
      'http://localhost:4096',
      '/repo',
    );

    const newPaneCommand = commands().find((command) =>
      command.includes('new-pane'),
    );

    expect(newPaneCommand).not.toContain('--direction');
  });

  test('main-vertical layout: subsequent agent-tab panes split down from anchor', async () => {
    const newPaneCommand = await spawnSecondAgentTabPane('main-vertical');
    const directionArgIndex = newPaneCommand?.indexOf('--direction') ?? -1;

    expect(directionArgIndex).toBeGreaterThanOrEqual(0);
    // Second pane splits off the first (anchor) pane in the perpendicular
    // direction (down for main-vertical) instead of the configured direction.
    expect(newPaneCommand?.[directionArgIndex + 1]).toBe('down');
  });

  test('main-horizontal layout: subsequent agent-tab panes split right from anchor', async () => {
    const newPaneCommand = await spawnSecondAgentTabPane('main-horizontal');
    const directionArgIndex = newPaneCommand?.indexOf('--direction') ?? -1;

    expect(directionArgIndex).toBeGreaterThanOrEqual(0);
    // Second pane splits off the first (anchor) pane in the perpendicular
    // direction (right for main-horizontal) instead of the configured direction.
    expect(newPaneCommand?.[directionArgIndex + 1]).toBe('right');
  });

  test('tiled layout uses zellij native agent-tab pane placement', async () => {
    const newPaneCommand = await spawnSecondAgentTabPane('tiled');

    expect(newPaneCommand).not.toContain('--direction');
  });

  test('subsequent current-tab panes split from anchor in perpendicular direction', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');

    let newPaneCount = 0;
    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(0, createPaneListJson());
      }
      if (command.includes('new-pane')) {
        newPaneCount++;
        return createSpawnResult(0, `terminal_${newPaneCount + 1}\n`);
      }
      return createSpawnResult();
    });

    // First subagent — splits from the parent in the configured direction
    const result1 = await zellij.spawnPane(
      'session-1',
      'Worker 1',
      'http://localhost:4096',
      '/repo',
    );
    expect(result1).toEqual({ success: true, paneId: 'terminal_2' });

    // Second subagent — splits from the anchor (terminal_2) going down
    const result2 = await zellij.spawnPane(
      'session-2',
      'Worker 2',
      'http://localhost:4096',
      '/repo',
    );
    expect(result2).toEqual({ success: true, paneId: 'terminal_3' });

    // Third subagent — also splits from the anchor (terminal_2) going down
    const result3 = await zellij.spawnPane(
      'session-3',
      'Worker 3',
      'http://localhost:4096',
      '/repo',
    );
    expect(result3).toEqual({ success: true, paneId: 'terminal_4' });

    const allCommands = commands();
    const newPaneCommands = allCommands.filter((command) =>
      command.includes('new-pane'),
    );
    expect(newPaneCommands).toHaveLength(3);

    // First pane uses the configured direction (right for main-vertical)
    expect(directionOf(newPaneCommands[0])).toBe('right');
    // Subsequent panes use the perpendicular direction (down)
    expect(directionOf(newPaneCommands[1])).toBe('down');
    expect(directionOf(newPaneCommands[2])).toBe('down');

    // Each subsequent new-pane is preceded by a focus-pane on the anchor.
    const focusCommands = allCommands.filter((command) =>
      command.includes('focus-pane'),
    );
    expect(focusCommands).toHaveLength(2);
    expect(focusCommands[0]).toContain('terminal_2');
    expect(focusCommands[1]).toContain('terminal_2');

    const secondNewPaneIndex = allCommands.indexOf(newPaneCommands[1]);
    expect(allCommands[secondNewPaneIndex - 1]).toContain('focus-pane');
    expect(allCommands[secondNewPaneIndex - 1]).toContain('terminal_2');
  });

  test('closing anchor pane resets anchor for next spawn', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'current-tab');

    let newPaneCount = 0;
    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(0, createPaneListJson());
      }
      if (command.includes('new-pane')) {
        newPaneCount++;
        return createSpawnResult(0, `terminal_${newPaneCount + 1}\n`);
      }
      return createSpawnResult();
    });

    // Spawn first child (becomes the anchor)
    await zellij.spawnPane('s1', 'Worker 1', 'http://localhost:4096', '/repo');
    // Close the anchor pane
    await zellij.closePane('terminal_2');
    // Next spawn should be treated as a new first child again
    const result = await zellij.spawnPane(
      's2',
      'Worker 2',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: true, paneId: 'terminal_3' });

    const newPaneCommands = commands().filter((command) =>
      command.includes('new-pane'),
    );
    expect(newPaneCommands).toHaveLength(2);

    // Second spawn (after anchor reset) uses the configured direction, not
    // the perpendicular direction it would use if the anchor were still set.
    expect(directionOf(newPaneCommands[1])).toBe('right');

    // No focus-pane call should be issued (anchor was reset, both spawns are
    // first children).
    const focusCommands = commands().filter((command) =>
      command.includes('focus-pane'),
    );
    expect(focusCommands).toHaveLength(0);
  });

  test('main-horizontal layout: subsequent current-tab panes split right from anchor', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-horizontal', 60, 'current-tab');

    let newPaneCount = 0;
    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(0, createPaneListJson());
      }
      if (command.includes('new-pane')) {
        newPaneCount++;
        return createSpawnResult(0, `terminal_${newPaneCount + 1}\n`);
      }
      return createSpawnResult();
    });

    await zellij.spawnPane('s1', 'W1', 'http://localhost:4096', '/repo');
    await zellij.spawnPane('s2', 'W2', 'http://localhost:4096', '/repo');

    const newPaneCommands = commands().filter((command) =>
      command.includes('new-pane'),
    );
    expect(newPaneCommands).toHaveLength(2);

    // First pane uses the configured direction (down for main-horizontal)
    expect(directionOf(newPaneCommands[0])).toBe('down');
    // Second pane uses the perpendicular direction (right)
    expect(directionOf(newPaneCommands[1])).toBe('right');

    const focusCommands = commands().filter((command) =>
      command.includes('focus-pane'),
    );
    expect(focusCommands).toHaveLength(1);
    expect(focusCommands[0]).toContain('terminal_2');
  });

  test('subsequent agent-tab panes split from anchor in perpendicular direction', async () => {
    const { ZellijMultiplexer } = await importFreshZellij();
    const zellij = new ZellijMultiplexer('main-vertical', 60, 'agent-tab');

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/zellij\n');
      }
      if (command.includes('list-tabs')) {
        return createSpawnResult(
          0,
          JSON.stringify([{ name: 'opencode-agents', tab_id: 5 }]),
        );
      }
      if (command.includes('current-tab-info')) {
        return createSpawnResult(0, JSON.stringify({ tab_id: 0 }));
      }
      if (command.includes('list-panes')) {
        return createSpawnResult(0, 'PANE ID\nterminal_7\n');
      }
      if (command.includes('new-pane')) {
        return createSpawnResult(0, 'terminal_8\n');
      }
      return createSpawnResult();
    });

    // First subagent reuses the agent tab's default pane (terminal_7) via
    // runInPane, which becomes the anchor for subsequent panes.
    const result1 = await zellij.spawnPane(
      'session-1',
      'First agent worker',
      'http://localhost:4096',
      '/repo',
    );
    expect(result1).toEqual({ success: true, paneId: 'terminal_7' });

    // Second subagent creates a new pane splitting off the anchor.
    const result2 = await zellij.spawnPane(
      'session-2',
      'Second agent worker',
      'http://localhost:4096',
      '/repo',
    );
    expect(result2).toEqual({ success: true, paneId: 'terminal_8' });

    const allCommands = commands();
    const newPaneCommands = allCommands.filter((command) =>
      command.includes('new-pane'),
    );
    expect(newPaneCommands).toHaveLength(1);
    // Perpendicular direction (down for main-vertical)
    expect(directionOf(newPaneCommands[0])).toBe('down');

    // The new-pane must be preceded by a focus-pane on the anchor pane,
    // because zellij's new-pane always splits the focused pane.
    const newPaneIndex = allCommands.indexOf(newPaneCommands[0]);
    const precedingCommand = allCommands[newPaneIndex - 1];
    expect(precedingCommand).toContain('focus-pane');
    expect(precedingCommand).toContain('terminal_7');
  });
});
