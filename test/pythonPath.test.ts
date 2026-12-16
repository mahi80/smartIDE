import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolvePython } from '../src/main/pythonPath.ts'

function tempEnv(): { localAppData: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'smartide-pythonpath-'))
  return { localAppData: root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('SMARTIDE_PYTHON overrides discovery everywhere', () => {
  const previous = process.env.SMARTIDE_PYTHON
  process.env.SMARTIDE_PYTHON = 'C:\\custom\\python.exe'
  try {
    assert.equal(resolvePython(), 'C:\\custom\\python.exe')
  } finally {
    if (previous === undefined) delete process.env.SMARTIDE_PYTHON
    else process.env.SMARTIDE_PYTHON = previous
  }
})

test('finds the python.org install-manager shim under LocalAppData\\Python\\bin', { skip: process.platform !== 'win32' }, () => {
  const previous = { local: process.env.LOCALAPPDATA, python: process.env.SMARTIDE_PYTHON }
  const temp = tempEnv()
  delete process.env.SMARTIDE_PYTHON
  process.env.LOCALAPPDATA = temp.localAppData
  try {
    const shim = join(temp.localAppData, 'Python', 'bin')
    mkdirSync(shim, { recursive: true })
    writeFileSync(join(shim, 'python.exe'), '')
    assert.equal(resolvePython(), join(shim, 'python.exe'))
  } finally {
    if (previous.local === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previous.local
    if (previous.python !== undefined) process.env.SMARTIDE_PYTHON = previous.python
    temp.cleanup()
  }
})

test('prefers a versioned pythoncore install over the shim', { skip: process.platform !== 'win32' }, () => {
  const previous = { local: process.env.LOCALAPPDATA, python: process.env.SMARTIDE_PYTHON }
  const temp = tempEnv()
  delete process.env.SMARTIDE_PYTHON
  process.env.LOCALAPPDATA = temp.localAppData
  try {
    const versioned = join(temp.localAppData, 'Python', 'pythoncore-3.14-64')
    mkdirSync(versioned, { recursive: true })
    writeFileSync(join(versioned, 'python.exe'), '')
    const shim = join(temp.localAppData, 'Python', 'bin')
    mkdirSync(shim, { recursive: true })
    writeFileSync(join(shim, 'python.exe'), '')
    assert.equal(resolvePython(), join(versioned, 'python.exe'))
  } finally {
    if (previous.local === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previous.local
    if (previous.python !== undefined) process.env.SMARTIDE_PYTHON = previous.python
    temp.cleanup()
  }
})
