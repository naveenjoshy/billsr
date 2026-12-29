import assert from 'node:assert/strict'
import { test, mock } from 'node:test'
import { IDLE_LIMIT_MS, startIdleWatch } from './idleWatch.js'

test('reports idle only after the limit without any use', () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  const target = new EventTarget()
  const data = new Map()
  const storage = { getItem: (k) => data.get(k), setItem: (k, v) => data.set(k, v) }
  let idle = 0
  const stop = startIdleWatch(() => { idle += 1 }, { target, storage })

  mock.timers.tick(IDLE_LIMIT_MS - 60_000)
  target.dispatchEvent(new Event('pointerdown'))
  mock.timers.tick(IDLE_LIMIT_MS - 60_000)
  assert.equal(idle, 0)

  mock.timers.tick(60_000)
  assert.ok(idle > 0)
  stop()
  mock.timers.reset()
})
