import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { copyFileSync, mkdirSync, readdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

// The VeChain and WalletConnect libraries use three Node globals a browser doesn't
// have; without them the page stays blank ("Buffer is not defined"). Each module that
// uses one gets it imported. This replaced vite-plugin-node-polyfills, which brought
// 250 packages along for it, among them `elliptic`, with an advisory and no fix.
const nodeGlobals = {
  define: { global: 'globalThis' },
  inject: { Buffer: ['buffer/', 'Buffer'], process: 'process/browser' },
}

// The page's description and link preview mention testnet only on a testnet build
// (VITE_NETWORK, set per build by the deploy; a local build is testnet).
const networkMeta = () => ({
  name: 'network-meta',
  transformIndexHtml(html) {
    const mainnet = process.env.VITE_NETWORK === 'mainnet'
    return html
      .replaceAll('__NETWORK_NOTE__', mainnet ? '' : ' Testnet beta.')
      .replaceAll('__NETWORK_NOTE_OG__', mainnet ? '' : ' Testnet beta — test tokens, no real value.')
  },
})

// The in-browser OCR (tesseract.js) is served from this site, not from a CDN. Its
// loader script could be pinned with SRI, but the worker and the WebAssembly core it
// then fetches could not — and they run as this origin, next to the wallet session.
// Copied from the exact npm versions in package.json into <outDir>/tesseract/.
// The seven-segment model (github.com/Shreeshrii/tessdata_ssd) isn't on npm, so the
// build fetches it once, by commit, checks its SHA-256 and caches it. A changed or
// unreachable file fails the build rather than shipping something else.
const SSD_URL = 'https://raw.githubusercontent.com/Shreeshrii/tessdata_ssd/e493a10a4bf81632506cf24ba99d83854afff9f6/ssd.traineddata'
const SSD_SHA256 = 'f0060f4d2acb107f7c48c418f60887eddb37656fbbc2c21677df06ecbdf44ca5'
async function ssdTrainedData() {
  const cache = join('node_modules', '.cache', 'gul-tessdata', 'ssd.traineddata')
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  if (existsSync(cache)) {
    const b = readFileSync(cache)
    if (sha(b) === SSD_SHA256) return b
  }
  // GitHub has a short outage now and then (a 503): four tries over about a minute.
  let b = null
  for (const wait of [5, 15, 40, 0]) {
    try {
      const res = await fetch(SSD_URL)
      if (!res.ok) throw new Error(`ssd.traineddata: ${SSD_URL} answered ${res.status}`)
      b = Buffer.from(await res.arrayBuffer())
      break
    } catch (e) {
      if (!wait) throw e
      console.warn(`${e.message}; trying again in ${wait} s`)
      await new Promise((r) => setTimeout(r, wait * 1000))
    }
  }
  if (sha(b) !== SSD_SHA256) throw new Error('ssd.traineddata: SHA-256 does not match the pinned file')
  mkdirSync(join('node_modules', '.cache', 'gul-tessdata'), { recursive: true })
  writeFileSync(cache, b)
  return b
}

const selfHostTesseract = () => {
  let outDir = 'dist'
  return {
    name: 'self-host-tesseract',
    configResolved(c) { outDir = c.build.outDir },
    async closeBundle() {
      const dest = join(outDir, 'tesseract')
      mkdirSync(join(dest, 'lang'), { recursive: true })
      for (const f of ['tesseract.min.js', 'worker.min.js']) copyFileSync(join('node_modules/tesseract.js/dist', f), join(dest, f))
      for (const f of readdirSync('node_modules/tesseract.js-core')) {
        if (f.endsWith('.wasm.js')) copyFileSync(join('node_modules/tesseract.js-core', f), join(dest, f))
      }
      // The language data too. It came from jsdelivr, so every scan told a third
      // party that this visitor was reading a meter. English (water meters) is the
      // npm package tesseract.js would have fetched; the seven-segment model
      // (electricity) is pinned below by commit and hash.
      copyFileSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', join(dest, 'lang', 'eng.traineddata.gz'))
      writeFileSync(join(dest, 'lang', 'ssd.traineddata.gz'), gzipSync(await ssdTrainedData(), { level: 9 }))
    },
  }
}

// Content-Security-Policy, as a meta tag (GitHub Pages can't send headers). The part
// that matters is script-src: only this site's own files, the two inline scripts in
// index.html (by hash, computed here so an edit can't silently break them) and
// Cloudflare's captcha. (jsPDF is bundled now; cdnjs is no longer allowed.) An injected <script> or
// a script from anywhere else is refused. Connections stay open to any https/wss
// host: wallets, nodes and WalletConnect relays vary per user and per network.
// Build only — the dev server injects inline scripts of its own.
const contentSecurityPolicy = () => ({
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
        .map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`)
      const policy = [
        "default-src 'self'",
        `script-src 'self' ${hashes.join(' ')} https://challenges.cloudflare.com 'wasm-unsafe-eval'`,
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' data: https://fonts.gstatic.com",
        "img-src 'self' data: blob: https:",
        "connect-src 'self' data: blob: https: wss:",
        "frame-src https:",
        "worker-src 'self' blob:",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; ')
      return html.replace('<meta charset="UTF-8">', `<meta charset="UTF-8">\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`)
    },
  },
})

// Whether a module is reached from the entry through static imports only.
const startCache = new Map()
function loadedAtStart(id, getModuleInfo, seen = new Set()) {
  if (startCache.has(id)) return startCache.get(id)
  if (seen.has(id)) return false
  seen.add(id)
  const info = getModuleInfo(id)
  const yes = !!info && (info.isEntry || info.importers.some((i) => loadedAtStart(i, getModuleInfo, seen)))
  if (yes || seen.size === 1) startCache.set(id, yes)
  return yes
}

export default defineConfig({
  // The deploy also builds a test copy under /GreenUtilityLog/testnet/ (VITE_BASE).
  base: process.env.VITE_BASE || '/GreenUtilityLog/',
  // Don't copy a public/ folder. We don't ship static assets that way, and on
  // GitHub an accidental FILE named "public" (instead of a folder) makes Vite
  // crash with "ENOTDIR: not a directory, scandir public" and fails the build.
  // Disabling publicDir makes the build robust against that.
  publicDir: false,
  // dapp-kit creates valtio proxies (dapp-kit-ui) and subscribes to them
  // (dapp-kit-react). If more than one copy of valtio ends up in the bundle,
  // the proxy isn't recognised by the subscriber and dapp-kit crashes with
  // "Cannot read properties of undefined (reading '3')". Force a single copy.
  resolve: {
    dedupe: ['valtio', 'valtio/vanilla', 'valtio/vanilla/utils'],
  },
  plugins: [
    react(),
    networkMeta(),
    selfHostTesseract(),
    contentSecurityPolicy(),
  ],
  // The dev server prepares the libraries separately, so it needs them too.
  optimizeDeps: { rolldownOptions: { transform: nodeGlobals } },
  build: {
    outDir: 'dist',
    // Some VeChain/WalletConnect dependencies (e.g. mersenne-twister, used for
    // wallet avatars) are CommonJS modules that are imported from ES modules.
    // Without transformMixedEsModules, Rollup leaves bare `require(...)` calls
    // in the bundle, which throw "require is not defined" in the browser and
    // produce a blank page. This converts those CommonJS requires for the browser.
    commonjsOptions: {
      transformMixedEsModules: true,
    },
    rolldownOptions: {
      transform: nodeGlobals,
      output: {
        // The libraries the first screen needs (React, the VeChain SDK) change only
        // when package.json does. In their own file a deploy of the app's code no
        // longer makes every visitor download them again. Libraries loaded on demand
        // stay in their own lazy files: the wallet kit with WalletConnect (about 430 KB
        // gzipped, src/wallet.jsx fetches it after the first screen), the second curve.
        manualChunks(id, { getModuleInfo }) {
          if (!id.includes('node_modules')) return undefined
          return loadedAtStart(id, getModuleInfo) ? 'vendor' : undefined
        },
      },
    },
  },
})
