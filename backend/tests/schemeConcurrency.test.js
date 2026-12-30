import { jest } from '@jest/globals'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { Bank } from '../models/Bank.js'
import { Scheme } from '../models/Scheme.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Transaction } from '../models/Transaction.js'
import { AuditLog } from '../models/AuditLog.js'
import { updateScheme, deleteScheme } from '../controllers/bank.schemes.controller.js'
import { withLeases, withTxLock } from '../utils/txLock.js'
import { schemeLockKey, touchEnrollableSchemes } from '../utils/enrolment.js'
import { createMockRes } from './helpers.js'

// Real replica set. Several writers touch the same scheme at once; none may fail with a database conflict.
let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  await Promise.all([Scheme.init(), CustomerScheme.init(), Transaction.init(), AuditLog.init()])
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })
afterEach(() => jest.restoreAllMocks())

const userId = new mongoose.Types.ObjectId().toString()
const bankId = new mongoose.Types.ObjectId()

function stubBank() {
  jest.spyOn(Bank, 'findOne').mockImplementation(() => ({ lean: async () => ({ _id: bankId, user_id: userId }) }))
}

// Same arrangement as onboarding: scheme leases first, then a retrying transaction.
const onboardInto = (schemeId, agentId) => withLeases([schemeLockKey(schemeId)], () =>
  withTxLock(`onboard_${agentId}`, async (session) => {
    await touchEnrollableSchemes(bankId, [schemeId], session)
    await new Promise((r) => setTimeout(r, 100))
  }))

describe('simultaneous writes to one scheme', () => {
  it('several updates at once all succeed', async () => {
    stubBank()
    const [scheme] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Base', status: 'A' }])
    const calls = Array.from({ length: 3 }, (_, i) => {
      const res = createMockRes()
      return updateScheme({ auth: { sub: userId }, params: { id: String(scheme._id) }, body: { scheme_name: `Name ${i}` } }, res)
        .then(() => res)
    })
    const results = await Promise.all(calls)
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200])
  })

  it('refuses a blank new name and keeps the old one', async () => {
    stubBank()
    const [scheme] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Kept', status: 'A' }])
    const res = createMockRes()
    await updateScheme({ auth: { sub: userId }, params: { id: String(scheme._id) }, body: { scheme_name: '   ' } }, res)
    expect(res.statusCode).toBe(400)
    expect((await Scheme.findById(scheme._id).lean()).scheme_name).toBe('Kept')
  })

  it('onboardings into one scheme at once all succeed, and so does a delete of another scheme', async () => {
    stubBank()
    const [popular] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Popular', status: 'A' }])
    const [unused] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Unused', status: 'A' }])
    const onboardings = [1, 2, 3].map(() => onboardInto(popular._id, new mongoose.Types.ObjectId()))
    const del = createMockRes()
    const deleting = deleteScheme({ auth: { sub: userId }, params: { id: String(unused._id) } }, del)
    await expect(Promise.all([...onboardings, deleting])).resolves.toBeDefined()
    expect(del.statusCode).toBe(200)
    expect(await Scheme.countDocuments({ _id: unused._id })).toBe(0)
  })
})
