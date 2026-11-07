import { describe, it, expect } from 'vitest'
import { PLATFORMS, classifyNavigation, hostMatches, isEmbeddedSigninBlocked, isSafeExternal, applyTestOverrides } from '../../src/main/native/platforms'

const claude = PLATFORMS.claude
const chatgpt = PLATFORMS.chatgpt
const gemini = PLATFORMS.gemini

describe('native platform definitions', () => {
  it('points at the official sites with one distinct persistent partition each', () => {
    expect(claude.home).toBe('https://claude.ai/')
    expect(chatgpt.home).toBe('https://chatgpt.com/')
    expect(gemini.home).toBe('https://gemini.google.com/')
    const parts = Object.values(PLATFORMS).map((p) => p.partition)
    expect(new Set(parts).size).toBe(3)
    expect(parts.every((p) => p.startsWith('persist:'))).toBe(true)
  })
})

describe('hostMatches', () => {
  it('matches exact hosts and real subdomains only', () => {
    expect(hostMatches('claude.ai', 'claude.ai')).toBe(true)
    expect(hostMatches('api.claude.ai', 'claude.ai')).toBe(true)
    expect(hostMatches('CLAUDE.AI', 'claude.ai')).toBe(true)
    expect(hostMatches('evilclaude.ai', 'claude.ai')).toBe(false)
    expect(hostMatches('claude.ai.evil.com', 'claude.ai')).toBe(false)
  })
})

describe('classifyNavigation', () => {
  it('keeps official hosts and sign-in identity providers inside the view', () => {
    expect(classifyNavigation(claude, 'https://claude.ai/chat/abc')).toBe('allow')
    expect(classifyNavigation(claude, 'https://accounts.google.com/o/oauth2/auth')).toBe('allow')
    expect(classifyNavigation(chatgpt, 'https://auth.openai.com/authorize')).toBe('allow')
    expect(classifyNavigation(chatgpt, 'https://chatgpt.com/c/1')).toBe('allow')
    expect(classifyNavigation(gemini, 'https://gemini.google.com/app')).toBe('allow')
  })
  it('sends everything else on the web to the OS browser, including look-alike hosts', () => {
    expect(classifyNavigation(claude, 'https://example.com/')).toBe('external')
    expect(classifyNavigation(claude, 'https://claude.ai.evil.com/')).toBe('external')
    expect(classifyNavigation(claude, 'https://evilclaude.ai/')).toBe('external')
    expect(classifyNavigation(gemini, 'https://docs.google.com/document/d/1')).toBe('external')
    expect(classifyNavigation(gemini, 'https://www.google.com/search?q=x')).toBe('external')
    expect(classifyNavigation(claude, 'https://gemini.google.com/')).toBe('external') // providers do not cross over
  })
  it('refuses to load plain http in-view (handed to the browser instead)', () => {
    expect(classifyNavigation(claude, 'http://claude.ai/')).toBe('external')
  })
  it('blocks non-web schemes outright', () => {
    for (const u of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,hi', 'ms-settings:network', 'vscode://x', 'not a url', '']) {
      expect(classifyNavigation(claude, u)).toBe('block')
    }
  })
  it('allows http only for local stand-ins and only in test mode', () => {
    const def = applyTestOverrides(PLATFORMS, JSON.stringify({ claude: 'http://127.0.0.1:5555/claude' })).claude
    expect(classifyNavigation(def, 'http://127.0.0.1:5555/claude', true)).toBe('allow')
    expect(classifyNavigation(def, 'http://127.0.0.1:5555/claude', false)).toBe('external')
    expect(classifyNavigation(def, 'http://example.com/', true)).toBe('external')
  })
})

describe('embedded sign-in detection', () => {
  it('recognises Google rejection pages only', () => {
    expect(isEmbeddedSigninBlocked('https://accounts.google.com/v3/signin/rejected?x=1')).toBe(true)
    expect(isEmbeddedSigninBlocked('https://accounts.google.com/signin/v2/deniedsigninrejected')).toBe(true)
    expect(isEmbeddedSigninBlocked('https://accounts.google.com/v3/signin/identifier')).toBe(false)
    expect(isEmbeddedSigninBlocked('https://evil.com/v3/signin/rejected')).toBe(false)
    expect(isEmbeddedSigninBlocked('garbage')).toBe(false)
  })
})

describe('isSafeExternal', () => {
  it('allows only http(s) to reach the operating system', () => {
    expect(isSafeExternal('https://claude.ai/')).toBe(true)
    expect(isSafeExternal('http://example.com')).toBe(true)
    for (const u of ['file:///C:/x', 'javascript:1', 'ms-msdt:/id', 'vscode://file/x', 'calc.exe', '\\\\server\\share']) expect(isSafeExternal(u)).toBe(false)
  })
})

describe('applyTestOverrides', () => {
  it('is a no-op without an override and never mutates the real definitions', () => {
    expect(applyTestOverrides(PLATFORMS, undefined)).toBe(PLATFORMS)
    const o = applyTestOverrides(PLATFORMS, JSON.stringify({ gemini: 'http://127.0.0.1:1/g' }))
    expect(o.gemini.home).toBe('http://127.0.0.1:1/g')
    expect(PLATFORMS.gemini.home).toBe('https://gemini.google.com/')
    expect(o.claude).toBe(PLATFORMS.claude)
  })
})
