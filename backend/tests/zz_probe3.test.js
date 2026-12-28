import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { Scheme } from '../models/Scheme.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { touchEnrollableSchemes } from '../utils/enrolment.js'
let rs
beforeAll(async () => { rs = await startReplSet(); await Scheme.init() }, 120000)
afterAll(async () => { await stopReplSet(rs) })
it('two onboardings into one scheme at the same time', async () => {
  const bankId = new mongoose.Types.ObjectId()
  const [scheme] = await Scheme.create([{ bank_id: bankId, scheme_name: 'Daily', status: 'A' }])
  const onboard = () => withAuditTransaction(async (session) => {
    await touchEnrollableSchemes(bankId, [scheme._id], session)
    await new Promise((r) => setTimeout(r, 200)) // other steps: customer, enrolment, audit row
    return 'ok'
  })
  const results = await Promise.allSettled([onboard(), onboard(), onboard()])
  console.log('RESULTS ' + JSON.stringify(results.map((r) => r.status === 'fulfilled' ? 'ok' : (r.reason.errorLabels || r.reason.message).toString().slice(0, 80))))
}, 120000)
