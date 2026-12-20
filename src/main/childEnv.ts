const SENSITIVE_FRAGMENTS = [
  'API_KEY',
  'APIKEY',
  'ACCESS_KEY',
  'SECRET',
  'TOKEN',
  'PASSWORD',
  'PASSWD',
  'PASSPHRASE',
  'CREDENTIAL',
  'PRIVATE_KEY',
  'AUTH_TOKEN'
]

const SENSITIVE_NAMES = new Set([
  'SMARTIDE_PG_URL',
  'PG_URL',
  'DATABASE_URL',
  'POSTGRES_URL',
  'VERTEX_SERVICE_ACCOUNT_JSON',
  'COMPOSER_AUTH',
  'OTEL_EXPORTER_OTLP_HEADERS'
])

export function isSensitiveEnvKey(key: string): boolean {
  const upper = key.toUpperCase()
  if (SENSITIVE_NAMES.has(upper)) return true
  if (upper.startsWith('GIT_CONFIG_VALUE_')) return true
  return SENSITIVE_FRAGMENTS.some((fragment) => upper.includes(fragment))
}

/**
 * Builds an environment for child processes without provider, cloud or API
 * credentials that may have been present in the app's launch environment.
 */
export function cleanChildEnv(
  base: NodeJS.ProcessEnv = process.env,
  extra: NodeJS.ProcessEnv = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue
    if (isSensitiveEnvKey(key)) continue
    env[key] = value
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) env[key] = value
  }
  return env
}
