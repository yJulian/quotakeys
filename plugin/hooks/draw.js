// Draws the display as a 1-bit image for the OLED (128 x 40, MSB first).

export const WIDTH = 128
export const HEIGHT = 40
export const WARN_PERCENT = 90

/** Length of each limit's window; also the list of limits shown. */
export const WINDOW_MS = {
  five_hour: 5 * 3_600_000,
  seven_day: 7 * 24 * 3_600_000,
}

const GLYPH_WIDTH = 5
const ADVANCE = GLYPH_WIDTH + 1

// 5 x 7 pixels per glyph, one number per row, highest of the 5 bits on the left.
const FONT = {
  0: [14, 17, 19, 21, 25, 17, 14],
  1: [4, 12, 4, 4, 4, 4, 14],
  2: [14, 17, 1, 2, 4, 8, 31],
  3: [31, 2, 4, 2, 1, 17, 14],
  4: [2, 6, 10, 18, 31, 2, 2],
  5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14],
  7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 2, 12],
  h: [16, 16, 22, 25, 17, 17, 17],
  d: [1, 1, 13, 19, 17, 17, 15],
  m: [0, 0, 26, 21, 21, 17, 17],
  '%': [24, 25, 2, 4, 8, 19, 3],
  '-': [0, 0, 0, 31, 0, 0, 0],
}

function fillRect(pixels, x, y, width, height, value = 1) {
  for (let row = y; row < y + height; row++) {
    pixels.fill(value, row * WIDTH + x, row * WIDTH + x + width)
  }
}

function drawText(pixels, text, x, y) {
  for (const char of text) {
    FONT[char].forEach((bits, row) => {
      for (let col = 0; col < GLYPH_WIDTH; col++) {
        if (bits & (16 >> col)) pixels[(y + row) * WIDTH + x + col] = 1
      }
    })
    x += ADVANCE
  }
}

/** Like drawText, but the text ends at x = right. */
function drawTextRight(pixels, text, right, y) {
  drawText(pixels, text, right - (text.length * ADVANCE - 1), y)
}

/** Time left in at most five characters: 6d23h, 2h13 or 42m. */
export function formatRemaining(ms) {
  const minutes = Math.ceil(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return `${Math.floor(hours / 24)}d${hours % 24}h`
  if (hours >= 1) return `${hours}h${String(minutes % 60).padStart(2, '0')}`
  return `${minutes}m`
}

/**
 * Compares usage with time: the share of the window that has elapsed, and how
 * far usage is ahead of it, both in percent. A positive delta means the limit
 * will be reached before the reset at this pace.
 */
export function measurePace({ percentUsed, resetsAt }, windowMs, now) {
  const left = Date.parse(resetsAt) - now
  if (!(left > 0)) return undefined
  const elapsed = 100 * Math.max(0, 1 - left / windowMs)
  return { elapsed, delta: Math.round(percentUsed - elapsed) }
}

export function formatDelta(delta) {
  if (delta === 0) return '±0'
  return delta > 0 ? `+${delta}` : `${delta}`
}

function drawRow(pixels, top, label, limit, windowMs, now) {
  const resetsAt = limit?.resetsAt ? Date.parse(limit.resetsAt) : NaN
  // After the reset the old value no longer applies, even if no new one has arrived.
  const isExpired = resetsAt <= now
  const percent = isExpired ? 0 : limit?.percentUsed
  const hasValue = percent !== undefined
  const pace = limit && measurePace(limit, windowMs, now)

  const textY = top + 1
  drawText(pixels, label, 1, textY)
  drawText(pixels, pace ? formatRemaining(resetsAt - now) : '--', 19, textY)
  drawTextRight(pixels, hasValue ? `${Math.round(percent)}%` : '--', WIDTH - 1, textY)

  const bar = { x: 1, y: top + 10, width: WIDTH - 2, height: 8 }
  const inner = bar.width - 4
  fillRect(pixels, bar.x, bar.y, bar.width, bar.height)
  fillRect(pixels, bar.x + 1, bar.y + 1, bar.width - 2, bar.height - 2, 0)
  if (hasValue) {
    const filled = Math.round((inner * Math.min(percent, 100)) / 100)
    fillRect(pixels, bar.x + 2, bar.y + 2, filled, bar.height - 4)
  }
  if (pace) {
    // Marker at the point an even pace would have reached by now.
    const x = bar.x + 2 + Math.round(((inner - 1) * pace.elapsed) / 100)
    fillRect(pixels, x - 1, bar.y + 1, 3, bar.height - 2, 0)
    fillRect(pixels, x, bar.y, 1, bar.height)
  }

  if (hasValue && percent >= WARN_PERCENT) {
    for (let i = top * WIDTH; i < (top + HEIGHT / 2) * WIDTH; i++) pixels[i] ^= 1
  }
}

function pack(pixels) {
  const bytes = new Array(pixels.length / 8).fill(0)
  pixels.forEach((on, i) => {
    if (on) bytes[i >> 3] |= 128 >> (i & 7)
  })
  return bytes
}

/** Image with both limits. A missing limit is shown as "--". */
export function drawLimits(limits, now) {
  const pixels = new Uint8Array(WIDTH * HEIGHT)
  drawRow(pixels, 0, '5h', limits.five_hour, WINDOW_MS.five_hour, now)
  drawRow(pixels, HEIGHT / 2, '7d', limits.seven_day, WINDOW_MS.seven_day, now)
  return pack(pixels)
}

export function drawBlank() {
  return pack(new Uint8Array(WIDTH * HEIGHT))
}

/** Checkerboard with a border, for checking the connection to the keyboard. */
export function drawTestPattern() {
  const pixels = new Uint8Array(WIDTH * HEIGHT)
  for (let i = 0; i < pixels.length; i++) {
    const x = i % WIDTH
    const y = Math.floor(i / WIDTH)
    const isEdge = x === 0 || y === 0 || x === WIDTH - 1 || y === HEIGHT - 1
    pixels[i] = isEdge || (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? 1 : 0
  }
  return pack(pixels)
}

export function toBase64(bytes) {
  return btoa(String.fromCharCode(...bytes))
}
