import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Transaction } from '../models/Transaction.js'
import { sendIfLockBusy, withTxLock } from '../utils/txLock.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { emitToBank } from '../realtime/socket.js'

export async function requestTransactionCancellation(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub })
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid transaction ID format.' })
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (!reason) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please provide a valid cancellation reason.' })
    }

    // Same lock as handover confirm, so a request cannot land between the handover's pending check and its snapshot.
    const outcome = await withTxLock(`handover_${agent._id}`, async (session) => {
      const transaction = await Transaction.findOne({ _id: id, agent_id: agent._id }).session(session)
      if (!transaction) {
        return { status: HTTP_STATUS.NOT_FOUND, message: 'Transaction not found or not authorized for this agent.' }
      }

      if (transaction.transaction_status === 'C') {
        return { status: HTTP_STATUS.BAD_REQUEST, message: 'This transaction has already been cancelled.' }
      }

      if (transaction.transaction_status === 'P') {
        return { status: HTTP_STATUS.BAD_REQUEST, message: 'Cancellation request is already pending review.' }
      }

      if (transaction.handover_status === 'handed_over') {
        return { status: HTTP_STATUS.BAD_REQUEST, message: 'Transactions included in a handover cannot be requested for cancellation.' }
      }

      const previousStatus = transaction.transaction_status
      transaction.transaction_status = 'P'
      transaction.cancellation_info = {
        cancellation_reason: reason,
        reviewed_by: null,
      }
      transaction.$session(session)
      await transaction.save()
      await AuditLog.create([{
        bank_id: agent.bank_id,
        collection_name: 'transactions',
        document_id: transaction._id,
        description: `Agent requested transaction cancellation: "${reason}"`,
        changed_field: 'transaction_status',
        previous_value: previousStatus,
        new_value: 'P',
        updated_by: req.auth.sub,
      }], { session })
      return { transaction }
    })
    if (outcome.message) return res.status(outcome.status).json({ message: outcome.message })
    const { transaction } = outcome

    emitToBank(agent.bank_id, 'transaction:cancellation_updated', {
      transactionId: String(transaction._id),
      receiptNo: transaction.receipt_no,
      status: 'P',
      agentId: String(agent._id),
    })

    res.json({
      message: `Cancellation requested for Receipt #${transaction.receipt_no}. Awaiting bank authorization.`,
      transaction: {
        _id: String(transaction._id),
        receiptNo: transaction.receipt_no,
        status: 'Pending Cancellation',
        statusCode: 'P',
        cancellationReason: reason,
      },
    })
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('Request transaction cancellation error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to process cancellation request.' })
  }
}

export async function withdrawCancellationRequest(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub })
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid transaction ID format.' })
    }

    const transaction = await Transaction.findOne({ _id: id, agent_id: agent._id })
    if (!transaction) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Transaction not found or not authorized for this agent.' })
    }

    if (transaction.transaction_status === 'C') {
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: 'This transaction is already cancelled by the bank.',
        isCancelled: true,
        transaction: {
          _id: String(transaction._id),
          receiptNo: transaction.receipt_no,
          status: 'Cancelled',
          statusCode: 'C',
          cancellationReason: transaction.cancellation_info?.cancellation_reason || null,
        },
      })
    }

    if (transaction.transaction_status !== 'P') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'This transaction does not have an active pending cancellation request.' })
    }

    const priorReason = transaction.cancellation_info?.cancellation_reason || ''
    // Only reopen while still pending: a bank decision that landed after our read must not be undone.
    // The status change and its audit row commit together.
    let reopened = null
    await withAuditTransaction(async (session) => {
      reopened = await Transaction.findOneAndUpdate(
        { _id: transaction._id, transaction_status: 'P' },
        { $set: { transaction_status: 'A', cancellation_info: { cancellation_reason: null, reviewed_by: null } } },
        { returnDocument: 'after', session },
      )
      if (!reopened) return
      await AuditLog.create([{
        bank_id: agent.bank_id,
        collection_name: 'transactions',
        document_id: transaction._id,
        description: `Agent withdrew cancellation request (prior reason: "${priorReason}")`,
        changed_field: 'transaction_status',
        previous_value: 'P',
        new_value: 'A',
        updated_by: req.auth.sub,
      }], { session })
    }, { retryTransient: true })
    if (!reopened) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This cancellation request was already reviewed. Refresh to see the latest status.' })
    }

    emitToBank(agent.bank_id, 'transaction:cancellation_updated', {
      transactionId: String(transaction._id),
      receiptNo: transaction.receipt_no,
      status: 'A',
      agentId: String(agent._id),
    })

    res.json({
      message: `Cancellation request for Receipt #${transaction.receipt_no} has been cancelled/withdrawn.`,
      transaction: {
        _id: String(transaction._id),
        receiptNo: transaction.receipt_no,
        status: 'Completed',
        statusCode: 'A',
        cancellationReason: null,
      },
    })
  } catch (error) {
    console.error('Withdraw cancellation request error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to withdraw cancellation request.' })
  }
}
