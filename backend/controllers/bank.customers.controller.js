import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Transaction } from '../models/Transaction.js'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { deletePhotoIfReplaced, isPhotoKeyOrEmpty } from '../utils/s3.js'
import { isValidEmail, normalizeEmail, verifyEmailVerificationToken } from '../utils/otp.js'
import { DEFAULT_MONTHLY_TARGET, findOwnBank } from './bank.common.js'
import { emitToAgent, emitToBank } from '../realtime/socket.js'

export async function updateBankCustomer(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const { accountNo, category, name, shopName, phone, email, emailVerificationToken, address, enrolledSchemeIds, schemeTargets, agentId, latitude, longitude, customerPhotoUrl, shopPhotoUrl } = req.body ?? {}
    if (!isPhotoKeyOrEmpty('customer_photo', customerPhotoUrl) || !isPhotoKeyOrEmpty('shop_photo', shopPhotoUrl)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Photos must be uploaded images.' })
    }

    let nextAccountNo = customer.account_no
    if (accountNo !== undefined) {
      const acct = await checkAccountNo(accountNo, { currentAccountNo: customer.account_no, customerId: customer._id })
      if (acct.error) return res.status(acct.error.status).json({ message: acct.error.message })
      nextAccountNo = acct.value
    }

    const toFiniteNumber = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)
    const hasLat = latitude !== undefined && latitude !== null && String(latitude).trim() !== ''
    const hasLng = longitude !== undefined && longitude !== null && String(longitude).trim() !== ''
    let nextLocation
    if (hasLat || hasLng) {
      const lat = toFiniteNumber(latitude)
      const lng = toFiniteNumber(longitude)
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS latitude is required.' })
      }
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS longitude is required.' })
      }
      nextLocation = { type: 'Point', coordinates: [lng, lat] }
    }

    const previousEmail = normalizeEmail(customer.email)
    const nextEmail = email !== undefined ? normalizeEmail(email) : previousEmail
    if (nextEmail && !isValidEmail(nextEmail)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
    const emailChanged = email !== undefined && nextEmail !== previousEmail
    if (
      emailChanged &&
      nextEmail &&
      !verifyEmailVerificationToken(emailVerificationToken, {
        email: nextEmail,
        purpose: 'customer_email_change',
        requestedBy: req.auth.sub,
      })
    ) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({
        message: 'Please verify the new email address with OTP before saving.',
      })
    }

    const oldDetails = {
      account_no: customer.account_no,
      type: customer.type,
      name: customer.name,
      shop_name: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      agent_id: String(customer.agent_id),
      customer_photo_url: customer.customer_photo_url ?? null,
      shop_photo_url: customer.shop_photo_url ?? null,
    }

    if (accountNo !== undefined) customer.account_no = nextAccountNo
    if (typeof category === 'string' && category.trim()) customer.type = category.trim()
    if (name && name.trim()) customer.name = name.trim()
    if (shopName !== undefined) customer.shop_name = shopName.trim()
    if (phone && phone.trim()) customer.phone = phone.trim()
    if (email !== undefined) {
      customer.email = nextEmail
      if (emailChanged) {
        customer.email_verified = Boolean(nextEmail)
        customer.email_verified_at = nextEmail ? new Date() : null
      }
    }
    if (address !== undefined) customer.address = address.trim()
    if (customerPhotoUrl !== undefined) customer.customer_photo_url = customerPhotoUrl || null
    if (shopPhotoUrl !== undefined) customer.shop_photo_url = shopPhotoUrl || null
    if (nextLocation) customer.location = nextLocation

    // Agent Reallocation if agentId is passed
    if (agentId && mongoose.isValidObjectId(agentId) && String(agentId) !== String(customer.agent_id)) {
      const targetAgent = await Agent.findOne({ _id: agentId, bank_id: bank._id }).lean()
      if (targetAgent) {
        customer.agent_id = targetAgent._id
      }
    }

    // Sync Customer Schemes with individual monthly targets
    if (Array.isArray(enrolledSchemeIds) && enrolledSchemeIds.length > 0) {
      const currentSchemes = await CustomerScheme.find({ customer_id: customer._id })
      const currentSchemeMap = new Map(currentSchemes.map((cs) => [String(cs.scheme_id), cs]))
      const targetSchemeIdSet = new Set(enrolledSchemeIds.map(String))
      const targetsMap = schemeTargets || {}

      for (const targetId of targetSchemeIdSet) {
        const indivTarget = targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))
          ? Number(targetsMap[targetId])
          : DEFAULT_MONTHLY_TARGET

        if (!currentSchemeMap.has(targetId) && mongoose.isValidObjectId(targetId)) {
          await CustomerScheme.create({
            customer_id: customer._id,
            scheme_id: targetId,
            scheme_opening_amount: 0,
            monthly_target: indivTarget,
            remittance_periodicity: 'D',
            audit_trail: {
              created_by: req.auth.sub,
              modified_by: req.auth.sub,
            },
          })
        } else if (currentSchemeMap.has(targetId)) {
          const existingCs = currentSchemeMap.get(targetId)
          if (targetsMap[targetId] != null && !isNaN(Number(targetsMap[targetId]))) {
            existingCs.monthly_target = indivTarget
            if (!existingCs.audit_trail) existingCs.audit_trail = {}
            existingCs.audit_trail.modified_at = new Date()
            existingCs.audit_trail.modified_by = req.auth.sub
            await existingCs.save()
          }
        }
      }

      for (const cs of currentSchemes) {
        const sId = String(cs.scheme_id)
        if (!targetSchemeIdSet.has(sId)) {
          const hasTx = await Transaction.exists({ customer_id: customer._id, scheme_id: sId })
          if (!hasTx) {
            await CustomerScheme.deleteOne({ _id: cs._id })
          }
        }
      }
    }

    const pendingBeforeDirect = customer.pending_update
    // Direct bank update automatically resolves any pending agent update
    customer.pending_update = null
    customer.approval_status = 'APPROVED'
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank administrator updated master profile for "${customer.name}" (${customer.shop_name})`,
      changed_field: 'master_profile',
      previous_value: oldDetails,
      new_value: {
        name: customer.name,
        shop_name: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        agent_id: String(customer.agent_id),
        customer_photo_url: customer.customer_photo_url ?? null,
        shop_photo_url: customer.shop_photo_url ?? null,
        enrolledSchemeIds,
      },
      updated_by: req.auth.sub,
    })

    void Promise.all([
      deletePhotoIfReplaced('customer_photo', oldDetails.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', oldDetails.shop_photo_url, customer.shop_photo_url),
      deletePhotoIfReplaced('customer_photo', pendingBeforeDirect?.customer_photo_url, customer.customer_photo_url),
      deletePhotoIfReplaced('shop_photo', pendingBeforeDirect?.shop_photo_url, customer.shop_photo_url),
    ])

    res.json({ message: 'Customer details updated successfully.', customer })
  } catch (error) {
    if (sendIfDuplicateAccount(error, res)) return
    console.error('updateBankCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to update customer details' })
  }
}

export async function setBankCustomerStatus(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: MESSAGES.BANK.INVALID_ID })
    }

    const { status, reason } = req.body ?? {}
    if (!['A', 'I'].includes(status)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: "Status must be 'A' (Active) or 'I' (Inactive)" })
    }

    const customer = await Customer.findOne({ _id: id, bank_id: bank._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found' })
    }

    const prevStatus = customer.status || 'A'
    customer.status = status
    if (status === 'I') {
      customer.deactivation_reason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Deactivated by bank administrator'
    } else {
      customer.deactivation_reason = null
      customer.is_approved = true
    }
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    const actionText = status === 'I' ? 'deactivated' : 'reactivated'
    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Bank ${actionText} customer "${customer.name}" (${customer.shop_name}): ${reason || 'Administrative action'}`,
      changed_field: 'status',
      previous_value: prevStatus,
      new_value: status,
      updated_by: req.auth.sub,
    })

    res.json({ message: `Customer has been ${actionText}.`, customer })
  } catch (error) {
    console.error('setBankCustomerStatus error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to update customer status' })
  }
}

export async function reallocateSingleCustomer(req, res) {
  try {
    const bank = await findOwnBank(req, res)
    if (!bank) return

    const { id } = req.params
    const { targetAgentId, reason } = req.body ?? {}

    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(targetAgentId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid customer ID and target agent ID are required' })
    }

    const [customer, targetAgent] = await Promise.all([
      Customer.findOne({ _id: id, bank_id: bank._id }).populate({ path: 'agent_id', populate: { path: 'user_id', select: 'name userID' } }),
      Agent.findOne({ _id: targetAgentId, bank_id: bank._id }).populate('user_id', 'name userID is_active status').lean(),
    ])

    if (!customer) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found in your bank' })
    if (!targetAgent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Target agent not found in your bank' })

    const previousAgentName = customer.agent_id?.user_id?.name || 'Previous Agent'
    const targetAgentName = targetAgent.user_id?.name || 'Target Agent'

    const previousAgentId = customer.agent_id?._id || customer.agent_id
    customer.agent_id = targetAgent._id
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    await AuditLog.create({
      bank_id: bank._id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Customer "${customer.name}" reallocated from ${previousAgentName} to ${targetAgentName}. Reason: ${reason || 'Route rebalance'}`,
      changed_field: 'agent_id',
      previous_value: String(previousAgentId || ''),
      new_value: String(targetAgent._id),
      updated_by: req.auth.sub,
    })

    const reallocPayload = {
      customerId: String(customer._id),
      previousAgentId: String(previousAgentId || ''),
      agentId: String(targetAgent._id),
      action: 'reallocated',
    }
    if (previousAgentId) emitToAgent(previousAgentId, 'customer:updated', reallocPayload)
    emitToAgent(targetAgent._id, 'customer:updated', reallocPayload)
    emitToBank(bank._id, 'customer:updated', reallocPayload)

    res.json({
      message: `Customer "${customer.name}" successfully reallocated to ${targetAgentName}.`,
      customer: {
        _id: String(customer._id),
        name: customer.name,
        agentId: String(targetAgent._id),
      },
    })
  } catch (error) {
    console.error('reallocateSingleCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Failed to reallocate customer' })
  }
}
