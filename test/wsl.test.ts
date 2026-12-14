import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseWslDistroList, pickDistro, shellQuote, toWslPath } from '../src/main/wslCore.ts'

test('maps Windows drive paths to /mnt', () => {
  assert.equal(toWslPath('C:\\Users\\mahi\\project'), '/mnt/c/Users/mahi/project')
  assert.equal(toWslPath('D:\\'), '/mnt/d')
  assert.equal(toWslPath('d:/data//set'), '/mnt/d/data/set')
  assert.equal(toWslPath('C:\\Users\\mahi\\project\\'), '/mnt/c/Users/mahi/project')
})

test('maps UNC paths inside \\\\wsl$ and rejects other UNC paths', () => {
  assert.equal(toWslPath('\\\\wsl$\\Ubuntu\\home\\mahi'), '/home/mahi')
  assert.equal(toWslPath('\\\\fileserver\\share\\x'), null)
  assert.equal(toWslPath(''), null)
})

test('quotes shell arguments with single quotes', () => {
  assert.equal(shellQuote('/home/mahi/.smartide/venv/bin/python'), "'/home/mahi/.smartide/venv/bin/python'")
  assert.equal(shellQuote("it's"), "'it'\\''s'")
})

test('parses UTF-16 output from wsl.exe -l -q', () => {
  const utf16 = Buffer.from('Ubuntu\r\nDebian\r\n\0\0', 'utf16le')
  assert.deepEqual(parseWslDistroList(utf16), ['Ubuntu', 'Debian'])
})

test('parses UTF-8 output as well', () => {
  assert.deepEqual(parseWslDistroList('Ubuntu-24.04\n\nDebian \n'), ['Ubuntu-24.04', 'Debian'])
})

test('prefers the requested or an Ubuntu distro', () => {
  assert.equal(pickDistro(['Debian', 'Ubuntu-24.04'], 'Debian'), 'Debian')
  assert.equal(pickDistro(['Debian', 'Ubuntu-24.04'], 'Ubuntu'), 'Ubuntu-24.04')
  assert.equal(pickDistro(['Debian'], 'Ubuntu'), 'Debian')
  assert.equal(pickDistro([], 'Ubuntu'), null)
})
