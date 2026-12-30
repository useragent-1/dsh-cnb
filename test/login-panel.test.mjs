/**
 * The sign-in surface must look deliberate and never render blank-white buttons.
 *
 * Two concrete complaints: the QR area was not centred, and buttons read as plain
 * white because the fill was `--dsw-alias-bg-layer-2`, which is literally #fff in the
 * light theme. A button that looks like empty space is a real defect, not a taste
 * question.
 *
 * These cases read the stylesheet the client ships: every rule is asserted against
 * the source, because jsdom does not resolve CSS custom properties.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

// --- case 1: buttons are tinted, not white ----------------------------------
{
  // Only the global rule applies here. Assistant panels have scoped button styles.
  const base = source.match(/^\.dcnb-btn\{([^}]*)\}/m)?.[1] ?? ''
  assert.ok(base.length > 0, 'the base button rule must exist')
  assert.ok(!/background:var\(--dsw-alias-bg-layer-[12]\)/.test(base),
    'bg-layer-2 resolves to #fff in the light theme, which is why buttons looked blank')
  assert.match(base, /background:(transparent|var\(--dsw-alias-interactive-bg-hover\))/,
    'the resting fill is either transparent or a tinted surface — never white')
  // Hover must supply a tinted fill so buttons never read as empty space.
  assert.match(source, /\.dcnb-btn:hover\{[^}]*background:var\(--dsw-alias-interactive-bg-hover\)/, 'hover has a tinted fill')
  // Primary is emphasised typographically; danger is tinted, not outlined white.
  assert.match(source, /\.dcnb-btn\[data-tone=primary\]\{[^}]*font-weight:500/, 'primary is emphasised')
  assert.match(source, /\.dcnb-btn\[data-tone=danger\]\{[^}]*state-error-primary/, 'danger is tinted, not outlined white')
}

// --- case 2: hover, active and focus are all defined ------------------------
{
  assert.match(source, /\.dcnb-btn:hover\{[^}]*interactive-bg-hover/)
  assert.match(source, /\.dcnb-btn:active\{[^}]*interactive-bg-active/)
  assert.match(source, /\.dcnb-btn:focus-visible\{[^}]*box-shadow/, 'a keyboard user needs a visible focus ring')
}

// --- case 3: the login surface is centred ----------------------------------
{
  const rule = source.match(/\.dcnb-login\{([^}]*)\}/)?.[1] ?? ''
  assert.ok(rule.length > 0, 'the login container must have its own rule')
  assert.match(rule, /align-items:center/, 'children must be centred on the cross axis')
  assert.match(rule, /text-align:center/)
  assert.match(rule, /margin:0 auto/, 'the column itself must be centred in the card')
  assert.match(rule, /max-width:\d+px/, 'a measured width, not the full card')
}

// --- case 4: the QR sits on white regardless of theme ----------------------
{
  const rule = source.match(/\.dcnb-qr\{([^}]*)\}/)?.[1] ?? ''
  assert.match(rule, /background:#fff/, 'a QR drawn on a dark panel cannot be scanned')
  assert.match(rule, /margin:0 auto/)
}

// --- case 5: the panel is one surface, not a pile of cards ------------------
{
  assert.match(source, /function LoginPanel\(/, 'the signed-out state is its own component')
  assert.match(source, /className: 'dcnb-login-head'/)
  assert.match(source, /className: 'dcnb-login-actions'/)
  assert.match(source, /className: 'dcnb-login-notes'/)
  /**
   * 两个渲染点，且都该在：
   *   · 未登录卡片（LoginPanel）—— 扫码进入；
   *   · 「添加账户」面板（AddAccountPanel）—— 往列表里再加一个账号。
   *
   * 早先这里断言「只允许 1 处」，守的是「签名页不要摆两张重复的二维码卡」。
   * 那个重复卡确实不该有，但「多账号添加」是另一件事、另一个入口，各渲染一张
   * 二维码是对的。所以改成断言恰好 2 处，并且分别落在两个组件里 —— 再出现第三处
   * 仍然会失败，仍然提醒「又摆了一张重复的卡」。
   */
  const qrSites = (source.match(/h\(QrCode,/g) ?? []).length
  assert.equal(qrSites, 2, 'the sign-in card and the add-account panel each render exactly one QR')
  const loginPanel = source.slice(source.indexOf('function LoginPanel('), source.indexOf('function QrMark('))
  const addPanel = source.slice(source.indexOf('function AddAccountPanel('), source.indexOf('function AccountList('))
  assert.match(loginPanel, /h\(QrCode,/, 'the sign-in card draws one')
  assert.match(addPanel, /h\(QrCode,/, 'and so does the add-account panel')
}

// --- case 6: the primary action is emphasised ------------------------------
{
  assert.match(source, /dcnb-btn dcnb-btn-lg/, 'the main action carries the larger size')
  const large = source.match(/\.dcnb-btn-lg\{([^}]*)\}/)?.[1] ?? ''
  assert.match(large, /min-width:\d+px/)
  assert.match(large, /padding:9px 26px/)
}

console.log('login-panel OK · tinted buttons, centred column, white QR tile, one code surface')
