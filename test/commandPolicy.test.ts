import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isCommandAutoApproved } from '../src/main/commandPolicy.ts'

test('auto-approve allows the listed test, lint, typecheck and build commands', () => {
  const allowed = [
    'pytest',
    'pytest -q tests/test_app.py',
    'python -m pytest -q',
    'python3 -m pytest --maxfail=1',
    'ruff check .',
    'ruff format src',
    'pylint src',
    'mypy src',
    '.venv/bin/pytest -q',
    'npm test',
    'npm test -- --run',
    'npm run build',
    'npm run lint',
    'npm run typecheck',
    'npm run type-check',
    'pnpm test',
    'pnpm run build',
    'pnpm lint',
    'yarn test',
    'yarn build',
    'yarn typecheck',
    '.venv/bin/pip install -r requirements.txt',
    'venv\\Scripts\\pip.exe install pytest',
    '.venv/Scripts/python.exe -m pip install -e .',
    'docker build -t copilot .',
    'pytest -k "router or graph"'
  ]
  for (const command of allowed) {
    assert.equal(isCommandAutoApproved(command), true, `expected allowed: ${command}`)
  }
})

test('auto-approve rejects anything outside the allow-list', () => {
  const denied = [
    '',
    'rm -rf /',
    'curl https://example.com',
    'pip install requests',
    'pip3 install requests',
    'python -m pip install requests',
    'python -m pip install --dry-run requests',
    'npm install',
    'npm run deploy',
    'npm run test:watch',
    'pnpm run dev',
    'yarn add left-pad',
    'docker run --rm -v /:/host alpine',
    'docker push ghcr.io/example/app',
    'python script.py',
    'python -m http.server',
    'sudo pytest',
    'pytest && rm -rf .',
    'pytest; touch pwned',
    'pytest | cat',
    'pytest > out.txt',
    'pytest `whoami`',
    'pytest $(whoami)',
    'cd sub && pytest',
    'pytest\nrm -rf .',
    'echo hi'
  ]
  for (const command of denied) {
    assert.equal(isCommandAutoApproved(command), false, `expected denied: ${command}`)
  }
})
