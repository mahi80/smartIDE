import type { SmartIde } from './app'

export interface NetRewrite {
  /** URL prefix (or exact URL) to match in the Electron main process. */
  match: string
  /** Replacement for the matched prefix. */
  rewrite: string
}

/**
 * Rewrite selected URLs inside the Electron main process's net.fetch. Used to
 * point hardcoded provider endpoints (Copilot token exchange, Vertex regional
 * host) at local test servers. Strings only; nested Request objects pass through.
 */
export async function stubNetFetch(smart: SmartIde, rules: NetRewrite[]): Promise<void> {
  await smart.app.evaluate(({ net }, list) => {
    const original = net.fetch.bind(net)
    ;(net as any).fetch = (input: any, init?: any) => {
      if (typeof input === 'string') {
        for (const rule of list) {
          if (input === rule.match || input.startsWith(rule.match)) {
            return original(rule.rewrite + input.slice(rule.match.length), init)
          }
        }
      }
      return original(input, init)
    }
  }, rules)
}
