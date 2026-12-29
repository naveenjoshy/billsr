import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import 'fake-indexeddb/auto'

// The outbox lives in IndexedDB and checks for `window`; give the Node test run a minimal window.
let offline
beforeAll(async () => {
  globalThis.window = globalThis
  globalThis.dispatchEvent ??= () => true
  // Node has no navigator.onLine; a browser on a working connection reports true.
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
  offline = await import('./offlineCollections')
})

const user = { _id: 'agent-1', userID: 'agent-1' }
const payload = (n) => ({ customerId: 'c1', schemeId: 's1', type: 'D', amount: n, mode: 'C', transactTime: '2026-01-01T10:00:00.000Z' })

describe('syncOfflineTransactions', () => {
  beforeEach(async () => {
    const items = await offline.listOfflineTransactions(user)
    for (const item of items) await offline.removeOfflineTransaction(item.clientTxId)
  })

  it('sends each queued entry once and removes it after the server accepts it', async () => {
    await offline.enqueueOfflineTransaction(user, payload(100), { customerName: 'Asha' })
    await offline.enqueueOfflineTransaction(user, payload(200), { customerName: 'Asha' })
    const submit = vi.fn(async () => ({ ok: true }))

    const result = await offline.syncOfflineTransactions(user, submit)

    expect(submit).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ syncedCount: 2, failedCount: 0, remainingCount: 0, stoppedOffline: false })
    expect(await offline.listOfflineTransactions(user)).toEqual([])
  })

  it('stops on a server error and keeps the entry pending for a later retry', async () => {
    await offline.enqueueOfflineTransaction(user, payload(100), { customerName: 'Asha' })
    const submit = vi.fn(async () => {
      throw Object.assign(new Error('Server error'), { status: 500 })
    })

    const result = await offline.syncOfflineTransactions(user, submit)

    expect(result.stoppedOffline).toBe(true)
    expect(result.remainingCount).toBe(1)
    const [item] = await offline.listOfflineTransactions(user)
    expect(item.status).toBe('pending')
  })

  it('marks a rejected entry as failed and carries on with the rest', async () => {
    await offline.enqueueOfflineTransaction(user, payload(100), { customerName: 'Asha' })
    await offline.enqueueOfflineTransaction(user, payload(200), { customerName: 'Asha' })
    const submit = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Balance too low'), { status: 400 }))
      .mockResolvedValueOnce({ ok: true })

    const result = await offline.syncOfflineTransactions(user, submit)

    expect(submit).toHaveBeenCalledTimes(2)
    expect(result.syncedCount).toBe(1)
    expect(result.failedCount).toBe(1)
    const [item] = await offline.listOfflineTransactions(user)
    expect(item.status).toBe('failed')
    expect(item.errorMessage).toBe('Balance too low')
  })
})

describe('submitAfterOutbox', () => {
  beforeEach(async () => {
    const items = await offline.listOfflineTransactions(user)
    for (const item of items) await offline.removeOfflineTransaction(item.clientTxId)
  })

  it('uploads the waiting entry before posting the new one', async () => {
    await offline.enqueueOfflineTransaction(user, payload(100))
    const submit = vi.fn(async () => ({ ok: true }))

    await offline.submitAfterOutbox(user, payload(200), submit)

    expect(submit.mock.calls.map(([p]) => p.amount)).toEqual([100, 200])
  })

  it('does not post the new entry while an older one cannot be uploaded', async () => {
    await offline.enqueueOfflineTransaction(user, payload(100))
    const submit = vi.fn(async () => {
      throw Object.assign(new Error('Server error'), { status: 500 })
    })

    await expect(offline.submitAfterOutbox(user, payload(200), submit)).rejects.toMatchObject({ message: 'Server unreachable', waiting: 1, reason: 'Server error' })

    expect(submit).toHaveBeenCalledTimes(1)
  })
})
