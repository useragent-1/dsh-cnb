/**
 * The Octop detail panel must sit beside the conversation, not on top of it.
 *
 * The connector/admin pages inside the assistant previously opened in an
 * absolutely-positioned drawer that covered the left chat column. The panel is
 * now a flex sibling with a resizable width saved in the account UI state.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

// 1. The panel is never absolute on top of the conversation.
assert.doesNotMatch(
  source,
  /\.dcnb-dot-panel\[data-octop\]\{[^}]*position:absolute/,
  'the Octop detail panel must stay a flex sibling, not an overlay',
)
assert.match(
  source,
  /\.dcnb-dot-panel\{[^}]*position:relative/,
  'the panel keeps its place in the flex row',
)

// 2. The resizer is rendered between chat and panel, and supports pointer + keyboard.
assert.match(source, /function PanelResizer\(/, 'a drag handle component exists')
assert.match(source, /className: 'dcnb-dot-resizer'/, 'the drag handle has its own class')
assert.match(source, /onPointerDown, onPointerMove, onPointerUp: finish/, 'dragging updates the width')
assert.match(source, /role: 'separator'/, 'the handle is accessible')
assert.match(source, /ArrowLeft.*ArrowRight/s, 'keyboard resizing is supported')

// 3. Width is bounded by the host and persisted in UI state.
assert.match(source, /function clampPanelWidth\(/, 'width is clamped to usable bounds')
assert.match(source, /UI_STATE_DEFAULT[\s\S]*assistant: \{ panelWidth: 0 \}/, 'the default state has the width slot')
assert.match(source, /updateUi\('assistant', \{ panelWidth:/, 'dragging saves the width')
assert.match(source, /--dcnb-panel-width/, 'the saved width drives the panel CSS variable')

// 4. Narrow layouts still share horizontal space instead of overlaying.
assert.doesNotMatch(
  source,
  /@container\(max-width:760px\)\{[\s\S]*?\.dcnb-dot-panel\{position:absolute/,
  'narrow layout must not turn the panel into an overlay',
)

console.log('client-layout OK · Octop panel is a resizable side column, not an overlay')
