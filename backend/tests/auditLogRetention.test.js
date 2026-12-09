import { AuditLog } from '../models/AuditLog.js'

describe('audit log retention', () => {
  it('deletes audit rows 7 years after their date', () => {
    const expiring = AuditLog.schema.indexes().find(([, options]) => options?.expireAfterSeconds !== undefined)
    expect(expiring).toEqual([{ updated_date: 1 }, expect.objectContaining({ expireAfterSeconds: 7 * 365 * 24 * 60 * 60 })])
  })

  it('keeps the descending date index the audit page sorts on', () => {
    const indexes = AuditLog.schema.indexes().map(([fields]) => fields)
    expect(indexes).toContainEqual({ updated_date: -1 })
  })
})
