import { describe, expect, test } from 'claude-code/testing'

import { PROBE, absolute, candidates, linkify, shorten, shown, size, toolRow, tunnelName, url } from '../hooks/register'
import type { Env } from '../hooks/register'

const ENV: Env = { base: 'vscode://vscode-remote/tunnel+tunnel-9', home: '/home/u' }
const CWD = '/home/u/repo'
const KINDS: Record<string, 'file' | 'dir'> = {
  '/home/u/repo/bin/m': 'file',
  '/home/u/repo/lib': 'dir',
  '/home/u/fig.png': 'file',
  '/dev': 'dir',
}
const F = 'vscode://vscode-remote/tunnel+tunnel-9/home/u/repo/bin/m'

const run = (markdown: string) =>
  linkify(markdown, c => {
    const abs = absolute(c.path, CWD, ENV.home)
    const kind = KINDS[abs]
    return kind ? url(ENV, abs, kind, c) : null
  })

describe('linkify', () => {
  test('an absolute path, without the full stop that ends the sentence', () => {
    expect(run('See /home/u/repo/bin/m.')).toBe(`See [/home/u/repo/bin/m](${F}:1).`)
  })

  test('a line and column carry into the link', () => {
    expect(run('at /home/u/repo/bin/m:12:3, then')).toBe(`at [/home/u/repo/bin/m:12:3](${F}:12:3), then`)
  })

  test('home and relative paths resolve; a directory opens in a new window', () => {
    expect(run('~/fig.png and lib/')).toBe(
      '[~/fig.png](vscode://vscode-remote/tunnel+tunnel-9/home/u/fig.png:1) and ' +
        '[lib/](vscode://vscode-remote/tunnel+tunnel-9/home/u/repo/lib?windowId=_blank)',
    )
    expect(run('(./bin/../bin/m)')).toBe(`([./bin/../bin/m](${F}:1))`)
  })

  test('a bare file name links when it exists in the working directory', () => {
    const kinds: Record<string, 'file'> = { '/home/u/repo/fig.png': 'file' }
    const md = 'Saved fig.png, not e.g. v2.1.309 or claude.ai.'
    const out = linkify(md, c => {
      const abs = absolute(c.path, CWD, ENV.home)
      return kinds[abs] ? url(ENV, abs, kinds[abs]!, c) : null
    })
    expect(out).toBe('Saved [fig.png](vscode://vscode-remote/tunnel+tunnel-9/home/u/repo/fig.png:1), not e.g. v2.1.309 or claude.ai.')
  })

  test('inline code holding just a path becomes a link; a command stays code', () => {
    expect(run('Run `bin/m` now')).toBe(`Run [\`bin/m\`](${F}:1) now`)
    expect(run('Run `bin/m --help` now')).toBe('Run `bin/m --help` now')
  })

  test('fenced code, links and URLs are left alone', () => {
    const fenced = '```\n/home/u/repo/bin/m\n```\n~~~bash\nls lib/\n~~~'
    expect(run(fenced)).toBe(fenced)
    expect(run('[m](/home/u/repo/bin/m) and https://x.org/home/u/repo/bin/m')).toBe(
      '[m](/home/u/repo/bin/m) and https://x.org/home/u/repo/bin/m',
    )
    expect(run('after a fence\n```\nx\n```\nbin/m')).toBe(`after a fence\n\`\`\`\nx\n\`\`\`\n[bin/m](${F}:1)`)
  })

  test('a fence in a nested list holds until a bare closing fence', () => {
    const nested = '- a\n  - b\n\n    ```bash\n    ls lib/\n    ```python\n    cat bin/m\n    ```\n  - lib/'
    expect(run(nested)).toBe(nested.replace(/lib\/$/, '[lib/](vscode://vscode-remote/tunnel+tunnel-9/home/u/repo/lib?windowId=_blank)'))
    expect(run('```bin/m```\nlib/')).toBe(
      `[\`\`\`bin/m\`\`\`](${F}:1)\n[lib/](vscode://vscode-remote/tunnel+tunnel-9/home/u/repo/lib?windowId=_blank)`,
    )
  })

  test('missing paths, slash commands and words with a slash stay text', () => {
    expect(run('/nope/here and /dev and and/or')).toBe('/nope/here and /dev and and/or')
  })

  test('candidates lists what would be checked', () => {
    expect(candidates('bin/m:4 and `~/fig.png`').map(c => [c.path, c.line])).toEqual([
      ['bin/m', '4'],
      ['~/fig.png', undefined],
    ])
  })
})

describe('helpers', () => {
  test('url percent-encodes the path', () => {
    expect(url(ENV, '/a/b+c (1)', 'file', { path: '' })).toBe('vscode://vscode-remote/tunnel+tunnel-9/a/b%2Bc%20%281%29:1')
  })

  test("tunnelName prefers Claude's own job's tunnel, else the last listed", () => {
    const lines = [
      '11 /scratch/code --cli-data-dir /x tunnel --accept-server-license-terms --name tunnel-1',
      '12 /scratch/code --cli-data-dir /x agent host',
      '13 code --wait notes.txt',
      '14 /scratch/code tunnel --name=tunnel-2',
    ]
    expect(tunnelName(lines, '1')).toBe('tunnel-1')
    expect(tunnelName(lines, '7')).toBe('tunnel-2')
    expect(tunnelName(lines, '')).toBe('tunnel-2')
    expect(tunnelName(['12 /scratch/code agent host'], '1')).toBe(null)
  })

  test('shown and size match how Claude lists a sent file', () => {
    expect(shown('/home/u/repo/fig.png', CWD, ENV.home)).toBe('fig.png')
    expect(shown('/home/u/fig.png', CWD, ENV.home)).toBe('~/fig.png')
    expect(shown('/lab/fig.png', CWD, ENV.home)).toBe('/lab/fig.png')
    expect([97, 1024, 214937, 3 * 1024 ** 2, 1.5 * 1024 ** 3].map(size)).toEqual(['97 bytes', '1KB', '209.9KB', '3MB', '1.5GB'])
  })

  test('toolRow names the row as Claude does, and skips rows Claude draws another way', () => {
    expect(toolRow('Edit', { file_path: '/a/b.ts', old_string: 'x', new_string: 'y' })).toEqual({ name: 'Update', path: '/a/b.ts' })
    expect(toolRow('Edit', { file_path: '/a/b.ts', old_string: '', new_string: 'y' })?.name).toBe('Create')
    expect(toolRow('Write', { file_path: '/a/b.ts', content: '' })?.name).toBe('Write')
    expect(toolRow('Read', { file_path: '/a/b.png' })).toEqual({ name: 'Read', path: '/a/b.png' })
    expect(toolRow('Read', { file_path: '/a/b.ts', offset: 2, limit: 1 })).toEqual({
      name: 'Read',
      path: '/a/b.ts',
      note: 'lines 2-2',
      line: '2',
    })
    expect(toolRow('Read', { file_path: '/a/b.ts', limit: 5 })).toBe(null)
    expect(toolRow('Read', { file_path: '/a/b.pdf', pages: '1-3' })).toBe(null)
    expect(toolRow('Write', { file_path: '/h/.claude/plans/p.md', content: '' })).toBe(null)
    expect(toolRow('Read', { file_path: '/tmp/x/tasks/b1.output' })).toBe(null)
    expect(toolRow('Read', { file_path: 'rel.ts' })).toBe(null)
    expect(toolRow('Bash', { command: 'ls' })).toBe(null)
  })

  test('shorten cuts the folder part and keeps the file name, as Claude does', () => {
    // Lengths from Claude's own rows on a 130-column terminal.
    const dir = '/tmp/claude-10000/-home-u-projects-example-repo-RichSlurmKit/00000000-1111-2222-3333-444444444444/scratchpad/pl_dev/files/base'
    expect(shorten(`${dir}/edit_me.txt`, 130 - '● Update()'.length)).toBe(
      '/tmp/claude-10000/-home-u-projects-example-repo-RichSlurmKit/00000000-1111-2222-3333-444444444444/scratchpa…/edit_me.txt',
    )
    expect(shorten(`${dir}/new.txt`, 130 - '● Write()'.length)).toBe(
      '/tmp/claude-10000/-home-u-projects-example-repo-RichSlurmKit/00000000-1111-2222-3333-444444444444/scratchpad/pl_…/new.txt',
    )
    expect(shorten('~/a/b.png', 20)).toBe('~/a/b.png')
    expect(shorten('/a/very_long_file_name.png', 10)).toBe('…_name.png')
  })
})

const REPLY = {
  plugin: 'path-links',
  component: 'AssistantMessage',
  requestId: 'msg-1',
  props: { text: 'Wrote /home/u/repo/bin/m', isFirstOfReply: true },
} as const

const PGREP = '/home/u\n9\n11 /scratch/code --cli-data-dir /x tunnel --accept-server-license-terms --name tunnel-9\n'

const ran = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})
// Stands for the host's `sh` on the mod's two commands: the tunnel lookup, and
// the probe, which prints what each path is. A path in `silent` gets no line,
// as when its filesystem has stopped answering.
const sh = (argv: readonly string[], silent: readonly string[] = []) =>
  argv[2] !== PROBE
    ? ran(PGREP)
    : ran(
        argv
          .slice(4)
          .map((p, i) => (silent.includes(p) ? '' : `${i + 1} ${KINDS[p] === 'dir' ? 'd' : KINDS[p] === 'file' ? 'f' : '-'}\n`))
          .join(''),
      )

test('the hook draws tunnel links on the terminal only', async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('process.run', (_, e) => sh(e.argv))
  on('session.cwd', () => ({ value: CWD }))
  // Stands for the engine: records the text it was asked to draw.
  const drawn: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    drawn.push(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })

  const ui = await $.ui.mount({ ...REPLY, surface: 'terminal' })
  await ui.unmount()
  const other = await $.ui.mount({ ...REPLY, surface: 'desktop' })
  await other.unmount()

  expect(drawn).toEqual([`Wrote [/home/u/repo/bin/m](${F}:1)`, 'Wrote /home/u/repo/bin/m'])
})

test('without a tunnel the reply is drawn as written', async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '/home/u\n9\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const drawn: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    drawn.push(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })

  const ui = await $.ui.mount({ ...REPLY, surface: 'terminal' })
  await ui.unmount()

  expect(drawn).toEqual(['Wrote /home/u/repo/bin/m'])
})

test('files Claude sends are listed again with tunnel links', async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('process.run', (_, e) => sh(e.argv))
  on('session.cwd', () => ({ value: CWD }))
  // Stands for the engine: records the files it was asked to list.
  const listed: unknown[] = []
  on('ui.render', { component: 'ToolResult' }, ($, e) => {
    listed.push((e.props.output as { attachments: unknown[] }).attachments.length)
    const { Text } = $.ui.resolve(e)
    return <Text>caption</Text>
  })

  const output = {
    caption: 'caption',
    attachments: [
      { path: '/home/u/fig.png', size: 214937, isImage: true, pathValidated: true },
      { path: '/gone/report.pdf', size: 97, isImage: false, pathValidated: true },
    ],
  }
  const ui = await $.ui.mount({
    plugin: 'path-links',
    component: 'ToolResult',
    requestId: 'toolu-1',
    surface: 'terminal',
    props: { tool_use_id: 'toolu-1', tool: 'SendUserFile', output, isErrored: false },
  })
  const links = await ui.findAll({ type: 'Link' })
  const text = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  await ui.unmount()

  const fig = 'vscode://vscode-remote/tunnel+tunnel-9/home/u/fig.png:1'
  expect(listed).toEqual([0])
  expect(links.map(l => [l.props.href, ...l.children])).toEqual([[fig, '~/fig.png']])
  // A Link's text here is its address, then what it shows.
  expect(text).toContain(`› [image] ${fig}~/fig.png (209.9KB)`)
  expect(text).toContain('› [file] /gone/report.pdf (97 bytes)')
})

test('rows drawn while the tunnel lookup runs wait for it, and share one probe', async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  let lookups = 0
  let probes = 0
  on('process.run', async (_, e) => {
    if (e.argv[2] === PROBE) probes += 1
    else lookups += 1
    await Promise.resolve()
    return sh(e.argv)
  })
  on('session.cwd', () => ({ value: CWD }))
  const drawn: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    drawn.push(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })

  const uis = await Promise.all([
    $.ui.mount({ ...REPLY, surface: 'terminal' }),
    $.ui.mount({ ...REPLY, requestId: 'msg-2', surface: 'terminal' }),
  ])
  await Promise.all(uis.map(ui => ui.unmount()))

  expect(lookups).toBe(1)
  // Both rows name the same path: the second waits for the first row's probe.
  expect(probes).toBe(1)
  expect(drawn).toEqual([`Wrote [/home/u/repo/bin/m](${F}:1)`, `Wrote [/home/u/repo/bin/m](${F}:1)`])
})

test("a slash command's output gets tunnel links too", async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('process.run', (_, e) => sh(e.argv))
  on('session.cwd', () => ({ value: CWD }))
  const drawn: string[] = []
  on('ui.render', { component: 'CommandOutput' }, ($, e) => {
    drawn.push(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })

  const ui = await $.ui.mount({
    plugin: 'path-links',
    component: 'CommandOutput',
    requestId: 'cmd-1',
    surface: 'terminal',
    props: { command: 'speak', args: '', text: 'Audio: /home/u/fig.png', isErrored: false },
  })
  await ui.unmount()

  expect(drawn).toEqual(['Audio: [/home/u/fig.png](vscode://vscode-remote/tunnel+tunnel-9/home/u/fig.png:1)'])
})

// A stuck network filesystem: the probe's subshell for that path is killed and
// prints nothing, and $.fs.stat is never asked.
test('a path that gives no answer stays text and is not asked about again', async ($, on) => {
  let now = 0
  on('clock.now', () => ({ value: now }))
  const probed: string[][] = []
  on('process.run', (_, e) => {
    if (e.argv[2] === PROBE) probed.push(e.argv.slice(4))
    return sh(e.argv, ['/dead/data'])
  })
  on('session.cwd', () => ({ value: CWD }))
  let stats = 0
  on('fs.stat', () => {
    stats += 1
    return { deny: 'ENOENT' }
  })
  const drawn: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    drawn.push(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })

  const props = { text: 'See /dead/data, /gone/x and /home/u/repo/bin/m', isFirstOfReply: true }
  const first = await $.ui.mount({ ...REPLY, props, surface: 'terminal' })
  await first.unmount()
  // A minute on, the missing path is asked about again; the silent one is not.
  now = 60_000
  const second = await $.ui.mount({ ...REPLY, requestId: 'msg-2', props, surface: 'terminal' })
  await second.unmount()

  const text = `See /dead/data, /gone/x and [/home/u/repo/bin/m](${F}:1)`
  expect(drawn).toEqual([text, text])
  expect(probed).toEqual([['/dead/data', '/gone/x', '/home/u/repo/bin/m'], ['/gone/x']])
  expect(stats).toBe(0)
})

const ROW = {
  plugin: 'path-links',
  component: 'ToolUse',
  requestId: 'toolu-2',
  surface: 'terminal',
  viewport: { columns: 34, rows: 30 },
  props: {
    tool_use_id: 'toolu-2',
    tool: 'Edit',
    input: { file_path: '/home/u/repo/lib/deep/folder/name/file.py', old_string: 'a', new_string: 'b' },
    isRunning: false,
    isErrored: false,
    isInterrupted: false,
    isExpanded: false,
  },
} as const

test("a finished tool row's path is drawn again as a tunnel link", async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('process.run', (_, e) => sh(e.argv))
  on('session.cwd', () => ({ value: CWD }))
  // Stands for the engine's row.
  let engine = 0
  on('ui.render', { component: 'ToolUse' }, ($, e) => {
    engine += 1
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })

  const folded = await $.ui.mount(ROW)
  const links = await folded.findAll({ type: 'Link' })
  await folded.unmount()
  const expanded = await $.ui.mount({ ...ROW, requestId: 'toolu-3', props: { ...ROW.props, isExpanded: true } })
  const full = await expanded.findAll({ type: 'Link' })
  await expanded.unmount()

  const href = 'vscode://vscode-remote/tunnel+tunnel-9/home/u/repo/lib/deep/folder/name/file.py:1'
  // 34 columns less `● Update()`: 24 for the path, cut to keep the file name.
  expect(links.map(l => [l.props.href, ...l.children])).toEqual([[href, 'lib/deep/folder…/file.py']])
  expect(full.map(l => [l.props.href, ...l.children])).toEqual([[href, '/home/u/repo/lib/deep/folder/name/file.py']])
  expect(engine).toBe(0)
})

test("a running or failed call, a desktop's row and another tool keep the engine's row", async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('process.run', (_, e) => sh(e.argv))
  on('session.cwd', () => ({ value: CWD }))
  let engine = 0
  on('ui.render', { component: 'ToolUse' }, ($, e) => {
    engine += 1
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })

  const rows = [
    { ...ROW, props: { ...ROW.props, isRunning: true } },
    { ...ROW, props: { ...ROW.props, isErrored: true } },
    { ...ROW, props: { ...ROW.props, tool: 'Bash', input: { command: 'ls' } } },
    { ...ROW, surface: 'desktop' },
  ] as const
  for (const row of rows) {
    const ui = await $.ui.mount(row)
    expect(await ui.findAll({ type: 'Link' })).toEqual([])
    await ui.unmount()
  }
  expect(engine).toBe(rows.length)
})

test('a read in a group Claude unfolded keeps the engine row, which holds its result', async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  on('process.run', (_, e) => sh(e.argv))
  on('session.cwd', () => ({ value: CWD }))
  let engine = 0
  on('ui.render', { component: 'ToolUse' }, ($, e) => {
    engine += 1
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })
  on('ui.render', { component: 'ToolGroup' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine group</Text>
  })

  const input = { file_path: '/home/u/fig.png' }
  const call = { tool_use_id: 'toolu-4', tool: 'Read', input, isRunning: false, isErrored: false, isInterrupted: false }
  const group = await $.ui.mount({
    plugin: 'path-links',
    component: 'ToolGroup',
    requestId: 'group-1',
    surface: 'terminal',
    props: { calls: [call], isActive: false, isExpanded: true },
  })
  await group.unmount()
  const row = await $.ui.mount({
    ...ROW,
    requestId: 'toolu-4',
    props: { ...ROW.props, tool_use_id: 'toolu-4', tool: 'Read', input, isExpanded: true },
  })
  expect(await row.findAll({ type: 'Link' })).toEqual([])
  await row.unmount()
  expect(engine).toBe(1)
})
