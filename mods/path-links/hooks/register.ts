import type { EngineInterface, Register } from 'claude-code'

// Draws the file and directory paths in Claude's replies as links to this
// node's VS Code tunnel. Only the drawing changes: the model is told nothing
// and the saved conversation keeps the plain paths.
//
// Why links: Claude's fullscreen renderer breaks a long path across rows, and
// VS Code only makes a plain path clickable when it sits on one row. A
// markdown link is drawn as a hyperlink on every row it spans. file:// links
// don't work (VS Code looks for the file on the laptop), while
// vscode://vscode-remote/tunnel+NAME/<path> opens it on the cluster. A file
// opens at its line in the current window. A directory gets ?windowId=_blank,
// since a folder link otherwise replaces the current window's folder.
//
// Files Claude sends with SendUserFile or SendUserMessage (on while Remote
// Control is) are listed under the caption as `› [image] path (size)`, each
// path a file:// link Claude builds itself. Those lines are drawn again here
// with tunnel links.
//
// Read, Write and Edit rows name their file with a file:// link too. A
// finished row's top line (`● Update(path)`) is drawn again with a tunnel
// link; Claude still draws the result under it.

export type Kind = 'file' | 'dir'
export type Env = { base: string; home: string }
export type Candidate = { path: string; line?: string; col?: string }
type Link = (c: Candidate) => string | null
export type Attachment = { path: string; size: number; isImage: boolean }
const SENDS = new Set(['SendUserFile', 'SendUserMessage'])

// Characters a path may hold here. No spaces, quotes or brackets, so prose
// around a path never joins it. A path is absolute, ~/ or ./, relative with a
// slash (`lib/`, `bin/m`), or a bare file name with an extension (`fig.png`);
// only one that exists gets a link.
const C = '[A-Za-z0-9._~+@%=,\\-]'
const PATH =
  `(?<![A-Za-z0-9._~+@%=,\\-/:\\\\])` +
  `((?:~|\\.{1,2})?(?:/${C}+)+/?|${C}+(?:(?:/${C}+)+/?|/)|[A-Za-z0-9_][A-Za-z0-9._+@=\\-]*\\.[A-Za-z][A-Za-z0-9]{0,9})` +
  `(?::(\\d+)(?::(\\d+))?)?`
const IN_TEXT = new RegExp(PATH, 'g')
const WHOLE = new RegExp(`^${PATH}$`)

// Spans left as written: inline code (checked whole, below), markdown links
// and images, autolinks, and bare URLs.
const SPANS = new RegExp(
  [
    '(`+)((?:(?!\\1)[^\\n])+?)\\1',
    '!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\)',
    '<[A-Za-z][A-Za-z0-9+.-]*:[^\\s>]*>',
    '\\b[A-Za-z][A-Za-z0-9+.-]*://[^\\s<>()]+',
  ].join('|'),
  'g',
)
// A code fence, also inside a list item or a quote. Only a bare fence closes.
const FENCE = /^[\s>]*(`{3,}|~{3,})(.*)$/

// The tunnel a `v` job on this node runs (`code tunnel --name NAME`), from the
// output of `pgrep -a -x code`. With several, the one `v` named for Claude's
// own job (tunnel-JOBID), else the last one listed.
export function tunnelName(lines: readonly string[], jobId: string): string | null {
  const names = lines.flatMap(line => / tunnel .*--name[= ](\S+)/.exec(line)?.[1] ?? [])
  return names.find(n => jobId !== '' && n === `tunnel-${jobId}`) ?? names.at(-1) ?? null
}

// A matched path, minus the dots and commas that end a sentence. `text` is
// the part of the match the link covers.
function candidate(m: RegExpMatchArray): { text: string; c: Candidate } | null {
  const path = m[2] === undefined ? m[1]!.replace(/[.,]+$/, '') : m[1]!
  // `/x` alone is more often a slash command than a path.
  if (path.startsWith('/') && path.split('/').filter(Boolean).length < 2) return null
  if (!/[A-Za-z0-9]/.test(path)) return null
  return { text: m[2] === undefined ? path : m[0], c: { path, line: m[2], col: m[3] } }
}

// Rewrites each path `link` returns a URL for; everything else is kept as is.
// Fenced code blocks, links, URLs and inline code that isn't a single path are
// left alone.
export function linkify(markdown: string, link: Link): string {
  let fence: string | null = null
  return markdown
    .split('\n')
    .map(line => {
      const f = FENCE.exec(line)
      if (fence !== null) {
        if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && f[2]!.trim() === '') fence = null
        return line
      }
      // A run of backticks with another on the line is inline code, not a fence.
      if (f && !(f[1]![0] === '`' && f[2]!.includes('`'))) {
        fence = f[1]!
        return line
      }
      return linkLine(line, link)
    })
    .join('\n')
}

function linkLine(line: string, link: Link): string {
  let out = ''
  let at = 0
  for (const m of line.matchAll(SPANS)) {
    out += linkText(line.slice(at, m.index), link)
    const code = m[2]
    const whole = code === undefined ? null : WHOLE.exec(code)
    const found = whole ? candidate(whole) : null
    const url = found && found.text === code ? link(found.c) : null
    out += url ? `[${m[0]}](${url})` : m[0]
    at = m.index! + m[0].length
  }
  return out + linkText(line.slice(at), link)
}

function linkText(text: string, link: Link): string {
  let out = ''
  let at = 0
  for (const m of text.matchAll(IN_TEXT)) {
    const found = candidate(m)
    const url = found ? link(found.c) : null
    if (!found || !url) continue
    out += `${text.slice(at, m.index)}[${found.text}](${url})`
    at = m.index! + found.text.length
  }
  return out + text.slice(at)
}

// Every path in `markdown` that linkify would consider.
export function candidates(markdown: string): Candidate[] {
  const all: Candidate[] = []
  linkify(markdown, c => {
    all.push(c)
    return null
  })
  return all
}

export function absolute(path: string, cwd: string, home: string): string {
  const full = path.startsWith('/') ? path : path.startsWith('~/') ? home + path.slice(1) : `${cwd}/${path}`
  const parts: string[] = []
  for (const part of full.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return '/' + parts.join('/')
}

// A file link needs a line: without one VS Code opens the path as a folder.
export function url(env: Env, abs: string, kind: Kind, c: Candidate): string {
  const path = abs
    .split('/')
    .map(s => encodeURIComponent(s).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase()))
    .join('/')
  if (kind === 'dir') return `${env.base}${path}?windowId=_blank`
  return `${env.base}${path}:${c.line ?? '1'}${c.col ? ':' + c.col : ''}`
}

// A sent file's path as Claude shows it: relative inside the working
// directory, else from ~ when under home.
export function shown(abs: string, cwd: string, home: string): string {
  if (abs.startsWith(cwd + '/')) return abs.slice(cwd.length + 1)
  if (home !== '' && abs.startsWith(home + '/')) return '~' + abs.slice(home.length)
  return abs
}

// A file size as Claude shows it: 97 bytes, 209.9KB, 3MB.
export function size(bytes: number): string {
  let n = bytes / 1024
  if (n < 1) return `${bytes} bytes`
  for (const unit of ['KB', 'MB']) {
    if (n < 1024) return `${n.toFixed(1).replace(/\.0$/, '')}${unit}`
    n /= 1024
  }
  return `${n.toFixed(1).replace(/\.0$/, '')}GB`
}

export type ToolRow = { name: string; path: string; note?: string; line?: string }

// The top line Claude draws for a Read, Write or Edit call, `name(path · note)`,
// or null for a row Claude draws another way (a plan file, an agent's output, a
// page range) or that names no absolute path.
export function toolRow(tool: string, input: unknown): ToolRow | null {
  const i = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const path = i.file_path
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  if (path.includes('/.claude/plans/') || path.endsWith('.output')) return null
  if (tool === 'Write') return { name: 'Write', path }
  if (tool === 'Edit') return { name: i.old_string === '' ? 'Create' : 'Update', path }
  if (tool !== 'Read' || i.pages !== undefined) return null
  const { offset, limit } = i
  if (offset === undefined && limit === undefined) return { name: 'Read', path }
  if (typeof offset !== 'number' || typeof limit !== 'number' || offset < 1 || limit < 1) return null
  return { name: 'Read', path, note: `lines ${offset}-${offset + limit - 1}`, line: String(offset) }
}

// `text` cut to `room` columns as Claude cuts a path on a folded tool row: the
// end of the folder part gives way to an ellipsis and the file name stays.
export function shorten(text: string, room: number): string {
  if (text.length <= room) return text
  const slash = text.lastIndexOf('/')
  const keep = room - 1 - (text.length - slash)
  if (slash > 0 && keep >= 1) return `${text.slice(0, keep)}…${text.slice(slash)}`
  return `…${text.slice(text.length - (room - 1))}`
}

// The tunnel, looked for once and again each minute until one is found. Rows
// drawn while a lookup runs wait for it: after /reload-plugins every row is
// drawn at once, and one that went ahead would keep its plain drawing.
type Tunnel = { env: Env | null; checkedAt: number; lookup?: Promise<Env | null> }
async function findTunnel($: EngineInterface, t: Tunnel, now: number): Promise<Env | null> {
  if (t.env === null && t.lookup === undefined && now - t.checkedAt > 60_000) {
    t.checkedAt = now
    t.lookup = lookTunnel($).finally(() => (t.lookup = undefined))
  }
  if (t.lookup !== undefined) t.env = await t.lookup
  return t.env
}

async function lookTunnel($: EngineInterface): Promise<Env | null> {
  const r = await $.process.run(
    ['sh', '-c', 'printf "%s\\n" "$HOME" "$SLURM_JOB_ID"; pgrep -a -u "$(id -u)" -x code'],
    { timeoutMs: 5_000 },
  )
  const [home = '', jobId = '', ...rest] = r.stdout.split('\n')
  const name = tunnelName(rest, jobId)
  return name === null ? null : { base: `vscode://vscode-remote/tunnel+${name}`, home }
}

// Paths are checked in a child shell, never with $.fs.stat. A stat on a
// network mount that has stopped answering never returns, and $.fs.stat holds
// one of the session's eight file threads while it waits, with no time limit:
// a few such paths freeze the session. A child that hangs is killed instead.
//
// Each path is checked in its own subshell, which prints `N d`, `N f` or `N -`
// for the Nth path. One still waiting after a second is killed and prints
// nothing. The timer writes to /dev/null so that a leftover `sleep` doesn't
// hold the output open.
export const PROBE = [
  'i=0; pids=',
  'for p do',
  '  i=$((i + 1))',
  '  ( if [ -d "$p" ]; then echo "$i d"; elif [ -f "$p" ]; then echo "$i f"; else echo "$i -"; fi ) &',
  '  pids="$pids $!"',
  'done',
  '( sleep 1; kill -9 $pids ) >/dev/null 2>&1 &',
  'timer=$!',
  'wait $pids 2>/dev/null',
  'kill "$timer" 2>/dev/null',
].join('\n')

// `kind` is null when the path is missing or gave no answer (`isSilent`).
type Known = { kind: Kind | null; at: number; isSilent: boolean }
// `asking` holds the paths a probe is out for, so rows drawn together share one
// answer. `last` is the latest probe; probes run one at a time, since after a
// restart every row is drawn at once.
export type Seen = { kinds: Map<string, Known>; asking: Map<string, Promise<void>>; last: Promise<void> }

// A missing path is asked about again after 30 s, as Claude may be about to
// write it. A silent one waits ten minutes: asking again costs the row a second.
const isDue = (known: Known | undefined, now: number) =>
  known === undefined || (known.kind === null && now - known.at > (known.isSilent ? 600_000 : 30_000))

async function probe($: EngineInterface, paths: readonly string[], now: number): Promise<Known[]> {
  // Run from / in case the working directory is itself on a stuck filesystem.
  const r = await $.process.run(['sh', '-c', PROBE, 'sh', ...paths], { cwd: '/', timeoutMs: 5_000 })
  const said = new Map(r.stdout.split('\n').map(line => line.split(' ') as [string, string]))
  return paths.map((_, i) => {
    const word = said.get(String(i + 1))
    return { kind: word === 'd' ? 'dir' : word === 'f' ? 'file' : null, at: now, isSilent: word === undefined }
  })
}

// Fills `seen.kinds` for `paths`, probing at most 200 that are due and not
// already being asked about.
export async function ask($: EngineInterface, seen: Seen, paths: readonly string[], now: number): Promise<void> {
  if (seen.kinds.size > 5_000) seen.kinds.clear()
  const due = paths.filter(p => !seen.asking.has(p) && isDue(seen.kinds.get(p), now)).slice(0, 200)
  if (due.length > 0) {
    const answered = seen.last
      .then(() => probe($, due, now))
      // A probe that fails or is killed whole leaves every path unanswered.
      .catch(() => due.map((): Known => ({ kind: null, at: now, isSilent: true })))
      .then(found => {
        due.forEach((p, i) => {
          seen.kinds.set(p, found[i]!)
          seen.asking.delete(p)
        })
      })
    seen.last = answered
    for (const p of due) seen.asking.set(p, answered)
  }
  await Promise.all(paths.map(p => seen.asking.get(p)))
}

// `markdown` with each path that exists drawn as a tunnel link, or as it was
// when there's no tunnel or anything fails.
async function linkedText($: EngineInterface, t: Tunnel, seen: Seen, markdown: string): Promise<string> {
  try {
    const now = await $.clock.now()
    const tunnel = await findTunnel($, t, now)
    if (tunnel === null) return markdown

    const cwd = await $.session.cwd()
    await ask($, seen, [...new Set(candidates(markdown).map(c => absolute(c.path, cwd, tunnel.home)))], now)

    return linkify(markdown, c => {
      const abs = absolute(c.path, cwd, tunnel.home)
      const kind = seen.kinds.get(abs)?.kind
      return kind ? url(tunnel, abs, kind, c) : null
    })
  } catch {
    return markdown
  }
}

export const register: Register = on => {
  const t: Tunnel = { env: null, checkedAt: -Infinity }
  const seen: Seen = { kinds: new Map(), asking: new Map(), last: Promise.resolve() }

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const text = await linkedText($, t, seen, e.props.text)
    return text === e.props.text ? next(e) : next({ ...e, props: { ...e.props, text } })
  })

  // A slash command's output, such as the audio file the speak mod's /speak
  // makes.
  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const text = await linkedText($, t, seen, e.props.text)
    return text === e.props.text ? next(e) : next({ ...e, props: { ...e.props, text } })
  })

  // Claude draws the caption with no files; the files follow as Claude would
  // list them, each existing one a tunnel link.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const output = e.props.output as { attachments?: Attachment[] } | undefined
    const files = output?.attachments
    if (e.surface !== 'terminal' || !SENDS.has(e.props.tool) || e.props.isErrored || !files?.length) return next(e)
    try {
      const now = await $.clock.now()
      const tunnel = await findTunnel($, t, now)
      if (tunnel === null) return next(e)
      const cwd = await $.session.cwd()
      await ask($, seen, [...new Set(files.map(f => f.path).filter(p => p.startsWith('/')))], now)
      const exists = files.map(f => seen.kinds.get(f.path)?.kind === 'file')

      const { Box, Text, Link } = $.ui.resolve(e)
      const rows = files.map((f, i) => {
        const label = shown(f.path, cwd, tunnel.home)
        return Text({
          children: [
            Text({ dimColor: true, children: `› ${f.isImage ? '[image]' : '[file]'} ` }),
            exists[i] ? Link({ href: url(tunnel, f.path, 'file', { path: f.path }), children: label }) : label,
            Text({ dimColor: true, children: ` (${size(f.size)})` }),
          ],
        })
      })
      const caption = await next({ ...e, props: { ...e.props, output: { ...output, attachments: [] } } })
      return Box({
        flexDirection: 'column',
        children: [caption, Box({ flexDirection: 'column', marginTop: 1, paddingLeft: 2, children: rows })],
      })
    } catch {
      return next(e)
    }
  })

  // The calls of a group of reads that Claude has unfolded into rows
  // (--verbose, or ctrl+o outside fullscreen). Such a row holds its own result,
  // so it keeps Claude's drawing. The group is drawn before its rows.
  const grouped = new Set<string>()
  on('ui.render', { component: 'ToolGroup' }, ($, e, next) => {
    if (e.props.isExpanded) {
      if (grouped.size > 5_000) grouped.clear()
      for (const call of e.props.calls) if (call.tool_use_id !== undefined) grouped.add(call.tool_use_id)
    }
    return next(e)
  })

  // Running, failed and stopped calls keep Claude's row. The path isn't
  // checked: the call that just read or wrote it found it. Folded, the label is
  // the path as `shown` gives it, cut to one line; in ctrl+o it is whole.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { isRunning, isErrored, isInterrupted, isExpanded } = e.props
    const row = toolRow(e.props.tool, e.props.input)
    if (e.surface !== 'terminal' || row === null || isRunning || isErrored || isInterrupted) return next(e)
    if (grouped.has(e.props.tool_use_id)) return next(e)
    try {
      const tunnel = await findTunnel($, t, await $.clock.now())
      if (tunnel === null) return next(e)
      const note = row.note === undefined ? '' : ` · ${row.note}`
      let label = row.path
      if (isExpanded !== true) {
        const columns = e.viewport?.columns
        const room = columns === undefined ? 0 : columns - `● ${row.name}()`.length - note.length
        if (room < 8) return next(e)
        label = shorten(shown(row.path, await $.session.cwd(), tunnel.home), room)
      }

      const { Box, Text, Link } = $.ui.resolve(e)
      const href = url(tunnel, row.path, 'file', { path: row.path, line: row.line })
      const path = Link({ href, children: label })
      // The name keeps its width; a long path wraps beside it.
      return Box({
        flexDirection: 'row',
        children: [
          Box({
            flexShrink: 0,
            children: Text({ children: [Text({ color: 'success', children: '● ' }), Text({ bold: true, children: row.name })] }),
          }),
          Text({ children: ['(', path, note, ')'] }),
        ],
      })
    } catch {
      return next(e)
    }
  })
}
