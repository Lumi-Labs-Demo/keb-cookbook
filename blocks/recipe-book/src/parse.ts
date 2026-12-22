export type IngredientItem =
  | { kind: "header"; text: string }
  | { kind: "item"; amount: string; name: string }

export type StepItem = { kind: "header"; text: string } | { kind: "step"; text: string }

const BULLET = /^\s*(?:[-*•▪◦]|\[[ xX]?\]|\d+[.)](?=\s))\s*/
const QTY =
  "(?:\\d*\\.\\d+|\\d+\\s+\\d+\\s*\\/\\s*\\d+|\\d+[½¼¾⅓⅔⅛⅜⅝⅞]|\\d+(?:[.,]\\d+)?(?:\\s*\\/\\s*\\d+)?|[½¼¾⅓⅔⅛⅜⅝⅞])(?:\\s*(?:-|–|to)\\s*(?:\\d+(?:[.,]\\d+)?|[½¼¾⅓⅔]))?"
const UNIT =
  "(?:kg|mg|g|ml|dl|cl|l|tsps?|teaspoons?|tbsps?|tbs|tbl|tablespoons?|cups?|c\\.|oz|ounces?|lbs?|pounds?|pints?|quarts?|cloves?|handfuls?|pinch(?:es)?|dash(?:es)?|cans?|jars?|slices?|pieces?|bunch(?:es)?|sprigs?|sticks?|stalks?|heads?|packets?|large|medium|small)\\.?"
const VAGUE_RE =
  /^((?:a|an|one)\s+(?:small\s+|large\s+|big\s+|generous\s+)?(?:pinch|dash|handful|splash|few|couple|sprig|knob|drizzle|squeeze|little|bit|sprinkle)(?:\s+(?:sprigs|leaves|drops))?)(?:\s+of)?\s+(.+)$/i
const AMOUNT_RE = new RegExp(`^(${QTY}(?:\\s*${UNIT}(?=[\\s(]))?(?:\\s*\\([^)]{1,24}\\))?)\\s+(.+)$`, "i")

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const isHeader = (line: string) => line.length <= 60 && /^[^:]+:\s*$/.test(line)

export function parseIngredients(text: string): IngredientItem[] {
  const out: IngredientItem[] = []
  let inSection = false
  let blankSinceItem = false
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(BULLET, "").trim()
    if (!line) {
      if (inSection && out.length && out[out.length - 1].kind === "item") blankSinceItem = true
      continue
    }
    if (isHeader(line)) {
      out.push({ kind: "header", text: line.replace(/:\s*$/, "").trim() })
      inSection = true
      blankSinceItem = false
      continue
    }
    // Items after a blank line that follows a section are no longer part of it.
    if (blankSinceItem) {
      out.push({ kind: "header", text: "" })
      inSection = false
      blankSinceItem = false
    }
    const sep = line.match(/^(.{1,18}?)\s*(\t|\s\|\s|\s[-—–:]\s)\s*(.+)$/)
    // Dash/colon separators only count when the left side looks like a quantity ("3 cups - oats"),
    // so "Parmesan - grated" stays one ingredient.
    const looksLikeQty = (t: string) => /^(?:[\d.½¼¾⅓⅔⅛⅜⅝⅞]|(?:a|an|one|to taste|pinch|handful|dash|splash)\b)/i.test(t.trim())
    if (sep && (/[\t|]/.test(sep[2]) || looksLikeQty(sep[1]))) {
      out.push({ kind: "item", amount: sep[1].trim(), name: cap(sep[3].trim()) })
      continue
    }
    // "…, to taste" — keep any real amount; otherwise use "To taste" as the amount.
    const taste = line.match(/^(.+?),?\s+to taste\.?$/i)
    const body = taste ? taste[1] : line
    const suffix = taste ? ", to taste" : ""
    const m = body.match(AMOUNT_RE)
    if (m) {
      out.push({ kind: "item", amount: m[1].trim(), name: cap(m[2].trim().replace(/^of\s+/i, "")) + suffix })
      continue
    }
    // "A pinch of chili flakes" → "A pinch" | "Chili flakes"
    const vague = body.match(VAGUE_RE)
    if (vague) {
      out.push({ kind: "item", amount: cap(vague[1].trim()), name: cap(vague[2].trim()) + suffix })
      continue
    }
    if (taste) {
      out.push({ kind: "item", amount: "To taste", name: cap(body) })
      continue
    }
    // "Zest of 1/2 lemon", "The juice of 1 lime", etc. — no quantity column.
    out.push({ kind: "item", amount: "", name: cap(body.replace(/^the\s+/i, "")) })
  }
  return out
}

const STEP_MARK = /^\s*(?:step\s*\d+\s*[:.)\-–]?|\d+\s*[.)]|[-*•])\s*/i
const STEP_ONLY = /^\s*step\s*\d+\s*[:.)\-–]?\s*$/i

function cleanStep(s: string) {
  return s.replace(STEP_MARK, "").replace(/\s+/g, " ").trim()
}

/**
 * Accepts either one step per line or pasted paragraphs (blank line between steps).
 * Inline numbering like "1. Do this 2. Do that" is split too.
 */
export function parseSteps(text: string): StepItem[] {
  const norm = text.replace(/\r\n?/g, "\n").trim()
  if (!norm) return []
  const chunks: string[] = []
  const hasParagraphs = /\n[ \t]*\n/.test(norm)

  if (hasParagraphs) {
    for (const block of norm.split(/\n[ \t]*\n+/)) {
      let lines = block.split("\n").map(l => l.trim()).filter(Boolean)
      if (lines.length === 0) continue
      if (lines.length > 1 && (isHeader(lines[0]) || STEP_ONLY.test(lines[0]))) {
        if (isHeader(lines[0])) chunks.push(lines[0])
        lines = lines.slice(1)
      }
      const allNumbered = lines.length > 1 && lines.every(l => /^\s*(?:\d+\s*[.)]|step\s*\d+)/i.test(l))
      if (allNumbered) chunks.push(...lines)
      else chunks.push(lines.join(" "))
    }
  } else {
    const lines = norm.split("\n").map(l => l.trim()).filter(Boolean)
    for (let i = 0; i < lines.length; i++) {
      // "Step 1" on its own line followed by its text.
      if (STEP_ONLY.test(lines[i]) && i + 1 < lines.length) continue
      chunks.push(lines[i])
    }
  }

  const out: StepItem[] = []
  for (const chunk of chunks) {
    if (isHeader(chunk.trim()) && !/[.!?]\s/.test(chunk)) {
      out.push({ kind: "header", text: chunk.trim().replace(/:\s*$/, "") })
      continue
    }
    // Split inline numbering inside a long pasted paragraph.
    const parts = chunk.split(/\s+(?=(?:\d{1,2}[.)]|step\s*\d+[:.)]?)\s+[A-Z])/i)
    for (const part of parts) {
      const t = cleanStep(part)
      if (t) out.push({ kind: "step", text: t })
    }
  }
  return out
}

/* ---------- scaling ---------- */
const UNICODE_FRACTIONS: Record<string, number> = { "½": 1 / 2, "¼": 1 / 4, "¾": 3 / 4, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 1 / 8, "⅜": 3 / 8, "⅝": 5 / 8, "⅞": 7 / 8 }
const FRACTION_CHARS = "½¼¾⅓⅔⅛⅜⅝⅞"
const NUM = `(?:\\d+\\s+\\d+\\s*\\/\\s*\\d+|\\d+[${FRACTION_CHARS}]|\\d+\\s*\\/\\s*\\d+|\\d*\\.\\d+|\\d+(?:,\\d+)?|[${FRACTION_CHARS}])`
const LEAD_RE = new RegExp(`^(${NUM})(?:(\\s*(?:-|–|to)\\s*)(${NUM}))?`)
const METRIC_RE = /^\s*(?:kg|mg|g|ml|dl|cl|l|grams?|kilograms?|millilit(?:er|re)s?|lit(?:er|re)s?)\b/i

function toNumber(s: string): number {
  const t = s.trim()
  let m = t.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/)
  if (m) return +m[1] + +m[2] / +m[3]
  m = t.match(/^(\d+)\s*\/\s*(\d+)$/)
  if (m) return +m[1] / +m[2]
  m = t.match(new RegExp(`^(\\d*)([${FRACTION_CHARS}])$`))
  if (m) return (m[1] ? +m[1] : 0) + UNICODE_FRACTIONS[m[2]]
  return parseFloat(t.replace(",", "."))
}

const NICE: [number, string][] = [[0, ""], [1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [3 / 8, "⅜"], [1 / 2, "½"], [5 / 8, "⅝"], [2 / 3, "⅔"], [3 / 4, "¾"], [7 / 8, "⅞"], [1, ""]]

function trimDecimal(n: number): string {
  const digits = n >= 100 ? 0 : n >= 10 ? 1 : 2
  return String(+n.toFixed(digits))
}

export function formatQuantity(n: number, metric: boolean): string {
  if (!isFinite(n) || n <= 0) return "0"
  if (metric) return trimDecimal(n)
  const whole = Math.floor(n)
  const frac = n - whole
  let best = NICE[0]
  for (const c of NICE) if (Math.abs(frac - c[0]) < Math.abs(frac - best[0])) best = c
  // Large amounts or awkward fractions read better as decimals.
  if (Math.abs(frac - best[0]) > 0.04 || (whole >= 20 && best[1])) return trimDecimal(n)
  const w = best[0] === 1 ? whole + 1 : whole
  if (!best[1]) return String(w)
  return w ? `${w}${best[1]}` : best[1]
}

/** Multiplies the leading quantity (or range) of an amount like "1 1/2 cups" or "2-3 cloves". */
export function scaleAmount(amount: string, factor: number): string {
  if (factor === 1 || !amount) return amount
  const m = amount.match(LEAD_RE)
  if (!m) return amount
  const rest = amount.slice(m[0].length)
  const metric = METRIC_RE.test(rest) || /\d\.\d/.test(m[1])
  const a = formatQuantity(toNumber(m[1]) * factor, metric)
  const b = m[3] ? m[2] + formatQuantity(toNumber(m[3]) * factor, metric) : ""
  // Keep "1½cups"-style text readable after a unicode fraction.
  return a + b + rest
}

export function formatFactor(f: number): string {
  if (f === 0.5) return "½"
  if (f === 0.25) return "¼"
  if (f === 1.5) return "1½"
  return String(+f.toFixed(2))
}
