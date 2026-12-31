import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectionList } from './collectionList.js'

const customers = [{ _id: 'b', name: 'Bala' }, { _id: 'a', name: 'Anu' }, { _id: 'c', name: 'Chitra' }, { _id: 'x', name: 'Locked', locked: true }]
const routes = [{ _id: 'r1', customerIds: ['a', 'x'] }, { _id: 'r2', customerIds: [] }, { _id: 'r3', customerIds: ['b'] }]
const list = (paid, selected, r = routes) => collectionList(r, customers, new Set(paid), selected, (c) => !c.locked)
const ids = (result) => result.pending.map((c) => c._id)

test('moves to the next route with someone to collect from, wrapping round', () => {
  assert.equal(list([], 'r1').route._id, 'r1')
  assert.equal(list(['a'], 'r1').route._id, 'r3')
  assert.equal(list(['b'], 'r3').route._id, 'r1')
})

test('lists customers on no route once the routes are done, then nothing', () => {
  assert.deepEqual(ids(list(['a', 'b'], 'r1')), ['c'])
  assert.deepEqual(ids(list(['a', 'b', 'c'], 'r1')), [])
  assert.deepEqual(ids(list([], '', [])), ['a', 'b', 'c'])
})
