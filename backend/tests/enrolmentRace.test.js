import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { Scheme } from '../models/Scheme.js'
import { touchEnrollableSchemes, SCHEME_UNAVAILABLE } from '../utils/enrolment.js'

// Real replica set: transactions need one, and the write conflict below only happens on a real server.
let replSet
beforeAll(async () => {
  replSet = await startReplSet()
  await Scheme.init() // index builds block transaction writes, so finish them first
}, 120000)
afterAll(async () => { await stopReplSet(replSet) })

describe('enrolling in a scheme while it is deleted', () => {
  it('a delete cannot commit while an enrolment on the same scheme is open', async () => {
    const bankId = new mongoose.Types.ObjectId()
    const [scheme] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Race', status: 'A' }])

    const enrolSession = await mongoose.startSession()
    const deleteSession = await mongoose.startSession()
    try {
      enrolSession.startTransaction()
      await touchEnrollableSchemes(bankId, [scheme._id], enrolSession)
      deleteSession.startTransaction()
      await expect(Scheme.deleteOne({ _id: scheme._id }, { session: deleteSession })).rejects.toThrow()
      await deleteSession.abortTransaction().catch(() => null)
      await enrolSession.commitTransaction()
    } finally {
      await enrolSession.endSession()
      await deleteSession.endSession()
    }
    expect(await Scheme.countDocuments({ _id: scheme._id })).toBe(1)
  })

  it('refuses a suspended scheme, another bank\'s scheme and a missing scheme', async () => {
    const bankId = new mongoose.Types.ObjectId()
    const [active] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Active', status: 'A' }])
    const [suspended] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Paused', status: 'S' }])
    const [foreign] = await Scheme.create([{ bank_id: new mongoose.Types.ObjectId(), scheme_name: 'Other', status: 'A' }])
    const missing = new mongoose.Types.ObjectId()

    for (const bad of [[suspended._id], [foreign._id], [missing], [active._id, foreign._id]]) {
      const session = await mongoose.startSession()
      try {
        await expect(session.withTransaction(() => touchEnrollableSchemes(bankId, bad, session)))
          .rejects.toMatchObject({ code: SCHEME_UNAVAILABLE })
      } finally {
        await session.endSession()
      }
    }
  })
})
