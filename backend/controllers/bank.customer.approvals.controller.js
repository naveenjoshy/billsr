import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Transaction } from '../models/Transaction.js'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { deletePhotoIfReplaced } from '../utils/s3.js'
import { emitToAgent, emitToBank } from '../realtime/socket.js'
import { sendIfLockBusy, withTxLock } from '../utils/txLock.js'
import { sendIfSchemeUnavailable, touchEnrollableSchemes } from '../utils/enrolment.js'
import { DEFAULT_MONTHLY_TARGET, effectiveStatus, findOwnBank } from './bank.common.js'

export async function approveCustomerEnrollment(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const afterCommit = await withTxLock(`pending_${id}`, async (session) => {
      const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
      if (!customer) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
      }

      // Only a pending enrollment can be approved; a stale screen must not re-approve or overwrite a decision.
      if (effectiveStatus(customer) !== 'P') {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This enrollment was already decided.' })
      }
      customer.status = 'A'
      customer.is_approved = true
      customer.approval_status = 'APPROVED'
      customer.approved_by = req.auth.sub
      customer.approved_at = new Date()
      customer.rejection_reason = null
      customer.audit_trail.modified_at = new Date()
      customer.audit_trail.modified_by = req.auth.sub
      await customer.save({ session })

      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'customers',
        document_id: customer._id,
        description: `Bank authorized and approved onboarding for merchant "${customer.name}" (${customer.shop_name || 'Store'})`,
        changed_field: 'status',
        previous_value: 'P',
        new_value: 'A',
        updated_by: req.auth.sub,
      }], { session })

      const enrollmentPayload = {
        customerId: String(customer._id),
        agentId: String(customer.agent_id),
        status: 'A',
        action: 'enrollment_approved',
      }
      // Sent only after the commit, so a failed save never reports success.
      return () => {
        emitToAgent(customer.agent_id, 'customer:updated', enrollmentPayload)
        emitToBank(bank._id, 'customer:approval_pending', enrollmentPayload)

        res.json({ message: `Customer "${customer.name}" enrollment has been approved. Account is now active.`, customer })
      }
    })
    if (typeof afterCommit === 'function') afterCommit()
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('approveCustomerEnrollment error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve customer enrollment' })
  }
}

export async function rejectCustomerEnrollment(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Compliance requirements not fulfilled'

    const afterCommit = await withTxLock(`pending_${id}`, async (session) => {
      const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
      if (!customer) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
      }

      if (effectiveStatus(customer) !== 'P') {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This enrollment was already decided.' })
      }
      const previousStatus = customer.status
      customer.status = 'R'
      customer.is_approved = false
      customer.approval_status = 'REJECTED'
      customer.rejection_reason = reason
      customer.audit_trail.modified_at = new Date()
      customer.audit_trail.modified_by = req.auth.sub
      await customer.save({ session })

      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'customers',
        document_id: customer._id,
        description: `Bank rejected enrollment for merchant "${customer.name}": ${reason}`,
        changed_field: 'status',
        previous_value: previousStatus,
        new_value: 'R',
        updated_by: req.auth.sub,
      }], { session })

      const rejectPayload = {
        customerId: String(customer._id),
        agentId: String(customer.agent_id),
        status: 'R',
        action: 'enrollment_rejected',
      }
      // Sent only after the commit, so a failed save never reports success.
      return () => {
        emitToAgent(customer.agent_id, 'customer:updated', rejectPayload)
        emitToBank(bank._id, 'customer:approval_pending', rejectPayload)

        res.json({ message: 'Customer enrollment rejected.', customer })
      }
    })
    if (typeof afterCommit === 'function') afterCommit()
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('rejectCustomerEnrollment error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject customer enrollment' })
  }
}

export async function approveCustomerUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const afterCommit = await withTxLock(`pending_${id}`, async (session) => {
      const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
      if (!customer) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
      }

      if (!customer.pending_update) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending updates found for this customer.' })
      }

      const pu = customer.pending_update
      const oldCustomerPhotoUrl = customer.customer_photo_url ?? null
      const oldShopPhotoUrl = customer.shop_photo_url ?? null
      const oldValues = {
        account_no: customer.account_no,
        type: customer.type,
        name: customer.name,
        shop_name: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
      }

      if (pu.account_no && pu.account_no !== customer.account_no) {
        const acct = await checkAccountNo(pu.account_no, { bankId: customer.bank_id, currentAccountNo: customer.account_no, customerId: customer._id })
        if (acct.error) return res.status(acct.error.status).json({ message: acct.error.message })
        customer.account_no = acct.value
      }
      if (pu.type !== undefined) customer.type = pu.type
      if (pu.name) customer.name = pu.name
      if (pu.shop_name !== undefined) customer.shop_name = pu.shop_name
      if (pu.phone) customer.phone = pu.phone
      if (pu.email !== undefined) customer.email = pu.email
      if (pu.email_verified !== undefined) customer.email_verified = pu.email_verified
      if (pu.email_verified_at !== undefined) customer.email_verified_at = pu.email_verified_at
      if (pu.address !== undefined) customer.address = pu.address
      if (pu.customer_photo_url !== undefined) customer.customer_photo_url = pu.customer_photo_url
      if (pu.shop_photo_url !== undefined) customer.shop_photo_url = pu.shop_photo_url
      if (pu.location?.coordinates?.length === 2) customer.location = pu.location

      // Handle enrolled schemes if requested with individual monthly targets
      if (Array.isArray(pu.enrolledSchemeIds) && pu.enrolledSchemeIds.length > 0) {
        const currentSchemes = await CustomerScheme.find({ customer_id: customer._id })
        const currentSchemeMap = new Map(currentSchemes.map((cs) => [String(cs.scheme_id), cs]))
        const targetSchemeIdSet = new Set(pu.enrolledSchemeIds.map(String))
        const newSchemeIds = [...targetSchemeIdSet].filter((id) => !currentSchemeMap.has(id))
        if (newSchemeIds.length) await touchEnrollableSchemes(customer.bank_id, newSchemeIds, session)
        const targetsMap = pu.schemeTargets || {}

        for (const targetId of targetSchemeIdSet) {
          const indivTarget = targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))
            ? Number(targetsMap[targetId])
            : DEFAULT_MONTHLY_TARGET

          if (!currentSchemeMap.has(targetId) && mongoose.isValidObjectId(targetId)) {
            await CustomerScheme.create([{
              customer_id: customer._id,
              scheme_id: targetId,
              scheme_opening_amount: 0,
              monthly_target: indivTarget,
              remittance_periodicity: 'D',
              audit_trail: {
                created_by: req.auth.sub,
                modified_by: req.auth.sub,
              },
            }], { session })
          } else if (currentSchemeMap.has(targetId)) {
            const existingCs = currentSchemeMap.get(targetId)
            if (targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))) {
              existingCs.monthly_target = indivTarget
              if (!existingCs.audit_trail) existingCs.audit_trail = {}
              existingCs.audit_trail.modified_at = new Date()
              existingCs.audit_trail.modified_by = req.auth.sub
              await existingCs.save({ session })
            }
          }
        }

        // One query for all dropped schemes, instead of one per scheme.
        const droppedSchemeIds = currentSchemes.map((cs) => String(cs.scheme_id)).filter((sId) => !targetSchemeIdSet.has(sId))
        const droppedWithTx = new Set(
          (await Transaction.distinct('scheme_id', { customer_id: customer._id, scheme_id: { $in: droppedSchemeIds } })).map(String),
        )
        for (const cs of currentSchemes) {
          const sId = String(cs.scheme_id)
          if (!targetSchemeIdSet.has(sId) && !droppedWithTx.has(sId)) {
            await CustomerScheme.deleteOne({ _id: cs._id }, { session })
          }
        }
      }

      customer.pending_update = null
      customer.approval_status = 'APPROVED'
      customer.audit_trail.modified_at = new Date()
      customer.audit_trail.modified_by = req.auth.sub
      await customer.save({ session })

      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'customers',
        document_id: customer._id,
        description: `Bank authorized and approved profile updates for "${customer.name}"`,
        changed_field: 'pending_update',
        previous_value: oldValues,
        new_value: pu,
        updated_by: req.auth.sub,
      }], { session })

      const updateApprovedPayload = {
        customerId: String(customer._id),
        agentId: String(customer.agent_id),
        action: 'update_approved',
      }
      // Sent only after the commit, so a failed save never reports success.
      return () => {
        void Promise.all([
          deletePhotoIfReplaced('customer_photo', oldCustomerPhotoUrl, customer.customer_photo_url),
          deletePhotoIfReplaced('shop_photo', oldShopPhotoUrl, customer.shop_photo_url),
        ])
        emitToAgent(customer.agent_id, 'customer:updated', updateApprovedPayload)
        emitToBank(bank._id, 'customer:approval_pending', updateApprovedPayload)

        res.json({ message: 'Customer profile updates approved and committed.', customer })
      }
    })
    if (typeof afterCommit === 'function') afterCommit()
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    if (sendIfDuplicateAccount(error, res)) return
    if (sendIfSchemeUnavailable(error, res)) return
    console.error('approveCustomerUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to approve customer updates' })
  }
}

export async function rejectCustomerUpdate(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Requested edits do not match verified KYC records'

    const afterCommit = await withTxLock(`pending_${id}`, async (session) => {
      const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
      if (!customer) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
      }

      // A stale screen must not record a rejection after the change was already decided.
      if (!customer.pending_update) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'No pending updates found for this customer.' })
      }

      const rejectedUpdate = customer.pending_update
      customer.pending_update = null
      customer.approval_status = 'APPROVED'
      customer.audit_trail.modified_at = new Date()
      customer.audit_trail.modified_by = req.auth.sub
      await customer.save({ session })

      await AuditLog.create([{
        bank_id: bank._id,
        collection_name: 'customers',
        document_id: customer._id,
        description: `Bank rejected profile changes for "${customer.name}": ${reason}`,
        changed_field: 'pending_update',
        previous_value: rejectedUpdate,
        new_value: null,
        updated_by: req.auth.sub,
      }], { session })

      const updateRejectedPayload = {
        customerId: String(customer._id),
        agentId: String(customer.agent_id),
        action: 'update_rejected',
      }
      // Sent only after the commit, so a failed save never reports success.
      return () => {
        void Promise.all([
          deletePhotoIfReplaced('customer_photo', rejectedUpdate?.customer_photo_url, customer.customer_photo_url),
          deletePhotoIfReplaced('shop_photo', rejectedUpdate?.shop_photo_url, customer.shop_photo_url),
        ])
        emitToAgent(customer.agent_id, 'customer:updated', updateRejectedPayload)
        emitToBank(bank._id, 'customer:approval_pending', updateRejectedPayload)

        res.json({ message: 'Customer changes rejected.', customer })
      }
    })
    if (typeof afterCommit === 'function') afterCommit()
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    console.error('rejectCustomerUpdate error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reject customer updates' })
  }
}
