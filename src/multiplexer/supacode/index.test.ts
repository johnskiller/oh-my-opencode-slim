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

mock.module('../../utils/logger', () => ({
  log: mock(() => {}),
}));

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

async function importFreshSupacode() {
  return import(`./index?test=${importCounter++}`);
}

function commands(): string[][] {
  return crossSpawnMock.mock.calls.map((call) => call[0] as string[]);
}

const TEST_TAB_ID = 'D2D063BB-1C28-4022-877F-CCA6C7BABAAC';
const TEST_SURFACE_ID = 'B7233DDA-6EBD-4366-AD95-50788C5F15DF';
const NEW_SURFACE_ID = '11111111-2222-3333-4444-555555555555';

describe('SupacodeMultiplexer', () => {
  const originalSupacodeSurfaceId = process.env.SUPACODE_SURFACE_ID;
  const originalSupacodeTabId = process.env.SUPACODE_TAB_ID;

  beforeEach(() => {
    process.env.SUPACODE_SURFACE_ID = TEST_SURFACE_ID;
    process.env.SUPACODE_TAB_ID = TEST_TAB_ID;

    crossSpawnMock.mockReset();
    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/supacode\n');
      }
      if (command.includes('split')) {
        return createSpawnResult(0, `${NEW_SURFACE_ID}\n`);
      }
      return createSpawnResult();
    });
  });

  afterEach(() => {
    process.env.SUPACODE_SURFACE_ID = originalSupacodeSurfaceId;
    process.env.SUPACODE_TAB_ID = originalSupacodeTabId;
  });

  test('spawns an opencode attach process in a supacode split surface', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    const result = await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: true, paneId: NEW_SURFACE_ID });

    const allCommands = commands();

    // 1. which supacode
    expect(allCommands[0]).toEqual(['which', 'supacode']);

    // 2. surface split with -i (opencode attach command)
    expect(allCommands[1]).toEqual([
      '/usr/bin/supacode',
      'surface',
      'split',
      '-t',
      TEST_TAB_ID,
      '-s',
      TEST_SURFACE_ID,
      '-d',
      'h',
      '-i',
      "opencode attach 'http://localhost:4096' --session 'session-1' --dir '/repo'",
    ]);
  });

  test('closes supacode surfaces gracefully', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    const success = await supacode.closePane(NEW_SURFACE_ID);

    expect(success).toBe(true);
    expect(commands()).toEqual([
      ['which', 'supacode'],
      [
        '/usr/bin/supacode',
        'surface',
        'close',
        '-t',
        TEST_TAB_ID,
        '-s',
        NEW_SURFACE_ID,
      ],
    ]);
  });

  test('caches binary path across spawn and close', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    // spawnPane fetches binary path
    await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    crossSpawnMock.mockClear();

    // closePane should reuse cached binary path
    await supacode.closePane(NEW_SURFACE_ID);

    const closeCommands = commands();
    // No which — only surface close (binary path cached)
    expect(closeCommands).toHaveLength(1);
    expect(closeCommands[0]).toEqual([
      '/usr/bin/supacode',
      'surface',
      'close',
      '-t',
      TEST_TAB_ID,
      '-s',
      NEW_SURFACE_ID,
    ]);
  });

  test('returns true when closing unknown pane id', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    const success = await supacode.closePane('unknown');
    expect(success).toBe(true);
  });

  test('returns true when surface close exits with code 1 (already closed)', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/supacode\n');
      }
      if (command.includes('close')) {
        return createSpawnResult(1, '', 'surface not found');
      }
      return createSpawnResult();
    });

    const success = await supacode.closePane(NEW_SURFACE_ID);
    expect(success).toBe(true);
  });

  test('returns false when surface close exits with code 2 (real failure)', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/supacode\n');
      }
      if (command.includes('close')) {
        return createSpawnResult(2, '', 'fatal error');
      }
      return createSpawnResult();
    });

    const success = await supacode.closePane(NEW_SURFACE_ID);
    expect(success).toBe(false);
  });

  test('reports failure when split returns non-zero exit code', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/supacode\n');
      }
      if (command.includes('split')) {
        return createSpawnResult(1, '', 'split failed');
      }
      return createSpawnResult();
    });

    const result = await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: false });
  });

  test('reports failure when split output has no surface ID', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/supacode\n');
      }
      if (command.includes('split')) {
        return createSpawnResult(0, '\n');
      }
      return createSpawnResult();
    });

    const result = await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: false });
  });

  test('reports failure when SUPACODE_TAB_ID is not set', async () => {
    delete process.env.SUPACODE_TAB_ID;

    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    const result = await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: false });
  });

  test('reports failure when SUPACODE_SURFACE_ID is not set', async () => {
    delete process.env.SUPACODE_SURFACE_ID;

    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    const result = await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    expect(result).toEqual({ success: false });
  });

  test('main-horizontal layout opens surfaces v', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-horizontal', 60);

    await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    const splitCommand = commands().find((command) =>
      command.includes('split'),
    );
    const directionIndex = splitCommand?.indexOf('-d') ?? -1;

    expect(directionIndex).toBeGreaterThanOrEqual(0);
    expect(splitCommand?.[directionIndex + 1]).toBe('v');
  });

  test('main-vertical layout opens surfaces h', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    const splitCommand = commands().find((command) =>
      command.includes('split'),
    );
    const directionIndex = splitCommand?.indexOf('-d') ?? -1;

    expect(directionIndex).toBeGreaterThanOrEqual(0);
    expect(splitCommand?.[directionIndex + 1]).toBe('h');
  });

  test('even-vertical layout opens surfaces v', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('even-vertical', 60);

    await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    const splitCommand = commands().find((command) =>
      command.includes('split'),
    );
    const directionIndex = splitCommand?.indexOf('-d') ?? -1;

    expect(directionIndex).toBeGreaterThanOrEqual(0);
    expect(splitCommand?.[directionIndex + 1]).toBe('v');
  });

  test('tiled layout opens surfaces h', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('tiled', 60);

    await supacode.spawnPane(
      'session-1',
      'Supacode worker',
      'http://localhost:4096',
      '/repo',
    );

    const splitCommand = commands().find((command) =>
      command.includes('split'),
    );
    const directionIndex = splitCommand?.indexOf('-d') ?? -1;

    expect(directionIndex).toBeGreaterThanOrEqual(0);
    expect(splitCommand?.[directionIndex + 1]).toBe('h');
  });

  test('first subagent splits from parent, second splits from anchor', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    const SECOND_SURFACE_ID = '22222222-3333-4444-5555-666666666666';

    // First spawn — should split from parent surface with h (right)
    await supacode.spawnPane(
      'session-1',
      'Agent 1',
      'http://localhost:4096',
      '/repo',
    );

    // Second spawn — mock returns a different surface ID
    crossSpawnMock.mockImplementation((command: string[]) => {
      if (command[0] === 'which') {
        return createSpawnResult(0, '/usr/bin/supacode\n');
      }
      if (command.includes('split')) {
        return createSpawnResult(0, `${SECOND_SURFACE_ID}\n`);
      }
      return createSpawnResult();
    });

    await supacode.spawnPane(
      'session-2',
      'Agent 2',
      'http://localhost:4096',
      '/repo',
    );

    const splitCommands = commands().filter((c) => c.includes('split'));

    // First split: from parent surface, direction h
    expect(splitCommands[0]).toContain(TEST_SURFACE_ID);
    expect(splitCommands[0][splitCommands[0].indexOf('-d') + 1]).toBe('h');

    // Second split: from first subagent surface (NEW_SURFACE_ID), direction v
    expect(splitCommands[1]).toContain(NEW_SURFACE_ID);
    expect(splitCommands[1][splitCommands[1].indexOf('-d') + 1]).toBe('v');
  });

  test('closing anchor surface resets anchor for next spawn', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    // First spawn — creates anchor
    await supacode.spawnPane(
      'session-1',
      'Agent 1',
      'http://localhost:4096',
      '/repo',
    );

    // Close the anchor surface
    await supacode.closePane(NEW_SURFACE_ID);

    crossSpawnMock.mockClear();

    // Next spawn should split from parent again (anchor was reset)
    await supacode.spawnPane(
      'session-2',
      'Agent 2',
      'http://localhost:4096',
      '/repo',
    );

    const splitCommand = commands().find((c) => c.includes('split'));
    expect(splitCommand).toContain(TEST_SURFACE_ID);
    const dirIdx = splitCommand?.indexOf('-d') ?? -1;
    expect(splitCommand?.[dirIdx + 1]).toBe('h');
  });

  test('isInsideSession returns true when SUPACODE_SURFACE_ID is set', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    expect(supacode.isInsideSession()).toBe(true);
  });

  test('isInsideSession returns false when SUPACODE_SURFACE_ID is not set', async () => {
    delete process.env.SUPACODE_SURFACE_ID;

    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    expect(supacode.isInsideSession()).toBe(false);
  });

  test('applyLayout is a no-op', async () => {
    const { SupacodeMultiplexer } = await importFreshSupacode();
    const supacode = new SupacodeMultiplexer('main-vertical', 60);

    await supacode.applyLayout('tiled', 50);

    // No commands should have been issued
    expect(commands()).toHaveLength(0);
  });
});
