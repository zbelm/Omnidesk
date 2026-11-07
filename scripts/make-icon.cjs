// Generates build/icon.png (512x512): a rounded square with an "O" ring. No dependencies.
// electron-builder converts it to the Windows .ico. Run: node scripts/make-icon.cjs
const { deflateSync } = require('node:zlib')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const N = 512
const px = Buffer.alloc(N * N * 4)
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
// Signed distance to a rounded square centred at c with half-size h and corner radius r.
const sdRound = (x, y, c, h, r) => { const qx = Math.abs(x - c) - (h - r), qy = Math.abs(y - c) - (h - r); return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r }
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)

for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4
    const bg = clamp(0.5 - sdRound(x + 0.5, y + 0.5, N / 2, 240, 112))      // 1 inside the tile, anti-aliased edge
    const t = (x + y) / (2 * N)
    const [r, g, b] = mix([124, 131, 255], [79, 70, 229], t)                  // accent gradient
    const d = Math.hypot(x + 0.5 - N / 2, y + 0.5 - N / 2)
    const ring = clamp(0.5 - Math.abs(d - 120) + 34)                          // ring: radius 120, 68px thick
    const dot = clamp(0.5 - (Math.hypot(x + 0.5 - 362, y + 0.5 - 150) - 22))  // small "spark" top right
    const ink = Math.max(ring, dot)
    px[i] = r + (255 - r) * ink; px[i + 1] = g + (255 - g) * ink; px[i + 2] = b + (255 - b) * ink; px[i + 3] = Math.round(255 * bg)
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
const raw = Buffer.alloc((N * 4 + 1) * N)
for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4) }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
const out = join(__dirname, '..', 'build')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'icon.png'), png)
console.log('wrote build/icon.png', png.length, 'bytes')
