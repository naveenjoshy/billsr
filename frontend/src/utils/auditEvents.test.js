import { it } from 'node:test'
import assert from 'node:assert/strict'
import { addNewerEvents, addOlderEvents } from './auditEvents.js'

const rows = (...ids) => ids.map((id) => ({ id }))

it('keeps older rows when a live update arrives, without repeating any', () => {
  const loaded = addOlderEvents(rows(3, 2), rows(2, 1))
  assert.deepEqual(loaded, rows(3, 2, 1))
  assert.deepEqual(addNewerEvents(loaded, rows(4, 3, 2)), rows(4, 3, 2, 1))
  assert.equal(addNewerEvents(loaded, rows(3, 2)), loaded)
})
