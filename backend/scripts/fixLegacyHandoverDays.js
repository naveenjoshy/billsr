// One-time fix for handover dates saved while the server clock was UTC.
// Dry run by default: lists what would change. Pass --apply to write the changes.
import fs from 'node:fs'
import mongoose from 'mongoose'
import dotenv from 'dotenv'
import { Agent } from '../models/Agent.js'
import { Handover } from '../models/Handover.js'
import { legacyUtcEdgeToIst } from '../utils/istDay.js'

const envPath = fs.existsSync('.env.local')
    ? '.env.local'
    : fs.existsSync('backend/.env.local')
        ? 'backend/.env.local'
        : '.env'
dotenv.config({ path: envPath })

const apply = process.argv.includes('--apply')

// Field name and whether it marks a day start or day end.
const changesFor = (doc, fields) =>
    Object.fromEntries(fields.flatMap(([field, edge]) => {
        const fixed = legacyUtcEdgeToIst(doc[field], edge)
        return fixed ? [[field, fixed]] : []
    }))

await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB })

const report = { agents: 0, handovers: 0, skipped: 0 }

const agents = await Agent.find({ last_handover_date: { $ne: null } }).select('last_handover_date').lean()
for (const agent of agents) {
    const set = changesFor(agent, [['last_handover_date', 'end']])
    if (!Object.keys(set).length) continue
    report.agents++
    console.log(`agent ${agent._id}: ${agent.last_handover_date.toISOString()} -> ${set.last_handover_date.toISOString()}`)
    if (apply) await Agent.updateOne({ _id: agent._id }, { $set: set })
}

const handovers = await Handover.find({}).select('from_date to_date requested_to_date').lean()
for (const handover of handovers) {
    const set = changesFor(handover, [['from_date', 'start'], ['to_date', 'end'], ['requested_to_date', 'end']])
    if (!Object.keys(set).length) continue
    console.log(`handover ${handover._id}: ${JSON.stringify(set)}`)
    if (!apply) {
        report.handovers++
        continue
    }
    try {
        await Handover.updateOne({ _id: handover._id }, { $set: set })
        report.handovers++
    } catch (err) {
        // Another handover already covers that India day (unique agent and day index): leave this one for a person.
        if (err?.code !== 11000) throw err
        report.skipped++
        console.log(`  skipped: a handover for that day already exists`)
    }
}

console.log(apply ? 'Applied:' : 'Dry run, nothing written:', report)
await mongoose.disconnect()
