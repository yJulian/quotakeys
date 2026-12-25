import { drawBlank, drawLimits, drawTestPattern, formatDelta, measurePace, toBase64, WINDOW_MS } from './draw.js'

// After this time even an unchanged image is sent again, in case the keyboard
// replaced it with its own or was plugged in again.
const RESEND_MS = 60_000
const TICK_MS = 10_000
const TEST_MS = 15_000

// A session that has not checked in for this long counts as ended.
const SESSION_TIMEOUT_MS = 35_000

// Identifies this session. Unlike $.session.id(), it survives /clear.
const INSTANCE = crypto.randomUUID()

let timer
let testUntil = 0
let hasEnded = false
// Images that refresh is currently sending.
const sending = new Set()

/** Writes an image to the OLED and returns the keyboard's name. */
async function show($, image) {
  const { exitCode, stdout, stderr } = await $.process.run([
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    `${$.plugin.root}/scripts/oled.ps1`,
    '-Image',
    image,
  ])
  if (exitCode !== 0) throw new Error(stderr.trim() || `oled.ps1 exited with code ${exitCode}`)
  return stdout.trim()
}

/**
 * Brings the OLED up to date. Errors stay silent, because Claude Code should
 * keep working normally without the keyboard.
 *
 * All sessions share the "sent" entry, so only one of them sends the image, and
 * only when it has changed or RESEND_MS has passed.
 */
async function refresh($) {
  try {
    const now = await $.clock.now()
    if (hasEnded || now < testUntil) return
    const image = toBase64(drawLimits((await $.store.get('limits')) ?? {}, now))
    const { value: sent, version } = await $.store.get('sent', { isVersioned: true })
    if (sent?.image === image && now - sent.at < RESEND_MS) return
    const claim = await $.store.set('sent', { image, at: now }, { ifVersion: version })
    if (!claim.isSet || hasEnded) return
    const task = show($, image)
    sending.add(task)
    await task.finally(() => sending.delete(task))
  } catch {
    // The next attempt follows after RESEND_MS or with the next new image.
  }
}

/** Returns the other sessions still running, as id and last check-in time. */
async function otherSessions($, now) {
  const sessions = Object.entries((await $.store.get('sessions')) ?? {})
  return Object.fromEntries(
    sessions.filter(([id, seen]) => id !== INSTANCE && now - seen < SESSION_TIMEOUT_MS),
  )
}

async function tick($) {
  if (hasEnded) return
  try {
    const now = await $.clock.now()
    await $.store.set('sessions', { ...(await otherSessions($, now)), [INSTANCE]: now })
  } catch {
    // The store is locked right now. The next tick checks the session in again.
  }
  await refresh($)
}

/**
 * Signs this session off and clears the OLED if no other one is running.
 * Claude Code allows only about 1.5 seconds for this on exit.
 */
async function signOff($) {
  hasEnded = true
  timer?.cancel()
  const others = await otherSessions($, await $.clock.now())
  await $.store.set('sessions', others)
  if (Object.keys(others).length > 0) return
  await $.store.set('sent', null)
  const blank = toBase64(drawBlank())
  const unfinished = [...sending]
  await show($, blank)
  if (unfinished.length > 0) {
    // An older image may have arrived after the blank one.
    await Promise.allSettled(unfinished)
    await show($, blank)
  }
}

/**
 * Merges new measurements into the state shared by all sessions.
 *
 * Values are only sure to be current right after a response (isFresh). Otherwise
 * an idle session may report old ones. In that case the higher value wins, since
 * usage only goes up within a window.
 */
export function mergeLimits(stored, measured, isFresh) {
  const merged = { ...stored }
  for (const { kind, percentUsed, resetsAt } of measured) {
    if (!(kind in WINDOW_MS)) continue
    const old = merged[kind]
    const reset = Date.parse(resetsAt)
    const oldReset = Date.parse(old?.resetsAt)
    const isOlder = reset < oldReset || (reset === oldReset && percentUsed < old.percentUsed)
    if (isFresh || !isOlder) merged[kind] = { percentUsed, resetsAt }
  }
  return merged
}

function describe(limits, kind, now) {
  const limit = limits[kind]
  if (!limit) return 'no data yet'
  const pace = measurePace(limit, WINDOW_MS[kind], now)
  return `${limit.percentUsed}%` + (pace ? ` (pace ${formatDelta(pace.delta)})` : '')
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    timer?.cancel()
    hasEnded = false
    timer = $.clock.every(TICK_MS, () => tick($))
    tick($)
    await $.command.register({
      name: 'oled',
      description: 'OLED display status; "/oled test" shows a test pattern',
      argumentHint: '[test]',
    })
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (e.rateLimits.length > 0) {
      const isFresh = e.changed.includes('context') || e.changed.includes('cost')
      const stored = (await $.store.get('limits')) ?? {}
      await $.store.set('limits', mergeLimits(stored, e.rateLimits, isFresh))
      refresh($)
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // After /clear and /resume, Claude Code carries on with another session.
    if (e.reason !== 'clear' && e.reason !== 'resume') {
      try {
        await signOff($)
      } catch {
        // Without a keyboard there is nothing to clear.
      }
    }
    return next(e)
  })

  on('command.run', { command: 'oled' }, async ($, e) => {
    const now = await $.clock.now()
    const isTest = e.args.trim() === 'test'
    testUntil = isTest ? now + TEST_MS : 0
    const limits = (await $.store.get('limits')) ?? {}
    let text
    try {
      const keyboard = await show($, toBase64(isTest ? drawTestPattern() : drawLimits(limits, now)))
      // The OLED no longer shows what "sent" says, so the next tick sends again.
      // null rather than undefined, because the store only takes JSON values.
      await $.store.set('sent', null)
      text = isTest
        ? `Test pattern sent to ${keyboard}. The OLED should show a checkerboard.`
        : `${keyboard} connected. 5h: ${describe(limits, 'five_hour', now)}, week: ${describe(limits, 'seven_day', now)}.`
    } catch (error) {
      text = `OLED not reachable: ${error.message}`
    }
    return { text, isTextDisplayOnly: true }
  })
}
