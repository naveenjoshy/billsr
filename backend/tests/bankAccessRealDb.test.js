import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { startReplSet, stopReplSet } from './mongoReplSet.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { bankAccessError } from '../utils/bankAccess.js'

let replSet
beforeAll(async () => { replSet = await startReplSet() }, 120000)
afterAll(async () => { await stopReplSet(replSet) })

it('blocks both the bank login and its agents once the bank is suspended', async () => {
  const bankUser = new mongoose.Types.ObjectId()
  const agentUser = new mongoose.Types.ObjectId()
  const bank = await Bank.create({ user_id: bankUser, bank_name: 'B', address: 'A', phone: '9000000000', license_expiry: new Date(Date.now() + 86400e3) })
  await Agent.collection.insertOne({ user_id: agentUser, bank_id: bank._id })

  assert.equal(await bankAccessError(bankUser, 'Bank'), null)
  assert.equal(await bankAccessError(agentUser, 'Agent'), null)
  await Bank.updateOne({ _id: bank._id }, { 'compliance_status.account_status': 'Suspended' })
  assert.equal((await bankAccessError(bankUser, 'Bank')).errorStatus, 403)
  assert.equal((await bankAccessError(agentUser, 'Agent')).errorStatus, 403)
  assert.equal(await bankAccessError(agentUser, 'Superadmin'), null)
})
