import { createHash, createHmac } from 'node:crypto'

export interface AwsCredentials {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

export interface SignAwsRequestInput {
  method: string
  url: string
  region: string
  service: string
  credentials: AwsCredentials
  headers?: Record<string, string>
  body?: string
  date?: Date
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest()
}

function amzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '')
}

function canonicalPath(pathname: string): string {
  if (!pathname) return '/'
  return pathname
    .split('/')
    .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
    .join('/')
}

function canonicalQuery(search: string): string {
  if (!search) return ''
  const pairs: Array<[string, string]> = []
  for (const part of search.replace(/^\?/, '').split('&')) {
    if (!part) continue
    const eq = part.indexOf('=')
    const rawKey = eq >= 0 ? part.slice(0, eq) : part
    const rawValue = eq >= 0 ? part.slice(eq + 1) : ''
    pairs.push([encodeURIComponent(decodeURIComponent(rawKey)), encodeURIComponent(decodeURIComponent(rawValue))])
  }
  pairs.sort(([ak, av], [bk, bv]) => (ak === bk ? av.localeCompare(bv) : ak.localeCompare(bk)))
  return pairs.map(([key, value]) => `${key}=${value}`).join('&')
}

export function signAwsRequest(input: SignAwsRequestInput): Record<string, string> {
  const url = new URL(input.url)
  const method = input.method.toUpperCase()
  const date = input.date ?? new Date()
  const amz = amzDate(date)
  const day = amz.slice(0, 8)
  const payloadHash = sha256Hex(input.body ?? '')
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    headers[key.toLowerCase()] = value.trim()
  }
  headers.host = url.host
  headers['x-amz-date'] = amz
  if (input.credentials.sessionToken) headers['x-amz-security-token'] = input.credentials.sessionToken
  if (input.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json'
  const signedHeaderNames = Object.keys(headers).sort()
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join('')
  const signedHeaders = signedHeaderNames.join(';')
  const canonicalRequest = [
    method,
    canonicalPath(url.pathname),
    canonicalQuery(url.search),
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n')
  const scope = `${day}/${input.region}/${input.service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amz, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${input.credentials.secretAccessKey}`, day), input.region), input.service),
    'aws4_request'
  )
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')
  const result: Record<string, string> = { ...headers }
  result.authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return result
}
