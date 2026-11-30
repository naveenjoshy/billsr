import fs from 'node:fs'
import mongoose from 'mongoose'
import dotenv from 'dotenv'
import { Handover } from '../models/Handover.js'
import { Transaction } from '../models/Transaction.js'

// Backfills transactions created before handover_status existed.
// Dry run by default; pass --apply to write.
// Legacy rows (no handover_status field) with collect_date <= a handover's to_date are
// marked handed_over and linked to the earliest handover covering them. Rows after the
// last handover, and all other legacy rows, are set to 'pending'. Re-running is a no-op.

const envPath = fs.existsSync('.env.local')
  ? '.env.local'
  : fs.existsSync('backend/.env.local')
    ? 'backend/.env.local'
    : '.env'
dotenv.config({ path: envPath })

const apply = process.argv.includes('--apply')

async function run() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB })
  console.log(`Mode: ${apply ? 'APPLY' : 'DRY RUN'} | db=${mongoose.connection.name}`)

  const handovers = await Handover.find({}).sort({ agent_id: 1, to_date: 1 }).lean()
  const legacy = { handover_status: { $exists: false } }
  let handedOver = 0

  let prev = null
  for (const h of handovers) {
    const samePrev = prev && String(prev.agent_id) === String(h.agent_id) ? prev : null
    const collect = { $lte: h.to_date }
    if (samePrev) collect.$gt = samePrev.to_date
    const filter = {
      ...legacy,
      agent_id: h.agent_id,
      transaction_status: { $ne: 'C' },
      collect_date: collect,
    }
    if (apply) {
      const res = await Transaction.updateMany(filter, {
        $set: { handover_status: 'handed_over', handover_id: h._id },
      })
      handedOver += res.modifiedCount
    } else {
      handedOver += await Transaction.countDocuments(filter)
    }
    prev = h
  }

  let pending
  if (apply) {
    const res = await Transaction.updateMany(legacy, { $set: { handover_status: 'pending' } })
    pending = res.modifiedCount
  } else {
    pending = await Transaction.countDocuments(legacy)
  }

  console.log(`Handovers scanned: ${handovers.length}`)
  console.log(`Legacy rows ${apply ? 'marked handed_over' : 'to mark handed_over'}: ${handedOver}`)
  console.log(`Remaining legacy rows ${apply ? 'set to pending' : 'to set to pending'}: ${pending}`)
  await mongoose.disconnect()
}

run().catch(async (err) => {
  console.error('Backfill failed:', err.message)
  await mongoose.disconnect()
  process.exit(1)
})
