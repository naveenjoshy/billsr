import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Route } from '../models/Route.js'
import { User } from '../models/User.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { deletePhotoIfReplaced, isPhotoKeyOrEmpty } from '../utils/s3.js'
import { isValidEmail, normalizeEmail, verifyEmailVerificationToken } from '../utils/otp.js'
import { sendOnboardingConfirmationEmail } from '../utils/mailer.js'
import { emitToBank } from '../realtime/socket.js'

export async function onboardCustomer(req, res) {
  const agent = await Agent.findOne({ user_id: req.auth.sub })
  if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

  const agentUser = await User.findById(req.auth.sub).select('name userID').lean()

  const {
    name,
    phone,
    email = '',
    emailVerificationToken,
    shopName,
    address,
    category,
    schemeId,
    schemeIds,
    schemeTargets,
    schemes,
    latitude,
    longitude,
    customerPhotoUrl = null,
    shopPhotoUrl = null,
    accountNo: rawAccountNo,
    routeId = null,
  } = req.body ?? {}

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer full name is required.' })
  }
  if (typeof phone !== 'string' || !phone.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid contact phone number is required.' })
  }
  if (typeof shopName !== 'string' || !shopName.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Business or trade name is required.' })
  }
  if (typeof address !== 'string' || !address.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer address cannot be null or empty.' })
  }

  let normalizedEmail = ''
  if (email !== undefined && email !== null) {
    if (typeof email !== 'string') {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Email must be a string.' })
    }
    normalizedEmail = normalizeEmail(email)
    if (normalizedEmail && !isValidEmail(normalizedEmail)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Please enter a valid email address.' })
    }
  }
  const isEmailVerified = Boolean(
    normalizedEmail &&
    verifyEmailVerificationToken(emailVerificationToken, {
      email: normalizedEmail,
      purpose: 'customer_onboard',
      requestedBy: req.auth.sub,
    }),
  )

  const toFiniteNumber = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)
  const hasLat = latitude !== undefined && latitude !== null && String(latitude).trim() !== ''
  const hasLng = longitude !== undefined && longitude !== null && String(longitude).trim() !== ''
  let coordinates = null
  if (hasLat || hasLng) {
    const lat = toFiniteNumber(latitude)
    const lng = toFiniteNumber(longitude)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS latitude is required.' })
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Valid GPS longitude is required.' })
    }
    coordinates = [lng, lat]
  }
  if (typeof category !== 'string' || !category.trim()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Customer category is required.' })
  }

  if (!isPhotoKeyOrEmpty('customer_photo', customerPhotoUrl) || !isPhotoKeyOrEmpty('shop_photo', shopPhotoUrl)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Photos must be uploaded images.' })
  }

  const accountNo = typeof rawAccountNo === 'string' ? rawAccountNo.trim() : ''
  if (!/^[A-Za-z0-9-]{1,20}$/.test(accountNo)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Account number is required: 1-20 letters, digits or hyphens.' })
  }
  // Optional route: must be one of this agent's routes; omitted means the customer stays unassigned
  let route = null
  if (routeId) {
    if (!mongoose.isValidObjectId(routeId)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid route selected.' })
    }
    route = await Route.findOne({ _id: routeId, agent_id: agent._id }).lean()
    if (!route) return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Selected route was not found.' })
  }

  // 2. Resolve selected schemes and their individual monthly targets before any writes
  let targetSchemeIds = []
  if (Array.isArray(schemeIds) && schemeIds.length > 0) {
    targetSchemeIds = schemeIds.filter(Boolean).map(String)
  } else if (schemeId) {
    targetSchemeIds = [String(schemeId)]
  }
  if (targetSchemeIds.length === 0) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'At least one scheme is required.' })
  }
  const targets = targetSchemeIds.map((sId) => {
    const raw = schemeTargets?.[sId]
      ?? (Array.isArray(schemes) ? schemes.find((x) => String(x.schemeId || x._id) === sId)?.monthlyTarget : undefined)
    return { sId, target: toFiniteNumber(raw) }
  })
  if (targets.some(({ target }) => !Number.isFinite(target) || target <= 0)) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'A valid monthly target is required for every selected scheme.' })
  }

  // 1. Create the customer document with pending bank authorization status
  let customer
  try {
    customer = await Customer.create({
      agent_id: agent._id,
      bank_id: agent.bank_id,
      name: name.trim(),
      account_no: accountNo,
      shop_name: shopName.trim(),
      phone: phone.trim(),
      email: normalizedEmail,
      email_verified: isEmailVerified,
      email_verified_at: isEmailVerified ? new Date() : null,
      address: address.trim(),
      type: category,
      status: 'P',
      approval_status: 'PENDING_ENROLLMENT',
      is_approved: false,
      ...(coordinates && {
        location: {
          type: 'Point',
          coordinates,
        },
      }),
      customer_photo_url: customerPhotoUrl || null,
      shop_photo_url: shopPhotoUrl || null,
      audit_trail: {
        created_by: req.auth.sub,
        modified_by: req.auth.sub,
      },
    })
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This account number is already used by another customer.' })
    }
    throw err
  }

  // Enroll in each selected scheme with its individual monthly target.
  // Transactions are disabled until the bank approves the customer.
  for (let i = 0; i < targets.length; i++) {
    const { sId, target: indivTarget } = targets[i]

    await CustomerScheme.create({
      customer_id: customer._id,
      scheme_id: sId,
      scheme_opening_amount: 0,
      monthly_target: indivTarget,
      remittance_periodicity: 'D',
      audit_trail: {
        created_by: req.auth.sub,
        modified_by: req.auth.sub,
      },
    })
  }

  if (route) await Route.updateOne({ _id: route._id }, { $addToSet: { customer_ids: customer._id } })

  // 3. Bank Audit Log: Record onboarding event so Bank Admin monitors agent onboarding
  const schemeDocs = await Scheme.find({ _id: { $in: targetSchemeIds } }).select('scheme_name').lean()
  const enrolledSchemeNames = schemeDocs.map((s) => s.scheme_name).join(', ')
  await AuditLog.create({
    bank_id: agent.bank_id,
    collection_name: 'customers',
    document_id: customer._id,
    description: `Customer "${customer.name}" (${customer.shop_name}) onboarded by agent ${agentUser?.name || null} with scheme(s): ${enrolledSchemeNames}`,
    changed_field: 'customer_onboard',
    new_value: {
      name: customer.name,
      shopName: customer.shop_name,
      phone: customer.phone,
      schemes: enrolledSchemeNames,
    },
    updated_by: req.auth.sub,
  })

  if (normalizedEmail) {
    sendOnboardingConfirmationEmail({
      to: normalizedEmail,
      recipientName: customer.name,
      roleLabel: 'Customer',
      organizationName: customer.shop_name,
    }).catch((mailErr) => {
      console.error('Customer onboarding confirmation email failed:', mailErr)
    })
  }

  emitToBank(agent.bank_id, 'customer:approval_pending', {
    customerId: String(customer._id),
    agentId: String(agent._id),
    action: 'enrollment',
  })

  res.status(HTTP_STATUS.CREATED).json({
    message: 'Customer successfully onboarded. Pending bank approval before transactions.',
    customer: {
      _id: String(customer._id),
      name: customer.name,
      shopName: customer.shop_name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      category: customer.type,
      coordinates: customer.location?.coordinates ?? null,
      accountNo: customer.account_no,
      routeId: route ? String(route._id) : null,
      receiptNo: null,
      enrolledSchemes: enrolledSchemeNames,
    },
  })
}

export async function updateAgentCustomer(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Invalid customer ID.' })
    }

    const customer = await Customer.findOne({ _id: id, agent_id: agent._id })
    if (!customer) {
      return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found or not assigned to you.' })
    }

    const agentUser = await User.findById(req.auth.sub).select('name userID').lean()

    const { accountNo, category, name, shopName, phone, email, emailVerificationToken, address, enrolledSchemeIds, schemeTargets, latitude, longitude, customerPhotoUrl, shopPhotoUrl } = req.body ?? {}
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

    const pendingUpdateData = {
      account_no: nextAccountNo,
      type: typeof category === 'string' && category.trim() ? category.trim() : customer.type,
      name: name && name.trim() ? name.trim() : customer.name,
      shop_name: shopName !== undefined && shopName.trim() ? shopName.trim() : customer.shop_name,
      phone: phone && phone.trim() ? phone.trim() : customer.phone,
      email: nextEmail,
      email_verified: nextEmail ? (emailChanged ? true : Boolean(customer.email_verified)) : false,
      email_verified_at: nextEmail ? (emailChanged ? new Date() : customer.email_verified_at ?? null) : null,
      address: address !== undefined ? address.trim() : customer.address,
      enrolledSchemeIds: Array.isArray(enrolledSchemeIds) ? enrolledSchemeIds : [],
      schemeTargets: typeof schemeTargets === 'object' && schemeTargets !== null ? schemeTargets : {},
      ...(customerPhotoUrl !== undefined && { customer_photo_url: customerPhotoUrl || null }),
      ...(shopPhotoUrl !== undefined && { shop_photo_url: shopPhotoUrl || null }),
      ...(nextLocation && { location: nextLocation }),
      requested_at: new Date(),
      requested_by: req.auth.sub,
      requested_by_name: agentUser?.name || null,
    }

    const previousPending = customer.pending_update
    customer.pending_update = pendingUpdateData
    customer.approval_status = 'PENDING_UPDATE'
    if (!customer.audit_trail) customer.audit_trail = {}
    customer.audit_trail.modified_at = new Date()
    customer.audit_trail.modified_by = req.auth.sub
    await customer.save()

    // BANK AUDIT LOG: Records pending customer update so bank admins can review and authorize
    await AuditLog.create({
      bank_id: agent.bank_id,
      collection_name: 'customers',
      document_id: customer._id,
      description: `Agent ${agentUser?.name || null} submitted profile changes for "${customer.name}" (${customer.shop_name}) - Awaiting Bank Authorization`,
      changed_field: 'pending_update',
      previous_value: {
        name: customer.name,
        shop_name: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
      },
      new_value: pendingUpdateData,
      updated_by: req.auth.sub,
    })

    // If the agent superseded an earlier pending photo (not the active customer photo), clean it up from S3.
    void Promise.all([
      previousPending?.customer_photo_url &&
        previousPending.customer_photo_url !== customer.customer_photo_url &&
        deletePhotoIfReplaced(
          'customer_photo',
          previousPending.customer_photo_url,
          pendingUpdateData.customer_photo_url ?? null,
        ),
      previousPending?.shop_photo_url &&
        previousPending.shop_photo_url !== customer.shop_photo_url &&
        deletePhotoIfReplaced(
          'shop_photo',
          previousPending.shop_photo_url,
          pendingUpdateData.shop_photo_url ?? null,
        ),
    ])

    emitToBank(agent.bank_id, 'customer:approval_pending', {
      customerId: String(customer._id),
      agentId: String(agent._id),
      action: 'update',
    })

    res.json({
      message: 'Customer changes submitted successfully. Awaiting bank review and authorization.',
      isPendingApproval: true,
      customer: {
        _id: String(customer._id),
        name: customer.name,
        shopName: customer.shop_name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        accountNo: customer.account_no ?? null,
        approvalStatus: 'PENDING_UPDATE',
        pendingUpdate: pendingUpdateData,
      },
    })
  } catch (error) {
    if (sendIfDuplicateAccount(error, res)) return
    console.error('updateAgentCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to submit customer updates.' })
  }
}
