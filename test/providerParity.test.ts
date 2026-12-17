import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signAwsRequest } from '../src/main/sigv4.ts'
import {
  parseBedrockModels,
  parseCopilotModels,
  parseOpenAiModels,
  parseVertexModels
} from '../src/main/openRouterCore.ts'

test('signAwsRequest matches the AWS IAM SigV4 test vector', () => {
  const headers = signAwsRequest({
    method: 'GET',
    url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
    region: 'us-east-1',
    service: 'iam',
    credentials: {
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY'
    },
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    date: new Date('2015-08-30T12:36:00Z')
  })
  assert.equal(headers['x-amz-date'], '20150830T123600Z')
  assert.equal(headers.host, 'iam.amazonaws.com')
  assert.equal(
    headers.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, ' +
      'SignedHeaders=content-type;host;x-amz-date, ' +
      'Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7'
  )
})

test('signAwsRequest signs the body hash and session token for Bedrock', () => {
  const body = JSON.stringify({ messages: [] })
  const first = signAwsRequest({
    method: 'POST',
    url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/amazon.nova-pro-v1:0/converse',
    region: 'us-east-1',
    service: 'bedrock',
    credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret', sessionToken: 'session-token-123' },
    body,
    date: new Date('2026-01-02T03:04:05Z')
  })
  assert.equal(first['x-amz-security-token'], 'session-token-123')
  assert.equal(first['content-type'], 'application/json')
  assert.match(first.authorization, /SignedHeaders=content-type;host;x-amz-date;x-amz-security-token,/)
  const other = signAwsRequest({
    method: 'POST',
    url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/amazon.nova-pro-v1:0/converse',
    region: 'us-east-1',
    service: 'bedrock',
    credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret', sessionToken: 'session-token-123' },
    body: JSON.stringify({ messages: [{ role: 'user' }] }),
    date: new Date('2026-01-02T03:04:05Z')
  })
  assert.notEqual(first.authorization, other.authorization)
})

test('parseOpenAiModels filters non-chat models and sorts', () => {
  const models = parseOpenAiModels({
    data: [
      { id: 'gpt-4.1' },
      { id: 'text-embedding-3-large' },
      { id: 'gpt-4o-mini' },
      { id: 'gpt-4.1' },
      { id: 'whisper-1' },
      { id: '' }
    ]
  })
  assert.deepEqual(
    models.map((model) => model.id),
    ['gpt-4.1', 'gpt-4o-mini']
  )
})

test('parseCopilotModels keeps enabled chat models with display names', () => {
  const models = parseCopilotModels({
    data: [
      { id: 'gpt-4.1', name: 'GPT-4.1', capabilities: { type: 'chat' } },
      { id: 'secret-embedding', capabilities: { type: 'embeddings' } },
      { id: 'disabled-model', model_picker_enabled: false },
      { id: 'claude-sonnet', name: 'Claude Sonnet', capabilities: { type: 'chat' } }
    ]
  })
  assert.deepEqual(models, [
    { id: 'claude-sonnet', displayName: 'Claude Sonnet' },
    { id: 'gpt-4.1', displayName: 'GPT-4.1' }
  ])
})

test('parseVertexModels maps publisher paths and filters non-generative models', () => {
  const models = parseVertexModels({
    models: [
      { name: 'publishers/google/models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedActions: ['generateContent'] },
      { name: 'publishers/google/models/text-embedding-005', supportedActions: ['predict'] },
      { name: 'publishers/google/models/veo-3.0', supportedActions: ['predict'] },
      { name: 'publishers/google/models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedActions: ['generateContent'] }
    ]
  })
  assert.deepEqual(models, [
    { id: 'google/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
    { id: 'google/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' }
  ])
})

test('parseBedrockModels keeps text-output models and labels them', () => {
  const models = parseBedrockModels({
    modelSummaries: [
      { modelId: 'amazon.nova-pro-v1:0', modelName: 'Nova Pro' },
      { modelId: 'amazon.titan-embed-text-v2:0', modelName: 'Titan Embed', outputModalities: ['EMBEDDING'] },
      { modelId: 'anthropic.claude-sonnet-4-5', modelName: 'Claude Sonnet 4.5', outputModalities: ['TEXT'] }
    ]
  })
  assert.deepEqual(models, [
    { id: 'anthropic.claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5 · anthropic.claude-sonnet-4-5' },
    { id: 'amazon.nova-pro-v1:0', displayName: 'Nova Pro · amazon.nova-pro-v1:0' }
  ])
})
