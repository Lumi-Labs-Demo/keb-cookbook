import { writeJpegGainMap, type EncodingResult } from "hdrify"
import { useEffect, useState } from "react"

/* Renders a recipe tile (tint + native emoji) as an Ultra HDR JPEG with a gain map.
   The SDR base matches the normal look; HDR screens brighten the emoji ~4x and the tint ~1.7x. */

const TINT_HEX: Record<string, string> = {
  rose: "#FFA894", sage: "#8CE6BD", butter: "#FFDB66", sky: "#9AD6FF", lilac: "#CDB2FF",
}
const SIZE = 192 // px; drawn at 3x for crisp retina tiles
const EMOJI_BOOST = 4
const TINT_BOOST = 1.7
const cache = new Map<string, Promise<string | null>>()

function encode(tint: string, emoji: string): Promise<string | null> {
  return new Promise(resolve => {
    const run = () => {
      try {
        const bg = document.createElement("canvas"); bg.width = bg.height = SIZE
        const fg = document.createElement("canvas"); fg.width = fg.height = SIZE
        const b = bg.getContext("2d", { willReadFrequently: true })!
        const f = fg.getContext("2d", { willReadFrequently: true })!
        f.textAlign = "center"; f.textBaseline = "middle"
        f.font = `${Math.round(SIZE * 0.52)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`
        f.fillText(emoji, SIZE / 2, SIZE * 0.54)
        b.fillStyle = TINT_HEX[tint] ?? TINT_HEX.lilac
        b.fillRect(0, 0, SIZE, SIZE)
        b.drawImage(fg, 0, 0)
        const sdr = b.getImageData(0, 0, SIZE, SIZE).data
        const alpha = f.getImageData(0, 0, SIZE, SIZE).data
        const gainMap = new Uint8ClampedArray(sdr.length)
        const maxLog = Math.log2(EMOJI_BOOST)
        for (let i = 0; i < sdr.length; i += 4) {
          const a = alpha[i + 3] / 255
          // brighter emoji pixels glow more; dark outlines stay grounded
          const lum = (0.2126 * sdr[i] + 0.7152 * sdr[i + 1] + 0.0722 * sdr[i + 2]) / 255
          const emojiGain = 1 + (EMOJI_BOOST - 1) * Math.min(1, 0.35 + lum)
          const g = TINT_BOOST + (emojiGain - TINT_BOOST) * a
          const v = Math.round((Math.log2(g) / maxLog) * 255)
          gainMap[i] = gainMap[i + 1] = gainMap[i + 2] = v
          gainMap[i + 3] = 255
        }
        const result: EncodingResult = {
          sdr: new Uint8ClampedArray(sdr), gainMap, width: SIZE, height: SIZE,
          metadata: {
            gamma: [1, 1, 1], hdrCapacityMin: 0, hdrCapacityMax: maxLog,
            offsetSdr: [1 / 64, 1 / 64, 1 / 64], offsetHdr: [1 / 64, 1 / 64, 1 / 64],
            gainMapMin: [0, 0, 0], gainMapMax: [maxLog, maxLog, maxLog],
          },
        }
        const bytes = writeJpegGainMap(result, { quality: 92 })
        let bin = ""
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        resolve(`data:image/jpeg;base64,${btoa(bin)}`) // blob: URLs are blocked by the block's CSP
      } catch (e) {
        console.warn("HDR tile failed", e)
        resolve(null)
      }
    }
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback
    idle ? idle(run) : setTimeout(run, 0)
  })
}

export function HdrTile({ tint, emoji }: { tint: string; emoji: string }) {
  const key = `${tint}|${emoji}`
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    if (!cache.has(key)) cache.set(key, encode(tint, emoji))
    void cache.get(key)!.then(u => { if (live) setSrc(u) })
    return () => { live = false }
  }, [key, tint, emoji])
  return (
    <span className={`tile ${tint}${src && !failed ? " hdr" : ""}`} aria-hidden="true">
      {src && !failed ? <img src={src} alt="" draggable={false} onError={() => setFailed(true)} /> : emoji}
    </span>
  )
}

// Share one Ultra HDR mint background across all cooked badges. The SVG check
// stays above the image, so its dark stroke remains legible on HDR displays.
let cookedBackground: Promise<string | null> | undefined

function encodeCookedBackground(): Promise<string | null> {
  return new Promise(resolve => {
    const run = () => {
      try {
        const size = 64
        const sdr = new Uint8ClampedArray(size * size * 4)
        const gainMap = new Uint8ClampedArray(size * size * 4)
        for (let i = 0; i < sdr.length; i += 4) {
          sdr[i] = 79; sdr[i + 1] = 219; sdr[i + 2] = 158; sdr[i + 3] = 255
          gainMap[i] = gainMap[i + 1] = gainMap[i + 2] = gainMap[i + 3] = 255
        }
        const result: EncodingResult = {
          sdr, gainMap, width: size, height: size,
          metadata: {
            gamma: [1, 1, 1], hdrCapacityMin: 0, hdrCapacityMax: 1,
            offsetSdr: [1 / 64, 1 / 64, 1 / 64], offsetHdr: [1 / 64, 1 / 64, 1 / 64],
            gainMapMin: [0, 0, 0], gainMapMax: [1, 1, 1],
          },
        }
        const bytes = writeJpegGainMap(result, { quality: 92 })
        let bin = ""
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        resolve(`data:image/jpeg;base64,${btoa(bin)}`)
      } catch (e) {
        console.warn("HDR cooked badge failed", e)
        resolve(null)
      }
    }
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback
    idle ? idle(run) : setTimeout(run, 0)
  })
}

export function HdrCookedBackground() {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    cookedBackground ??= encodeCookedBackground()
    void cookedBackground.then(url => { if (live) setSrc(url) })
    return () => { live = false }
  }, [])
  return src && !failed
    ? <img src={src} alt="" draggable={false} onError={() => setFailed(true)} />
    : null
}

// A rose Ultra HDR background for favorite badges, matching the cooked badge's gain map.
let favoriteBackground: Promise<string | null> | undefined
function encodeFavoriteBackground(): Promise<string | null> {
  return new Promise(resolve => {
    const run = () => {
      try {
        const size = 64
        const sdr = new Uint8ClampedArray(size * size * 4)
        const gainMap = new Uint8ClampedArray(size * size * 4)
        for (let i = 0; i < sdr.length; i += 4) {
          sdr[i] = 255; sdr[i + 1] = 140; sdr[i + 2] = 158; sdr[i + 3] = 255
          gainMap[i] = gainMap[i + 1] = gainMap[i + 2] = gainMap[i + 3] = 255
        }
        const bytes = writeJpegGainMap({ sdr, gainMap, width: size, height: size, metadata: {
          gamma: [1, 1, 1], hdrCapacityMin: 0, hdrCapacityMax: 1,
          offsetSdr: [1 / 64, 1 / 64, 1 / 64], offsetHdr: [1 / 64, 1 / 64, 1 / 64],
          gainMapMin: [0, 0, 0], gainMapMax: [1, 1, 1],
        } }, { quality: 92 })
        let bin = ""
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        resolve(`data:image/jpeg;base64,${btoa(bin)}`)
      } catch (e) { console.warn("HDR favorite badge failed", e); resolve(null) }
    }
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback
    idle ? idle(run) : setTimeout(run, 0)
  })
}
export function HdrFavoriteBackground() {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    favoriteBackground ??= encodeFavoriteBackground()
    void favoriteBackground.then(url => { if (live) setSrc(url) })
    return () => { live = false }
  }, [])
  return src && !failed ? <img src={src} alt="" draggable={false} onError={() => setFailed(true)} /> : null
}
