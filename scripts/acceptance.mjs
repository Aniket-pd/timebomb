// Independent checks on evidence from the built-in two-journey demonstration.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {readRunDirectory,runFile} from '../src/paths.mjs'

if (!process.argv[2]) throw Error('Pass a completed demo directory')
const directory = readRunDirectory(process.argv[2])
const results = JSON.parse(readFileSync(runFile(directory, 'results.json'), 'utf8'))
const phases = ['old', 'prepare', 'activate', 'new']
const byKey = new Map(results.map(r => [[r.kind, r.from, r.to].join('/'), r]))
assert.equal(results.length, 32)
assert.equal(byKey.size, 32, 'Duplicate or missing trial')
const losses = []
for (const kind of ['editor', 'profile']) {
  for (const from of phases) {
    for (const to of phases) {
      const key = [kind, from, to].join('/')
      const record = byKey.get(key)
      assert.ok(record, key)
      assert.equal(record.cut, 'typed')
      assert.equal(record.status, 200, key)
      assert.match(record.message, /saved/i)
      assert.ok(record.durationMs > 0)
      const legacy = from === 'old' || from === 'prepare'
      const expectedLoss = legacy ? to === 'new' : kind === 'editor' && to === 'old'
      assert.equal(record.ok, !expectedLoss, key)
      assert.equal(record.expected === record.actual, record.ok, key)
      if (!record.ok) losses.push(key)
    }
  }
}
console.log('Verified both release matrices. Confirmed false saves:', losses.join(', '))
