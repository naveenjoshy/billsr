import { describe, it, expect, vi } from 'vitest'

vi.mock('./apiClient', () => ({
  post: vi.fn(),
  request: vi.fn(async (url) => {
    const page = Number(new URL(url, 'http://x').searchParams.get('page'))
    // Page 2 repeats the last row of page 1, as happens when an entry is posted in between.
    return { totalPages: 3, transactions: [{ transactId: `t${page}` }, { transactId: `t${page + 1}` }] }
  }),
}))

import { request } from './apiClient'
import { getAllBankTransactions } from './bankService'

describe('getAllBankTransactions', () => {
  it('reads every page with the same filters and drops repeats', async () => {
    const rows = await getAllBankTransactions({ status: 'A', page: 7, pageSize: 10 })

    expect(rows.map((r) => r.transactId)).toEqual(['t1', 't2', 't3', 't4'])
    expect(request).toHaveBeenCalledTimes(3)
    for (const [url] of request.mock.calls) expect(url).toContain('pageSize=100')
    expect(request.mock.calls[0][0]).toContain('status=A')
  })
})
