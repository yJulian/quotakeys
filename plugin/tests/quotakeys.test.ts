import { expect, mock, test } from 'claude-code/testing'
import {
  drawBlank,
  drawLimits,
  drawTestPattern,
  formatDelta,
  formatRemaining,
  measurePace,
  toBase64,
  WINDOW_MS,
} from '../hooks/draw.js'
import { mergeLimits } from '../hooks/register.js'

const at = (ms: number) => new Date(ms).toISOString()
const HOUR = 3_600_000

/** Stands in for the keyboard and Claude Code; records every image sent. */
function stub(on: any, stored: Record<string, unknown> = {}) {
  const oled = { isConnected: true, images: [] as string[], delay: undefined as Promise<void> | undefined }
  const clock = mock.clock(on)
  mock.store(on, stored)
  on('process.run', async ($: any, e: any) => {
    const { delay } = oled
    oled.delay = undefined
    await delay
    if (!oled.isConnected) return { value: { exitCode: 1, stdout: '', stderr: 'No keyboard' } }
    oled.images.push(e.argv.at(-1))
    return { value: { exitCode: 0, stdout: 'Apex Pro (1038:1610)\r\n', stderr: '' } }
  })
  on('command.register', () => ({ value: undefined }))
  on('session.start', () => ({ cwd: '/work' }))
  on('session.measure', ($: any, e: any) => ({ changed: e.changed }))
  on('session.end', ($: any, e: any) => ({ sessionId: e.sessionId }))
  return { oled, clock }
}

const START = { surface: 'desktop', isInteractive: true, cwd: '/work' } as const

test('measurements end up as an image on the OLED', async ($, on) => {
  const { oled, clock } = stub(on)
  await $.session.start(START)
  await clock.advance(10_000)
  const rateLimits = [
    { kind: 'five_hour', percentUsed: 58, resetsAt: at(2 * HOUR) },
    { kind: 'seven_day', percentUsed: 31, resetsAt: at(100 * HOUR) },
  ]
  await $.session.measure({ context: {} as any, rateLimits, changed: ['context', 'rateLimits'] })
  await clock.advance(10_000)
  const expected = drawLimits({ five_hour: rateLimits[0], seven_day: rateLimits[1] }, 20_000)
  expect(expected).toHaveLength(640)
  expect(oled.images.at(-1)).toBe(toBase64(expected))
})

test('an unchanged image is sent only once a minute', async ($, on) => {
  const { oled, clock } = stub(on)
  await $.session.start(START)
  await clock.advance(50_000)
  expect(oled.images).toHaveLength(1)
  await clock.advance(20_000)
  expect(oled.images).toHaveLength(2)
})

test('/oled test shows the test pattern, then the limits again', async ($, on) => {
  const { oled, clock } = stub(on)
  await $.session.start(START)
  const answer = await $.command.run({ command: 'oled', args: 'test' })
  expect(answer.text).toMatch(/Test pattern sent to Apex Pro \(1038:1610\)/)
  expect(oled.images.at(-1)).toBe(toBase64(drawTestPattern()))
  await clock.advance(20_000)
  expect(oled.images.at(-1)).toBe(toBase64(drawLimits({}, 0)))
})

test('/oled reports a missing keyboard', async ($, on) => {
  const { oled } = stub(on)
  oled.isConnected = false
  const answer = await $.command.run({ command: 'oled', args: '' })
  expect(answer.text).toBe('OLED not reachable: No keyboard')
})

const end = (reason: string) => ({ reason, sessionId: 's', resume: { id: 's' } }) as any
const BLANK = toBase64(drawBlank())

test('ending the last session clears the OLED', async ($, on) => {
  const { oled, clock } = stub(on, { sessions: { crashed: -60_000 } })
  await $.session.start(START)
  await clock.advance(10_000)
  await $.session.end(end('prompt_input_exit'))
  expect(oled.images.at(-1)).toBe(BLANK)
  await clock.advance(120_000)
  expect(oled.images.at(-1)).toBe(BLANK)
})

test('a send still in progress does not overwrite the blank image', async ($, on) => {
  const { oled, clock } = stub(on)
  let finish = () => {}
  oled.delay = new Promise((resolve) => (finish = resolve))
  await $.session.start(START)
  await clock.advance(1_000)
  const ended = $.session.end(end('prompt_input_exit'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  finish()
  await ended
  expect(oled.images).toHaveLength(3)
  expect(oled.images[1]).not.toBe(BLANK)
  expect(oled.images[2]).toBe(BLANK)
})

test('the image stays while another session is running', async ($, on) => {
  const { oled, clock } = stub(on, { sessions: { other: 0 } })
  await $.session.start(START)
  await clock.advance(10_000)
  await $.session.end(end('prompt_input_exit'))
  expect(oled.images).not.toContain(BLANK)
})

test('/clear does not clear the OLED', async ($, on) => {
  const { oled, clock } = stub(on)
  await $.session.start(START)
  await clock.advance(10_000)
  await $.session.end(end('clear'))
  expect(oled.images).not.toContain(BLANK)
})

test('old values from an idle session do not overwrite newer ones', () => {
  const stored = { seven_day: { percentUsed: 40, resetsAt: at(100 * HOUR) } }
  const older = [{ kind: 'seven_day', percentUsed: 30, resetsAt: at(100 * HOUR) }]
  expect(mergeLimits(stored, older, false).seven_day.percentUsed).toBe(40)
  expect(mergeLimits(stored, older, true).seven_day.percentUsed).toBe(30)
  const nextWindow = [{ kind: 'seven_day', percentUsed: 1, resetsAt: at(268 * HOUR) }]
  expect(mergeLimits(stored, nextWindow, false).seven_day.percentUsed).toBe(1)
})

test('shows 0% after the reset', () => {
  const expired = { five_hour: { percentUsed: 80, resetsAt: at(HOUR) } }
  const reset = { five_hour: { percentUsed: 0 } }
  expect(drawLimits(expired, 2 * HOUR)).toEqual(drawLimits(reset, 2 * HOUR))
})

test('time left fits in five characters', () => {
  expect(formatRemaining(167 * HOUR)).toBe('6d23h')
  expect(formatRemaining(2 * HOUR + 13 * 60_000)).toBe('2h13')
  expect(formatRemaining(42 * 60_000)).toBe('42m')
})

test('pace compares usage with elapsed time', () => {
  // After 2 of 5 hours, 40% of the time has elapsed.
  const pace = (percentUsed: number) =>
    measurePace({ percentUsed, resetsAt: at(3 * HOUR) }, WINDOW_MS.five_hour, 0)
  expect(formatDelta(pace(58).delta)).toBe('+18')
  expect(formatDelta(pace(25).delta)).toBe('-15')
  expect(formatDelta(pace(40).delta)).toBe('±0')
  expect(measurePace({ percentUsed: 58, resetsAt: at(HOUR) }, WINDOW_MS.five_hour, 2 * HOUR)).toBeUndefined()
})
