import { HTTP_STATUS } from '../constants/httpConstants.js'
import { AuditLog } from '../models/AuditLog.js'
import { Bank } from '../models/Bank.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { findOwnBank, licenseState } from './bank.common.js'

const defaultsOf = (bank) => ({
  cash_holding_limit: bank.agent_defaults?.cash_holding_limit ?? null,
  cash_holding_days: bank.agent_defaults?.cash_holding_days ?? null,
})

export async function getBankSettings(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return
    res.json({
      bank: {
        name: bank.bank_name,
        address: bank.address,
        phone: bank.phone,
        ceo: bank.name_ceo ?? null,
        designation: bank.designation ?? null,
        licenseExpiry: bank.license_expiry,
        graceEnd: bank.compliance_status?.grace_period_end ?? null,
        ...licenseState(bank),
      },
      agentDefaults: defaultsOf(bank),
    })
  } catch (error) {
    console.error('Get bank settings error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load the settings.' })
  }
}

export async function updateAgentDefaults(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return
    const next = req.agentDefaults
    await withAuditTransaction(async (session) => {
      await Bank.updateOne(
        { _id: bank._id },
        { $set: { agent_defaults: next, 'audit_trail.modified_at': new Date(), 'audit_trail.modified_by': req.auth.sub } },
        { session },
      )
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'banks',
        document_id: bank._id,
        description: `Default agent limits updated (limit: ${next.cash_holding_limit}, days: ${next.cash_holding_days})`,
        changed_field: 'agent_defaults',
        previous_value: defaultsOf(bank),
        new_value: next,
        updated_by: req.auth.sub,
      }], { session })
    })
    res.json({ agentDefaults: next })
  } catch (error) {
    console.error('Update agent defaults error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to save the defaults.' })
  }
}
