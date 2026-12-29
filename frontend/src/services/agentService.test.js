import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('./apiClient', () => ({ request: vi.fn(async () => ({ ok: true })) }))
vi.mock('../utils/offlineCollections', () => ({
  applyOutboxToAgentHome: vi.fn((data) => data),
  generateClientTxId: vi.fn(() => 'generated-id'),
  listOfflineTransactions: vi.fn(async () => []),
  loadAgentHomeSnapshot: vi.fn(),
  saveAgentHomeSnapshot: vi.fn(async () => {}),
}))

import { request } from './apiClient'
import { createAgentTransaction, getAgentLedger } from './agentService'

describe('agentService', () => {
  beforeEach(() => vi.clearAllMocks())

  it('adds the date filter to the ledger URL only when a date is given', async () => {
    await getAgentLedger('2026-12-09')
    expect(request).toHaveBeenLastCalledWith('/api/agent/ledger?date=2026-12-09')

    await getAgentLedger()
    expect(request).toHaveBeenLastCalledWith('/api/agent/ledger')
  })

  it('posts a transaction with a generated client id when none is given', async () => {
    await createAgentTransaction({ customerId: 'c1', amount: 100 })
    const [path, options] = request.mock.calls.at(-1)
    expect(path).toBe('/api/agent/transact')
    expect(options.method).toBe('POST')
    expect(options.timeout).toBe(20000)
    expect(JSON.parse(options.body)).toEqual({ customerId: 'c1', amount: 100, clientTxId: 'generated-id' })
  })

  it('keeps a client id the caller already set, so retries stay idempotent', async () => {
    await createAgentTransaction({ customerId: 'c1', amount: 100, clientTxId: 'kept' })
    const [, options] = request.mock.calls.at(-1)
    expect(JSON.parse(options.body).clientTxId).toBe('kept')
  })
})
