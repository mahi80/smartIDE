import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MCP_APP_MIME,
  appMessageText,
  buildHostCapabilities,
  buildHostContext,
  buildMcpAppCsp,
  iframeAllowForPermissions,
  injectMcpAppCsp,
  normalizeAppOpenLink,
  parseMcpToolUi,
  sanitizeMcpDomains,
  sanitizeDisplayMode,
  toolVisibleToApp,
  toolVisibleToModel
} from '../src/shared/mcpAppCore.ts'

test('mcp tool ui meta parses nested and deprecated fields with safe defaults', () => {
  const defaults = parseMcpToolUi(undefined)
  assert.deepEqual(defaults.visibility, ['model', 'app'])
  assert.equal(defaults.prefersBorder, false)
  assert.equal(toolVisibleToModel(defaults), true)
  assert.equal(toolVisibleToApp(defaults), true)

  const flat = parseMcpToolUi({ 'ui/resourceUri': 'ui://widget/a.html' })
  assert.equal(flat.resourceUri, 'ui://widget/a.html')

  const nested = parseMcpToolUi({
    ui: {
      resourceUri: 'ui://widget/b.html',
      visibility: ['app', 'bogus'],
      csp: {
        connectDomains: ['https://api.example.com', 'http://localhost:9000', 'javascript:alert(1)'],
        resourceDomains: ['https://*.cdn.example.com', 'https://evil.com/path'],
        frameDomains: ['http://insecure.example.com'],
        baseUriDomains: ['https://docs.example.com']
      },
      permissions: { clipboardWrite: true, camera: 'yes', microphone: true },
      domain: 'widget.example.com',
      prefersBorder: true
    }
  })
  assert.equal(nested.resourceUri, 'ui://widget/b.html')
  assert.deepEqual(nested.visibility, ['app'])
  assert.equal(toolVisibleToModel(nested), false)
  assert.equal(toolVisibleToApp(nested), true)
  assert.deepEqual(nested.csp.connectDomains, ['https://api.example.com', 'http://localhost:9000'])
  assert.deepEqual(nested.csp.resourceDomains, ['https://*.cdn.example.com'])
  assert.equal(nested.csp.frameDomains, undefined)
  assert.deepEqual(nested.csp.baseUriDomains, ['https://docs.example.com'])
  assert.deepEqual(nested.permissions, { clipboardWrite: true, microphone: true })
  assert.equal(nested.domain, 'widget.example.com')
  assert.equal(nested.prefersBorder, true)

  assert.deepEqual(parseMcpToolUi({ ui: { visibility: ['model'], resourceUri: 'https://not-ui' } }).visibility, ['model'])
  assert.equal(parseMcpToolUi({ ui: { resourceUri: 'https://not-ui' } }).resourceUri, undefined)
  assert.deepEqual(parseMcpToolUi({ 'ui/visibility': ['app'] }).visibility, ['app'])
  assert.deepEqual(parseMcpToolUi({ ui: {}, 'ui/visibility': ['app'] }).visibility, ['app'])
})

test('mcp app CSP is restrictive by default and allows declared domains', () => {
  const strict = buildMcpAppCsp({})
  assert.match(strict, /^default-src 'none'/)
  assert.match(strict, /script-src 'self' 'unsafe-inline'/)
  assert.match(strict, /connect-src 'none'/)
  assert.match(strict, /frame-src 'none'/)
  assert.match(strict, /base-uri 'none'/)
  assert.match(strict, /object-src 'none'/)
  assert.match(strict, /form-action 'none'/)

  const allowed = buildMcpAppCsp({
    connectDomains: ['https://api.example.com'],
    resourceDomains: ['https://cdn.example.com'],
    frameDomains: ['https://embed.example.com'],
    baseUriDomains: ['https://base.example.com']
  })
  assert.match(allowed, /connect-src https:\/\/api\.example\.com/)
  assert.match(allowed, /script-src 'self' 'unsafe-inline' https:\/\/cdn\.example\.com/)
  assert.match(allowed, /frame-src https:\/\/embed\.example\.com/)
  assert.match(allowed, /base-uri https:\/\/base\.example\.com/)
})

test('injectMcpAppCsp inserts a meta tag after head or html opening', () => {
  const csp = buildMcpAppCsp({})
  const withHead = injectMcpAppCsp('<html><head><title>x</title></head><body></body></html>', csp)
  assert.match(withHead, /<head><meta http-equiv="Content-Security-Policy" content="[^"]+"><title>x<\/title>/)
  const bareHtml = injectMcpAppCsp('<html><body>hi</body></html>', csp)
  assert.match(bareHtml, /<html><head><meta http-equiv="Content-Security-Policy"/)
  const fragment = injectMcpAppCsp('<div>hi</div>', csp)
  assert.ok(fragment.startsWith('<meta http-equiv="Content-Security-Policy"'))
  const escaped = injectMcpAppCsp('<head></head>', `default-src 'none'; x="y"`)
  assert.match(escaped, /x=&quot;y&quot;/)
  const commented = injectMcpAppCsp('<!--<head>--><html><head><title>x</title></head></html>', csp)
  assert.match(commented, /<html><head><meta http-equiv="Content-Security-Policy"/)
  assert.doesNotMatch(commented, /<!--<head><meta/)
})

test('mcp app helpers validate permissions, links, messages and display mode', () => {
  assert.equal(
    iframeAllowForPermissions({ camera: true, clipboardWrite: true }),
    'camera; clipboard-write'
  )
  assert.equal(iframeAllowForPermissions({}), '')

  assert.equal(normalizeAppOpenLink('https://example.com/a?b=1'), 'https://example.com/a?b=1')
  assert.equal(normalizeAppOpenLink('http://localhost:3000/'), 'http://localhost:3000/')
  assert.equal(normalizeAppOpenLink('javascript:alert(1)'), null)
  assert.equal(normalizeAppOpenLink('file:///etc/passwd'), null)
  assert.equal(normalizeAppOpenLink(''), null)

  assert.equal(appMessageText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\nb')
  assert.equal(appMessageText({ type: 'text', text: ' hi ' }), 'hi')
  assert.equal(appMessageText(null), '')

  assert.equal(sanitizeDisplayMode('fullscreen'), 'fullscreen')
  assert.equal(sanitizeDisplayMode('pip'), 'pip')
  assert.equal(sanitizeDisplayMode('bogus'), 'inline')

  const capabilities = buildHostCapabilities()
  assert.deepEqual(capabilities.availableDisplayModes, ['inline', 'fullscreen'])
  const context = buildHostContext({
    id: 'app-1',
    name: 'widget_tool',
    title: 'Widget',
    description: 'Does widget things',
    inputSchema: { type: 'object', properties: {} },
    theme: 'dark'
  })
  assert.equal(context.toolInfo.id, 'app-1')
  assert.equal(context.toolInfo.tool.name, 'widget_tool')
  assert.equal(context.theme, 'dark')
  assert.deepEqual(context.availableDisplayModes, ['inline', 'fullscreen'])
  assert.equal(context.displayMode, 'inline')
  assert.equal(MCP_APP_MIME, 'text/html;profile=mcp-app')
  assert.deepEqual(sanitizeMcpDomains(['https://a.example.com', 'https://a.example.com']), ['https://a.example.com'])
})
