import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { AuditLog } from '../models/AuditLog.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { withAuditTransaction } from '../utils/auditTx.js'
import { schemeLockKey } from '../utils/enrolment.js'
import { sendIfLockBusy, withTxLock } from '../utils/txLock.js'
import { findOwnBank } from './bank.common.js'

export async function listSchemes(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const schemes = await Scheme.find({ bank_id: bank._id }).lean()

    const schemeIds = schemes.map((s) => s._id)
    const [enrolledCounts, txCounts] = await Promise.all([
      CustomerScheme.aggregate([
        { $match: { scheme_id: { $in: schemeIds } } },
        { $group: { _id: '$scheme_id', count: { $sum: 1 } } },
      ]),
      Transaction.aggregate([
        { $match: { scheme_id: { $in: schemeIds }, bank_id: bank._id } },
        { $group: { _id: '$scheme_id', count: { $sum: 1 } } },
      ]),
    ])

    const enrolledMap = Object.fromEntries(enrolledCounts.map((c) => [String(c._id), c.count]))
    const txMap = Object.fromEntries(txCounts.map((c) => [String(c._id), c.count]))

    const result = schemes.map((s) => ({
      ...s,
      _id: String(s._id),
      enrolledCustomersCount: enrolledMap[String(s._id)] || 0,
      activeTransactionsCount: txMap[String(s._id)] || 0,
    }))

    res.json({ schemes: result })
  } catch (error) {
    console.error('List schemes error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.LOAD_FAILED })
  }
}

export async function createScheme(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const {
      scheme_name,
      scheme_description,
      status = 'A',
      permitted_operation = 'A',
      reset_opening_monthly,
      receipt_config = { fields: [] },
    } = req.body

    if (!scheme_name || !scheme_name.trim()) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.SCHEME.NAME_REQUIRED })
    }

    const scheme = await withAuditTransaction(async (session) => {
      const [created] = await Scheme.create([{
        bank_id: bank._id,
        scheme_name: scheme_name.trim(),
        scheme_description: scheme_description?.trim() || '',
        status: ['A', 'S'].includes(status) ? status : 'A',
        permitted_operation: ['A', 'S'].includes(permitted_operation) ? permitted_operation : 'A',
        reset_opening_monthly: reset_opening_monthly === true,
        receipt_config: {
          fields: Array.isArray(receipt_config?.fields) ? receipt_config.fields : [],
        },
      }], { session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'schemes',
        document_id: created._id,
        action: 'CREATE',
        description: `New scheme "${created.scheme_name}" created by bank administrator`,
        new_value: created.toObject(),
        updated_by: req.auth.sub,
      }], { session })
      return created
    })

    res.status(HTTP_STATUS.CREATED).json({
      message: MESSAGES.SCHEME.CREATE_SUCCESS(scheme.scheme_name),
      scheme: {
        _id: String(scheme._id),
        scheme_name: scheme.scheme_name,
        scheme_description: scheme.scheme_description,
        status: scheme.status,
        permitted_operation: scheme.permitted_operation,
        receipt_config: scheme.receipt_config,
        enrolledCustomersCount: 0,
        activeTransactionsCount: 0,
      },
    })
  } catch (error) {
    console.error('Create scheme error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.CREATE_FAILED })
  }
}

export async function updateScheme(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.SCHEME.INVALID_ID })
    }

    const { scheme_name, scheme_description, status, permitted_operation, reset_opening_monthly, receipt_config } = req.body

    // Loaded inside the lock, so a retried transaction re-reads the scheme and applies the change again.
    const scheme = await withTxLock(schemeLockKey(id), async (session) => {
      const doc = await Scheme.findOne({ _id: id, bank_id: bank._id }).session(session)
      if (!doc) return null

      const prev = doc.toObject()
      if (scheme_name !== undefined) doc.scheme_name = scheme_name.trim()
      if (scheme_description !== undefined) doc.scheme_description = scheme_description.trim()
      if (status !== undefined && ['A', 'S'].includes(status)) doc.status = status
      if (permitted_operation !== undefined && ['A', 'S'].includes(permitted_operation)) {
        doc.permitted_operation = permitted_operation
      }
      if (reset_opening_monthly !== undefined) doc.reset_opening_monthly = reset_opening_monthly
      if (receipt_config?.fields && Array.isArray(receipt_config.fields)) {
        doc.receipt_config = receipt_config
      }

      await doc.save({ session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'schemes',
        document_id: doc._id,
        action: 'UPDATE',
        description: `Scheme "${doc.scheme_name}" updated by bank administrator`,
        previous_value: prev,
        new_value: doc.toObject(),
        updated_by: req.auth.sub,
      }], { session })
      return doc
    })
    if (!scheme) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.SCHEME.NOT_FOUND })

    res.json({
      message: MESSAGES.SCHEME.UPDATE_SUCCESS(scheme.scheme_name),
      scheme: {
        _id: String(scheme._id),
        scheme_name: scheme.scheme_name,
        scheme_description: scheme.scheme_description,
        status: scheme.status,
        permitted_operation: scheme.permitted_operation,
        receipt_config: scheme.receipt_config,
      },
    })
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('Update scheme error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.UPDATE_FAILED })
  }
}

export async function deleteScheme(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.SCHEME.INVALID_ID })
    }

    const scheme = await Scheme.findOne({ _id: id, bank_id: bank._id })
    if (!scheme) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.SCHEME.NOT_FOUND })
    }

    const name = scheme.scheme_name
    const inUse = await withTxLock(schemeLockKey(id), async (session) => {
      const [enrolledCount, txCount] = await Promise.all([
        CustomerScheme.countDocuments({ scheme_id: id }).session(session),
        Transaction.countDocuments({ scheme_id: id }).session(session),
      ])
      if (enrolledCount > 0 || txCount > 0) return true
      await Scheme.deleteOne({ _id: id, bank_id: bank._id }, { session })
      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'schemes',
        document_id: id,
        action: 'DELETE',
        description: `Scheme "${name}" deleted by bank administrator`,
        previous_value: scheme.toObject(),
        updated_by: req.auth.sub,
      }], { session })
      return false
    })
    if (inUse) {
      return res.status(HTTP_STATUS.CONFLICT).json({
        message: MESSAGES.SCHEME.IN_USE_CONFLICT(scheme.scheme_name),
      })
    }

    res.json({ message: MESSAGES.SCHEME.DELETE_SUCCESS(name) })
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('Delete scheme error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGES.SCHEME.DELETE_FAILED })
  }
}
