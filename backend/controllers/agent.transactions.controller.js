import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { AuditLog } from '../models/AuditLog.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Customer } from '../models/Customer.js'
import { Handover } from '../models/Handover.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { roundMoney, startsNewCycle } from '../utils/schemeOpening.js'
import { sendIfLockBusy, withLeases, withTxLock } from '../utils/txLock.js'
import { schemeLockKey } from '../utils/enrolment.js'
import { emitToBank, emitToAgent } from '../realtime/socket.js'
import { DAY_MS, effectiveStatus, num } from './bank.common.js'
import { BLOCK_UPLOAD_WINDOW_MS } from '../utils/bankAccess.js'
import { istDayLabel } from '../utils/istDay.js'
import { buildReceiptNo, nextReceiptSequence } from '../utils/receipt.js'

// The customer's own monthly target for the scheme, falling back to the scheme default.
// Receipt-only data: a failed read is logged and leaves the target off the receipt, without failing the saved transaction.
async function findMonthlyTarget(populated) {
  try {
    const customerId = populated.customer_id?._id
    const schemeId = populated.scheme_id?._id
    const cs = customerId && schemeId
      ? await CustomerScheme.findOne({ customer_id: customerId, scheme_id: schemeId }).select('monthly_target').lean()
      : null
    const raw = cs?.monthly_target ?? populated.scheme_id?.default_monthly_target
    return raw != null ? num(raw) : null
  } catch (err) {
    console.error('Monthly target lookup failed:', err)
    return null
  }
}

function formatAgentTransactionResponse(populated, overrides = {}) {
  return {
    _id: String(populated._id),
    receiptNo: populated.receipt_no,
    clientTxId: populated.client_tx_id || null,
    customer: populated.customer_id?.name || populated.customer_id?.shop_name || null,
    shopName: populated.customer_id?.shop_name || '',
    accountNo: populated.customer_id?.account_no ?? null,
    phone: populated.customer_id?.phone || '',
    scheme: populated.scheme_id?.scheme_name || null,
    receiptConfig: populated.scheme_id?.receipt_config || null,
    amount: Number(populated.transact_amt),
    type: populated.transact_type,
    mode: populated.transact_mode,
    openingBalance: overrides.openingBalance ?? num(populated.balance_snapshot?.opening_bal),
    newBalance: overrides.newBalance ?? num(populated.balance_snapshot?.new_balance),
    monthlyTarget: overrides.monthlyTarget ?? null,
    agentPhone: populated.agent_id?.phone_no || '',
    bankPhone: populated.bank_id?.phone || '',
    status: populated.transaction_status,
    at: populated.collect_date,
    transactTime: populated.collect_date,
    transactionTime: populated.collect_date,
  }
}

// A phone without signal can upload its saved entries for this long.
const OFFLINE_UPLOAD_MS = 7 * DAY_MS

const REPLAY_CONFLICT_MSG = 'Client transaction ID was already used for a different transaction.'

// Checks the request fields. Returns the cleaned values, or an error message for the user.
function parseTransactionInput(body) {
  const { customerId, schemeId, amount, type = 'D', mode = 'C', clientTxId } = body ?? {}
  const clientId = typeof clientTxId === 'string' && clientTxId.trim() ? clientTxId.trim() : null
  if (clientId && clientId.length > 100) return { error: 'Invalid client transaction ID.' }
  if (!customerId || !mongoose.isValidObjectId(customerId)) return { error: 'Valid customer ID is required.' }
  if (schemeId && !mongoose.isValidObjectId(schemeId)) return { error: 'Valid scheme ID is required.' }
  if (type !== 'D' && type !== 'W') return { error: 'Transaction type must be D (Deposit) or W (Withdrawal).' }
  if (mode !== 'C' && mode !== 'T') return { error: 'Transaction mode must be C (Cash) or T (Transfer).' }
  const rawAmount = Number(amount)
  const transactAmount = Number.isFinite(rawAmount) ? roundMoney(rawAmount) : NaN
  if (!Number.isFinite(transactAmount) || transactAmount <= 0) return { error: 'Valid positive amount is required.' }
  // One spelling per id: the balance locks are keyed by these strings, and hex ids also parse in capitals.
  const canonical = (id) => String(new mongoose.Types.ObjectId(id))
  return { input: { customerId: canonical(customerId), schemeId: schemeId && canonical(schemeId), type, mode, clientTxId: clientId, transactAmount } }
}

// A reused client id only counts as a replay when it matches this request's customer, type and amount.
const isSameReplay = (doc, { customerId, type, transactAmount }) =>
  String(doc.customer_id?._id ?? doc.customer_id) === String(customerId) &&
  doc.transact_type === type &&
  num(doc.transact_amt) === transactAmount

// True for an entry collected around a bank block that lifted recently: the phone could not upload it then.
async function isFromLiftedBlock(bankId, txMs, nowMs) {
  const bank = await Bank.findById(bankId).select('compliance_status').lean()
  const { block_from: from, block_until: until } = bank?.compliance_status ?? {}
  if (!from || !until || nowMs - new Date(until).getTime() > BLOCK_UPLOAD_WINDOW_MS) return false
  // Entries this long before the block were still within the normal limit when it began.
  return txMs >= new Date(from).getTime() - OFFLINE_UPLOAD_MS
}

// Allows backdating for offline entries. Rejects future dates and dates inside a confirmed handover.
// Returns the time to record (now when none was sent), or an error message.
async function resolveTransactionTime(agent, rawClientTime, now) {
  if (rawClientTime == null || rawClientTime === '') return { txTime: now }
  const parsed = new Date(rawClientTime)
  if (isNaN(parsed.getTime())) return { error: 'Invalid transaction date.' }
  if (parsed.getTime() > now.getTime() + 5 * 60 * 1000) return { error: 'Transaction date cannot be in the future.' }
  if (parsed.getTime() < now.getTime() - OFFLINE_UPLOAD_MS && !(await isFromLiftedBlock(agent.bank_id, parsed.getTime(), now.getTime()))) {
    return { error: 'Transactions can only be backdated up to 7 days.' }
  }
  if (agent.last_handover_date) {
    const lastHandoverMs = new Date(agent.last_handover_date).getTime()
    let effectiveCutoffMs = lastHandoverMs
    // When a handover was confirmed for today, last_handover_date is 23:59:59.999 of today;
    // allow collections made after the latest handover's actual confirmed_at timestamp.
    if (lastHandoverMs > now.getTime()) {
      const latestHandover = await Handover.findOne({ agent_id: agent._id })
        .sort({ confirmed_at: -1 })
        .select('confirmed_at')
        .lean()
      effectiveCutoffMs = latestHandover?.confirmed_at
        ? new Date(latestHandover.confirmed_at).getTime()
        : lastHandoverMs
    }
    if (parsed.getTime() <= effectiveCutoffMs) {
      return { error: 'Transaction date falls within an already confirmed handover period.' }
    }
  }
  return { txTime: parsed }
}

// Bank approval status. Old records may have no status, so read it the way the bank screens do.
// Returns the message to show when the customer cannot take entries, or null.
function customerBlockMessage(customer) {
  const status = effectiveStatus(customer)
  if (status === 'A') return null
  if (status === 'P') {
    return `Customer "${customer.name}" enrollment is pending bank approval. Transactions are enabled once approved by the bank.`
  }
  if (status === 'I') {
    return `Customer "${customer.name}" is currently deactivated. Please contact the branch to reactivate account.`
  }
  if (status === 'R') return `Customer "${customer.name}" enrollment was rejected by the bank.`
  return null
}

function schemeBlockMessage(scheme, type) {
  if (scheme?.status !== 'A') return 'Selected scheme does not exist or is inactive.'
  if (type === 'W' && scheme.permitted_operation === 'S') return `Withdrawals are not permitted for scheme '${scheme.scheme_name}' (Deposit Only).`
  return null
}

// Picks the scheme for this entry: the requested one (active, and enrolled when the customer has enrolments),
// else the customer's first enrolled scheme, else any active scheme of the bank.
async function resolveScheme(agent, schemeId, enrolledCustomerSchemes) {
  if (schemeId) {
    const activeScheme = await Scheme.findOne({ _id: schemeId, bank_id: agent.bank_id, status: 'A' }).lean()
    if (!activeScheme) return { error: 'Selected scheme does not exist or is inactive.' }
    if (enrolledCustomerSchemes.length > 0) {
      const isEnrolled = enrolledCustomerSchemes.some((cs) => String(cs.scheme_id?._id || cs.scheme_id) === String(schemeId))
      if (!isEnrolled) {
        return {
          error: `Customer is not enrolled in scheme '${activeScheme.scheme_name}'. Only customer's enrolled schemes are available for transactions.`,
        }
      }
    }
    return { finalSchemeId: schemeId, activeScheme }
  }
  if (enrolledCustomerSchemes.length > 0 && enrolledCustomerSchemes[0].scheme_id) {
    const activeScheme = enrolledCustomerSchemes[0].scheme_id
    if (activeScheme.status !== 'A') return { error: 'Selected scheme does not exist or is inactive.' }
    return { finalSchemeId: activeScheme._id, activeScheme }
  }
  const activeScheme = await Scheme.findOne({ bank_id: agent.bank_id, status: 'A' }).lean()
  if (!activeScheme) return { error: 'No active scheme found.' }
  return { finalSchemeId: activeScheme._id, activeScheme }
}

// Runs inside the customer-and-scheme lock and transaction: reads the running balance, checks it, and writes the entry.
async function postLedgerEntry(session, { agent, customerId, finalSchemeId, enrolledCustomerSchemes, type, mode, transactAmount, txTime: collectedAt, clientTxId, movedAway }) {
  // A concurrent request with the same client id may have committed while we waited for the lock. Checked before
  // the balance is read, so a repeat is answered with what was saved and never judged against its own effect.
  if (clientTxId) {
    const replay = await Transaction.findOne({ agent_id: agent._id, client_tx_id: clientTxId }).session(session).lean()
    if (replay) {
      if (!isSameReplay(replay, { customerId, type, transactAmount })) {
        return { errorStatus: HTTP_STATUS.CONFLICT, errorMessage: REPLAY_CONFLICT_MSG }
      }
      return { transaction: replay, idempotentHit: true }
    }
  }

  // Checked again here: the bank may have switched the customer or scheme off while this entry waited for the lock.
  const customerNow = await Customer.findById(customerId).session(session).lean()
  const schemeNow = await Scheme.findById(finalSchemeId).session(session).lean()
  const refusal = (customerNow ? customerBlockMessage(customerNow) : 'Customer not found.') || schemeBlockMessage(schemeNow, type)
  if (refusal) return { errorStatus: HTTP_STATUS.BAD_REQUEST, errorMessage: refusal }

  const lastTx = await Transaction.findOne({
    customer_id: customerId,
    scheme_id: finalSchemeId,
    transaction_status: { $ne: 'C' },
  })
    .session(session)
    .sort({ collect_date: -1, _id: -1 })
    .lean()

  // The running balance comes from the newest row, so an entry older than it would be left out of the balance.
  let txTime = collectedAt
  if (lastTx && txTime < lastTx.collect_date) {
    // The new agent collected before this one uploaded. The money was taken, so it is recorded right after.
    // shortcut: across a month change it then counts in the later month; recalculate later rows instead if that happens.
    if (movedAway) txTime = new Date(new Date(lastTx.collect_date).getTime() + 1)
    else return {
      errorStatus: HTTP_STATUS.BAD_REQUEST,
      errorMessage: 'This entry is earlier than the latest entry for this customer and scheme.',
    }
  }

  // Read under the scheme lock: a scheme deleted after the first check must not receive this entry.
  const scheme = await Scheme.findById(finalSchemeId).session(session).select('reset_opening_monthly').lean()
  if (!scheme) {
    return { errorStatus: HTTP_STATUS.BAD_REQUEST, errorMessage: 'Selected scheme does not exist or is inactive.' }
  }
  const { reset_opening_monthly: resetMonthly } = scheme

  // The bank may have removed this scheme from the customer since the first check. Writing to the enrolment also
  // makes a removal that runs at the same time conflict with this entry, so one of the two is redone.
  if (enrolledCustomerSchemes.length > 0) {
    const { matchedCount } = await CustomerScheme.updateOne({ customer_id: customerId, scheme_id: finalSchemeId }, { $set: {} }, { session })
    if (matchedCount === 0) {
      return { errorStatus: HTTP_STATUS.BAD_REQUEST, errorMessage: 'This scheme was just removed from the customer. Refresh and choose another.' }
    }
  }

  let openingBal = null
  if (startsNewCycle(lastTx?.collect_date, txTime, resetMonthly)) {
    openingBal = 0
  } else if (lastTx && lastTx.balance_snapshot?.new_balance != null) {
    openingBal = roundMoney(Number(lastTx.balance_snapshot.new_balance))
  } else {
    const custScheme = enrolledCustomerSchemes.find(
      (cs) => String(cs.scheme_id?._id || cs.scheme_id) === String(finalSchemeId),
    )
    if (custScheme && custScheme.scheme_opening_amount != null) {
      openingBal = roundMoney(Number(custScheme.scheme_opening_amount))
    }
  }

  if (openingBal == null) {
    return {
      errorStatus: HTTP_STATUS.BAD_REQUEST,
      errorMessage: 'No ledger balance on record for this scheme.',
    }
  }

  // STRICT WITHDRAWAL BALANCE CHECK
  if (type === 'W' && transactAmount > openingBal) {
    return {
      errorStatus: HTTP_STATUS.BAD_REQUEST,
      errorMessage: `Withdrawal amount (₹${transactAmount.toLocaleString('en-IN')}) exceeds available ledger balance (₹${openingBal.toLocaleString('en-IN')}).`,
    }
  }

  const newBalance =
    type === 'D'
      ? roundMoney(openingBal + transactAmount)
      : Math.max(roundMoney(openingBal - transactAmount), 0)
  if (!agent.receipt_code) {
    throw new Error(`Agent ${agent._id} has no receipt code. Run scripts/backfillAgentReceiptCodes.js.`)
  }
  const txPayload = {
    bank_id: agent.bank_id,
    customer_id: customerId,
    agent_id: agent._id,
    scheme_id: finalSchemeId,
    transact_amt: transactAmount,
    transact_type: type,
    transaction_status: 'A',
    transact_mode: mode,
    balance_snapshot: {
      opening_bal: openingBal,
      new_balance: newBalance,
    },
    collect_date: txTime,
    ...(clientTxId && { client_tx_id: clientTxId }),
  }

  const receiptNo = buildReceiptNo({ txTime, agentCode: agent.receipt_code, seq: await nextReceiptSequence(session, agent.bank_id) })
  // An entry uploaded more than a day after collection is marked in the audit trail.
  const lateNote = Date.now() - txTime.getTime() > DAY_MS ? `, collected ${istDayLabel(txTime)} and uploaded late` : ''
  const movedNote = movedAway ? `, collected ${collectedAt.toISOString()} before the customer moved to another agent` : ''
  const [transaction] = await Transaction.create([{ ...txPayload, receipt_no: receiptNo }], { session })
  await AuditLog.create([{
    bank_id: agent.bank_id,
    collection_name: 'transactions',
    document_id: transaction._id,
    description: `Posted receipt ${receiptNo} (type ${type}, amount ${transactAmount}) for customer ${customerId}${lateNote}${movedNote}`,
    changed_field: 'transaction',
    new_value: { receipt_no: receiptNo, transact_type: type, transact_amt: transactAmount, transact_mode: mode, customer_id: String(customerId), scheme_id: String(finalSchemeId) },
    updated_by: agent.user_id,
  }], { session })

  return { transaction, openingBal, newBalance, idempotentHit: false }
}

export async function createAgentTransaction(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub })
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const parsed = parseTransactionInput(req.body)
  if (parsed.error) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: parsed.error })
  const { customerId, schemeId, type, mode, clientTxId, transactAmount } = parsed.input

  if (clientTxId) {
    const existing = await Transaction.findOne({
      agent_id: agent._id,
      client_tx_id: clientTxId,
    })
      .populate('customer_id', 'name shop_name account_no phone address')
      .populate('scheme_id', 'scheme_name scheme_description receipt_config default_monthly_target')
      .populate('agent_id', 'phone_no')
      .populate('bank_id', 'phone')
      .lean()
    if (existing) {
      if (!isSameReplay(existing, { customerId, type, transactAmount })) {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: REPLAY_CONFLICT_MSG })
      }
      return res.status(HTTP_STATUS.OK).json({
        message: 'Transaction already recorded.',
        idempotent: true,
        transaction: formatAgentTransactionResponse(existing, { monthlyTarget: await findMonthlyTarget(existing) }),
      })
    }
  }

  const timed = await resolveTransactionTime(agent, req.body?.transactTime ?? req.body?.transactionTime ?? req.body?.time, new Date())
  if (timed.error) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: timed.error })

  // Verify customer belongs to this agent
  let customer = await Customer.findOne({ _id: customerId, agent_id: agent._id })
  // A customer moved after this collection was taken: the earlier agent can still upload it.
  const movedAway = !customer
  if (movedAway) {
    customer = await Customer.findOne({
      _id: customerId,
      bank_id: agent.bank_id,
      previous_agents: { $elemMatch: { agent_id: agent._id, moved_at: { $gt: timed.txTime } } },
    })
  }
  if (!customer) {
    return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found or not assigned to you.' })
  }

  // Money already taken can still be recorded after a move. Money cannot be paid out any more.
  if (movedAway && type === 'W') {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'This customer has moved to another agent, so a withdrawal can no longer be recorded. Contact the bank.' })
  }

  const blocked = customerBlockMessage(customer)
  if (blocked) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: blocked })

  const enrolledCustomerSchemes = await CustomerScheme.find({ customer_id: customerId }).populate('scheme_id').lean()
  const scheme = await resolveScheme(agent, schemeId, enrolledCustomerSchemes)
  if (scheme.error) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: scheme.error })
  const { finalSchemeId } = scheme

  // The handover lock is taken first, so a handover confirm either finishes before this entry is checked
  // against its cutoff, or waits until the entry is saved. The cutoff is checked again with a fresh read.
  const rawTime = req.body?.transactTime ?? req.body?.transactionTime ?? req.body?.time
  let result
  try {
    result = await withTxLock(`handover_${agent._id}`, async () => {
      const fresh = await Agent.findById(agent._id).select('last_handover_date bank_id').lean()
      if (!fresh) return { errorStatus: HTTP_STATUS.NOT_FOUND, errorMessage: MESSAGES.AGENT.NO_PROFILE }
      const checked = await resolveTransactionTime(fresh, rawTime, new Date())
      if (checked.error) return { errorStatus: HTTP_STATUS.BAD_REQUEST, errorMessage: checked.error }
      // Held with the scheme lock that deleteScheme takes, so a scheme cannot be deleted between this check and the save.
      // shortcut: every post to one scheme queues on that scheme's lock, an estimate of about 10 posts a second (not measured); split the lock or check scheme status differently when one scheme passes that.
      return withLeases([schemeLockKey(finalSchemeId)], () => withTxLock(`${customerId}_${finalSchemeId}`, (session) => postLedgerEntry(session, {
        agent,
        customerId,
        finalSchemeId,
        enrolledCustomerSchemes,
        type,
        mode,
        transactAmount,
        txTime: checked.txTime,
        clientTxId,
        movedAway,
      })))
    })
  } catch (err) {
    if (sendIfLockBusy(err, res)) return
    throw err
  }

  if (result.errorStatus) {
    return res.status(result.errorStatus).json({ message: result.errorMessage })
  }

  const { transaction, openingBal, newBalance, idempotentHit } = result

  const populated = await Transaction.findById(transaction._id)
    .populate('customer_id', 'name shop_name account_no phone address')
    .populate('scheme_id', 'scheme_name scheme_description receipt_config default_monthly_target')
    .populate('agent_id', 'phone_no')
    .populate('bank_id', 'phone')
    .lean()

  if (!idempotentHit) {
    const payload = {
      transactionId: String(transaction._id),
      receiptNo: transaction.receipt_no,
      agentId: String(agent._id),
    }
    emitToBank(agent.bank_id, 'transaction:created', payload)
    emitToAgent(agent._id, 'transaction:created', payload)
    if (movedAway) emitToAgent(customer.agent_id, 'transaction:created', payload)
  }

  res.status(idempotentHit ? HTTP_STATUS.OK : HTTP_STATUS.CREATED).json({
    message: idempotentHit
      ? 'Transaction already recorded.'
      : 'Transaction successfully processed and recorded.',
    ...(idempotentHit && { idempotent: true }),
    transaction: formatAgentTransactionResponse(populated, {
      openingBalance: openingBal,
      newBalance,
      monthlyTarget: await findMonthlyTarget(populated),
    }),
  })
}
