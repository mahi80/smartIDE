import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  detectDemoRecipe,
  extractDemoUrl,
  normalizeDemoUrl
} from '../src/main/demoCore.ts'

test('compose wins over Dockerfile and package.json and reads ports from compose or design doc', () => {
  const recipe = detectDemoRecipe(
    [
      { name: 'package.json', content: '{"scripts":{"dev":"vite"}}' },
      { name: 'Dockerfile', content: 'FROM node:22\nEXPOSE 3000\n' },
      { name: 'docker-compose.yml', content: 'services:\n  api:\n    ports:\n      - "8080:8080"\n' }
    ],
    ''
  )
  assert.equal(recipe?.kind, 'compose')
  assert.equal(recipe?.command, 'docker compose up --build')
  assert.equal(recipe?.port, 8080)
  assert.equal(recipe?.url, 'http://localhost:8080')

  const fallback = detectDemoRecipe(
    [{ name: 'compose.yml', content: 'services:\n  api: {}\n' }],
    'Expose the API on port 9000.'
  )
  assert.equal(fallback?.port, 9000)
})

test('Dockerfile recipe uses EXPOSE port and builds/runs with mapping', () => {
  const recipe = detectDemoRecipe([
    { name: 'Dockerfile', content: 'FROM python:3.12\nEXPOSE 5050\nCMD ["python", "app.py"]\n' }
  ])
  assert.equal(recipe?.kind, 'docker')
  assert.equal(recipe?.port, 5050)
  assert.match(recipe?.command ?? '', /docker build -t smartide-demo \. && docker run --rm -p 5050:5050 smartide-demo/)
})

test('node recipe picks dev/start/preview and package manager', () => {
  const dev = detectDemoRecipe([
    { name: 'package.json', content: JSON.stringify({ scripts: { dev: 'vite --port 4173' } }) }
  ])
  assert.equal(dev?.kind, 'node')
  assert.equal(dev?.command, 'npm run dev')
  assert.equal(dev?.port, 4173)

  const start = detectDemoRecipe([
    {
      name: 'package.json',
      content: JSON.stringify({ packageManager: 'pnpm@9.0.0', scripts: { start: 'node server.js' } })
    }
  ])
  assert.equal(start?.command, 'pnpm start')
  assert.equal(start?.port, 3000)

  const preview = detectDemoRecipe([
    { name: 'package.json', content: JSON.stringify({ scripts: { build: 'x', preview: 'vite preview' } }) }
  ])
  assert.equal(preview?.command, 'npm run preview')
  assert.equal(preview?.port, 5173)

  const none = detectDemoRecipe([
    { name: 'package.json', content: JSON.stringify({ scripts: { test: 'node --test' } }) }
  ])
  assert.equal(none, null)
})

test('python recipe locates entry module and installs requirements', () => {
  const recipe = detectDemoRecipe(
    [
      { name: 'requirements.txt', content: 'fastapi\nuvicorn\n' },
      { name: 'app/main.py', content: 'app = FastAPI()' }
    ],
    'The service listens on port 8100.'
  )
  assert.equal(recipe?.kind, 'python')
  assert.equal(recipe?.port, 8100)
  assert.match(recipe?.command ?? '', /^python -m pip install -r requirements\.txt && python -m uvicorn app\.main:app --host 127\.0\.0\.1 --port 8100$/)

  const flat = detectDemoRecipe([
    { name: 'pyproject.toml', content: '[project]\nname="demo"\n' },
    { name: 'server.py', content: 'app = object()' }
  ])
  assert.equal(flat?.port, 8000)
  assert.equal(flat?.command, 'python -m uvicorn server:app --host 127.0.0.1 --port 8000')
})

test('detect returns null when nothing runnable exists', () => {
  assert.equal(detectDemoRecipe([{ name: 'README.md', content: '# notes' }]), null)
})

test('normalizeDemoUrl keeps only loopback http(s) and rewrites wildcard binds', () => {
  assert.equal(normalizeDemoUrl('http://localhost:3000/'), 'http://localhost:3000')
  assert.equal(normalizeDemoUrl('http://127.0.0.1:8000/docs.'), 'http://127.0.0.1:8000/docs')
  assert.equal(normalizeDemoUrl('http://0.0.0.0:4000'), 'http://localhost:4000')
  assert.equal(normalizeDemoUrl('https://[::]:5000'), 'https://localhost:5000')
  assert.equal(normalizeDemoUrl('http://[::1]:6000/'), 'http://[::1]:6000')
  assert.equal(normalizeDemoUrl('http://example.com:3000'), null)
  assert.equal(normalizeDemoUrl('ftp://localhost:21'), null)
  assert.equal(normalizeDemoUrl('not a url'), null)
})

test('extractDemoUrl reads links, listening lines and ready fallback', () => {
  assert.equal(
    extractDemoUrl('  ➜  Local:   http://localhost:5173/'),
    'http://localhost:5173'
  )
  assert.equal(
    extractDemoUrl(' * Running on http://127.0.0.1:5000 (Press CTRL+C to quit)'),
    'http://127.0.0.1:5000'
  )
  assert.equal(
    extractDemoUrl('Uvicorn running on http://0.0.0.0:8080'),
    'http://localhost:8080'
  )
  assert.equal(extractDemoUrl('Listening on port 4310'), 'http://localhost:4310')
  assert.equal(extractDemoUrl('  Local:   http://localhost:3000'), 'http://localhost:3000')
  assert.equal(extractDemoUrl('server at 127.0.0.1:9229 ready'), 'http://localhost:9229')
  assert.equal(extractDemoUrl('Server ready', 7000), 'http://localhost:7000')
  assert.equal(extractDemoUrl('compiling modules', 7000), null)
  assert.equal(extractDemoUrl('Visit http://example.com:3000/docs'), null)
})
