import { AuditLog } from '../models/AuditLog.js'

const DAY_MS = 24 * 60 * 60 * 1000
const row = (collection_name, updated_date) => new AuditLog({
  collection_name,
  document_id: '64b000000000000000000001',
  description: 'test',
  updated_by: '64b000000000000000000002',
  updated_date,
})

describe('audit log retention', () => {
  it('deletes each row when its own expires_at passes', () => {
    const expiring = AuditLog.schema.indexes().find(([, options]) => options?.expireAfterSeconds !== undefined)
    expect(expiring).toEqual([{ expires_at: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })])
  })

  it('keeps collection (transactions) records for 365 days', async () => {
    const start = new Date('2026-01-01T00:00:00Z')
    const doc = row('transactions', start)
    await doc.validate()
    expect(doc.expires_at.getTime() - start.getTime()).toBe(365 * DAY_MS)
  })

  it('keeps every other record for 7 years', async () => {
    const start = new Date('2026-01-01T00:00:00Z')
    const doc = row('customers', start)
    await doc.validate()
    expect(doc.expires_at.getTime() - start.getTime()).toBe(7 * 365 * DAY_MS)
  })

  it('keeps the descending date index the audit page sorts on', () => {
    const indexes = AuditLog.schema.indexes().map(([fields]) => fields)
    expect(indexes).toContainEqual({ updated_date: -1 })
  })
})
