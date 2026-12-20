// First: sets up per-network storage before any app code reads it.
import './network.js'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { WalletProvider } from './wallet.jsx'
import App, { ACTIVE_NODE, TestnetBanner } from './App.jsx'
import { getLang, langReady, t } from './i18n.js'

// ════════════════════════════════════════════════════════════════════════════
// WALLETCONNECT PROJECT ID  (free, from https://cloud.reown.com)
// Enables mobile login: the connect dialog shows a QR code that VeWorld mobile
// (or any WalletConnect wallet) can scan.
// ════════════════════════════════════════════════════════════════════════════
const WALLETCONNECT_PROJECT_ID = 'b1856bbf2965b4ff0b788450c06aba9c'

const APP_ORIGIN =
  typeof window !== 'undefined' ? window.location.origin : 'https://greenutilitylog.github.io'

// ════════════════════════════════════════════════════════════════════════════
// Safety net: if startup ever fails, show the error on the page (not a blank
// white screen) so it can be diagnosed. Harmless when everything works.
// ════════════════════════════════════════════════════════════════════════════
function describeError(err) {
  if (err == null) return 'Unknown error (null/undefined)'
  if (typeof err === 'string') return err
  const parts = []
  // Firefox's error.stack does NOT include the name/message, so show it explicitly.
  if (err.name || err.message) {
    parts.push((err.name || 'Error') + ': ' + (err.message || '(no message)'))
  } else {
    try { parts.push(JSON.stringify(err)) } catch { parts.push(String(err)) }
  }
  if (err.stack) parts.push('--- stack ---\n' + err.stack)
  return parts.join('\n\n')
}

const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;')
function showError(label, err) {
  const root = document.getElementById('root')
  if (!root) return
  if (root.dataset.appMounted === '1') return
  const detail = describeError(err)
  root.innerHTML =
    '<div style="font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;max-width:900px;margin:24px auto;padding:20px;border:2px solid #b00020;border-radius:10px;background:#fff5f5;color:#1a1a1a">' +
    // In the app's language (English when even the texts are what broke); the
    // technical part stays as it is, for whoever is asked to look at it.
    '<h2 style="margin:0 0 8px;color:#b00020">' + esc(say('crash.title', 'Something went wrong')) + '</h2>' +
    '<p style="margin:0 0 12px">' + esc(say('crash.body', 'The app ran into an error. Reload to continue.')) + '</p>' +
    '<p style="margin:0 0 6px;font-size:12px">' + esc(say('crash.details', 'Technical details')) + ' — ' + esc(String(label)) + '</p>' +
    '<pre style="white-space:pre-wrap;word-break:break-word;background:#fff;border:1px solid #f0c0c0;border-radius:6px;padding:12px;margin:0;font:12px/1.4 monospace;color:#b00020">' +
    String(detail).replace(/&/g, '&amp;').replace(/</g, '&lt;') +
    '</pre></div>'
}

window.addEventListener('error', (e) => showError('window.onerror:', e.error || e.message))
window.addEventListener('unhandledrejection', (e) => showError('unhandledrejection:', e.reason))

// The crash page's text, with English when even the texts are what broke.
function say(key, fallback) {
  try { const v = t(key); return v && v !== key ? v : fallback } catch { return fallback }
}
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  componentDidCatch(error) {
    // Log for diagnostics. The render below always shows a visible fallback,
    // so a render crash can never leave a blank white screen (regardless of how
    // long after load it happens).
    try { console.error('React render error:', error) } catch {}
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div style={{ font: '14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif', maxWidth: 900, margin: '24px auto', padding: 20, border: '2px solid #b00020', borderRadius: 10, background: '#fff5f5', color: '#1a1a1a' }}>
        {/* In the app's language, with a way out; the stack only under "details". */}
        <h2 style={{ margin: '0 0 8px', color: '#b00020' }}>{say('crash.title', 'Something went wrong')}</h2>
        <p style={{ margin: '0 0 12px' }}>{say('crash.body', 'The app ran into an error. Reload to continue.')}</p>
        <button type="button" onClick={() => window.location.reload()} style={{ minHeight: 44, padding: '0 18px', marginBottom: 12, borderRadius: 8, border: 'none', background: '#b00020', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>{say('load.reload', 'Reload')}</button>
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 12 }}>{say('crash.details', 'Technical details')}</summary>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: '#fff', border: '1px solid #f0c0c0', borderRadius: 6, padding: 12, margin: '8px 0 0', font: '12px/1.4 monospace', color: '#b00020' }}>
            {describeError(this.state.error)}
          </pre>
        </details>
      </div>
    )
  }
}

// The phone's gesture-bar area at the bottom, for the menu bar (--gul-safe-bottom,
// see .bnav in App.jsx). An iPhone's home indicator is up to 34px. VeWorld on
// Android reports about 60px while its system buttons already sit below the page,
// which left a band of empty space under the menu; a value that large is ignored.
// Android's three-button bar is 48px and draws OVER the page in an edge-to-edge
// in-app browser: capped at 40, it was dropped and the buttons covered the menu
// labels (owner's screenshot, 2026-12-12). So up to 56px counts.
const SAFE_BOTTOM_MAX = 56
function setSafeBottom() {
  try {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:env(safe-area-inset-bottom, 0px);visibility:hidden;pointer-events:none'
    document.body.appendChild(probe)
    const v = probe.getBoundingClientRect().height
    probe.remove()
    document.documentElement.style.setProperty('--gul-safe-bottom', `${v > 0 && v <= SAFE_BOTTOM_MAX ? v : 0}px`)
  } catch { /* no layout yet: the default, 0 */ }
}
setSafeBottom()
window.addEventListener('orientationchange', () => setTimeout(setSafeBottom, 300))

// The wallet kit's settings (dapp-kit), handed over when it loads (wallet.jsx).
// Made once, at start (the language is known by then): the kit sets itself up
// again whenever this object changes.
const walletConfig = () => ({
  // VeChain node — testnet or mainnet, driven by NETWORK in App.jsx.
  node: ACTIVE_NODE,
  // Wallets offered in the connect dialog. 'wallet-connect' = mobile QR.
  // Sync2 deliberately omitted: it's a legacy desktop wallet that adds a third
  // option (and its own quirks) for a path almost nobody takes — VeWorld covers
  // desktop, WalletConnect covers mobile.
  allowedWallets: ['veworld', 'wallet-connect'],
  // Remember the connection between page loads.
  usePersistence: true,
  // Don't force an identity certificate just to connect; the user signs
  // when they actually submit a transaction.
  requireCertificate: false,
  // Required prop: dapp-kit reads v2Api.enabled internally. Keep the
  // default (false) for the widest wallet compatibility.
  v2Api: { enabled: false },
  walletConnectOptions: {
    projectId: WALLETCONNECT_PROJECT_ID,
    metadata: {
      name: 'Green Utility Log',
      description: 'Track utilities and earn B3TR on VeChain',
      url: APP_ORIGIN,
      icons: ['https://greenutilitylog.github.io/GreenUtilityLog/icon.png'],
    },
  },
  // The wallet dialog in the app's language where dapp-kit has it (no Dutch).
  language: ['de', 'fr', 'es'].includes(getLang()) ? getLang() : 'en',
})

// A language in its own file (src/lang/) is fetched before the first render, so
// the app doesn't open in English and then switch — but never waits long for it.
function start() {
  try {
    ReactDOM.createRoot(document.getElementById('root')).render(
      <ErrorBoundary>
        <WalletProvider config={walletConfig()}>
          <App />
          <TestnetBanner />
        </WalletProvider>
      </ErrorBoundary>,
    )
    // Once the app is on screen, a late error (a refused clipboard copy, a storage
    // write a private window blocks) must not replace it with the startup-error page:
    // mark the root as mounted at the first paint, not four seconds later.
    const markMounted = () => {
      const root = document.getElementById('root')
      if (root && root.children.length > 0) { root.dataset.appMounted = '1'; return true }
      return false
    }
    const poll = () => { if (!markMounted()) requestAnimationFrame(poll) }
    requestAnimationFrame(poll)
    setTimeout(markMounted, 4000)
  } catch (err) {
    showError('Crash during startup (createRoot/render):', err)
  }
}
Promise.race([langReady, new Promise((r) => setTimeout(r, 2500))]).then(start, start)
