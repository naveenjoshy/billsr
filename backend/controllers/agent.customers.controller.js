import mongoose from 'mongoose'
import { HTTP_STATUS, MESSAGES } from '../constants/httpConstants.js'
import { Agent } from '../models/Agent.js'
import { AuditLog } from '../models/AuditLog.js'
import { Route } from '../models/Route.js'
import { User } from '../models/User.js'
import { Customer } from '../models/Customer.js'
import { CustomerScheme } from '../models/CustomerScheme.js'
import { Scheme } from '../models/Scheme.js'
import { Transaction } from '../models/Transaction.js'
import { checkAccountNo, sendIfDuplicateAccount } from '../utils/accountNo.js'
import { getPhotoUrl, isPhotoKeyOrEmpty } from '../utils/s3.js'
import { sendIfLockBusy, withLeases, withTxLock } from '../utils/txLock.js'
import { schemeLockKey, sendIfSchemeUnavailable, touchEnrollableSchemes } from '../utils/enrolment.js'
import { toLatLng } from '../utils/geo.js'
import { isValidEmail, normalizeEmail, verifyEmailVerificationToken } from '../utils/otp.js'
import { sendOnboardingConfirmationEmail } from '../utils/mailer.js'
import { emitToBank } from '../realtime/socket.js'
import { istDayKey, istDayStart } from '../utils/istDay.js'
import { effectiveStatus } from './bank.common.js'
import { zeroPastCycles } from '../utils/schemeOpening.js'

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

  // 1-3. The customer, its scheme enrolments, the route link and the audit row save together, or not at all.
  let customer
  let enrolledSchemeNames
  try {
    customer = await withLeases(targetSchemeIds.map(schemeLockKey), () => withTxLock(`onboard_${agent._id}`, async (session) => {
      await touchEnrollableSchemes(agent.bank_id, targetSchemeIds, session)
      const [created] = await Customer.create([{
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
      }], { session })

      // Enroll in each selected scheme with its individual monthly target.
      // Transactions are disabled until the bank approves the customer.
      for (const { sId, target: indivTarget } of targets) {
        await CustomerScheme.create([{
          customer_id: created._id,
          scheme_id: sId,
          scheme_opening_amount: 0,
          monthly_target: indivTarget,
          remittance_periodicity: 'D',
          audit_trail: {
            created_by: req.auth.sub,
            modified_by: req.auth.sub,
          },
        }], { session })
      }

      if (route) await Route.updateOne({ _id: route._id }, { $addToSet: { customer_ids: created._id } }, { session })

      // Bank Audit Log: Record onboarding event so Bank Admin monitors agent onboarding
      const schemeDocs = await Scheme.find({ _id: { $in: targetSchemeIds } }).select('scheme_name').session(session).lean()
      enrolledSchemeNames = schemeDocs.map((s) => s.scheme_name).join(', ')
      await AuditLog.create([{
        bank_id: agent.bank_id,
        collection_name: 'customers',
        document_id: created._id,
        description: `Customer "${created.name}" (${created.shop_name}) onboarded by agent ${agentUser?.name || null} with scheme(s): ${enrolledSchemeNames}`,
        changed_field: 'customer_onboard',
        new_value: {
          name: created.name,
          shopName: created.shop_name,
          phone: created.phone,
          schemes: enrolledSchemeNames,
          route: route?.name ?? null,
        },
        updated_by: req.auth.sub,
      }], { session })
      return created
    }))
  } catch (err) {
    if (sendIfLockBusy(err, res)) return
    if (sendIfDuplicateAccount(err, res)) return
    if (sendIfSchemeUnavailable(err, res)) return
    throw err
  }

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

    const afterCommit = await withTxLock(`pending_${id}`, async (session) => {
      const customer = await Customer.findOne({ _id: id, agent_id: agent._id })
      if (!customer) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ message: 'Customer not found or not assigned to you.' })
      }
      if (customer.pending_update) {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: 'A change to this customer is already waiting for bank approval.' })
      }
      // Same status rule as the posting gate: an enrollment the bank has not approved cannot be edited yet.
      if (effectiveStatus(customer) === 'P') {
        return res.status(HTTP_STATUS.CONFLICT).json({ message: 'This customer is waiting for bank approval. You can edit it once the bank approves.' })
      }

      const agentUser = await User.findById(req.auth.sub).select('name userID').lean()

      const { accountNo, category, name, shopName, phone, email, emailVerificationToken, address, enrolledSchemeIds, schemeTargets, latitude, longitude, customerPhotoUrl, shopPhotoUrl } = req.body ?? {}
      if (!isPhotoKeyOrEmpty('customer_photo', customerPhotoUrl) || !isPhotoKeyOrEmpty('shop_photo', shopPhotoUrl)) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: 'Photos must be uploaded images.' })
      }

      let nextAccountNo = customer.account_no
      if (accountNo !== undefined) {
        const acct = await checkAccountNo(accountNo, { bankId: customer.bank_id, currentAccountNo: customer.account_no, customerId: customer._id })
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

      customer.pending_update = pendingUpdateData
      customer.approval_status = 'PENDING_UPDATE'
      if (!customer.audit_trail) customer.audit_trail = {}
      customer.audit_trail.modified_at = new Date()
      customer.audit_trail.modified_by = req.auth.sub
      await customer.save({ session })

      // BANK AUDIT LOG: Records pending customer update so bank admins can review and authorize
      await AuditLog.create([{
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
      }], { session })

      // Sent only after the commit, so a failed save never reports success.
      return () => {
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
      }
    })
    if (typeof afterCommit === 'function') afterCommit()
  } catch (error) {
    if (sendIfLockBusy(error, res)) return
    if (sendIfDuplicateAccount(error, res)) return
    console.error('updateAgentCustomer error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to submit customer updates.' })
  }
}

export async function getAgentCustomersList(req, res) {
  try {
    const agent = await Agent.findOne({ user_id: req.auth.sub }).lean()
    if (!agent) return res.status(HTTP_STATUS.NOT_FOUND).json({ message: MESSAGES.AGENT.NO_PROFILE })

    const [customers, bankSchemes] = await Promise.all([
      Customer.find({ agent_id: agent._id }).sort({ name: 1 }).lean(),
      Scheme.find({ bank_id: agent.bank_id, status: 'A' })
        .select('scheme_name scheme_description permitted_operation receipt_config')
        .lean(),
    ])

    const customerIds = customers.map((c) => c._id)
    const now = new Date()
    const monthStart = istDayStart(`${istDayKey(now).slice(0, 7)}-01`)
    const isMonthDeposit = {
      $and: [{ $eq: ['$transact_type', 'D'] }, { $gte: ['$collect_date', monthStart] }],
    }
    // The database sums each customer's history, so only one summary row per customer comes back.
    const [customerSchemes, txTotals, latestBalances] = await Promise.all([
      CustomerScheme.find({ customer_id: { $in: customerIds } }).populate('scheme_id').lean(),
      Transaction.aggregate([
        { $match: { customer_id: { $in: customerIds }, transaction_status: { $ne: 'C' } } },
        {
          $group: {
            _id: '$customer_id',
            totalDeposits: { $sum: { $cond: [{ $eq: ['$transact_type', 'D'] }, { $toDouble: '$transact_amt' }, 0] } },
            totalWithdrawals: { $sum: { $cond: [{ $eq: ['$transact_type', 'W'] }, { $toDouble: '$transact_amt' }, 0] } },
            monthCollections: { $sum: { $cond: [isMonthDeposit, { $toDouble: '$transact_amt' }, 0] } },
            monthTxCount: { $sum: { $cond: [isMonthDeposit, 1, 0] } },
            txCount: { $sum: 1 },
            lastTxDate: { $max: '$collect_date' },
          },
        },
      ]),
      // Latest non-empty balance per customer and scheme, newest entry first.
      Transaction.aggregate([
        {
          $match: {
            customer_id: { $in: customerIds },
            transaction_status: { $ne: 'C' },
            'balance_snapshot.new_balance': { $ne: null },
          },
        },
        { $sort: { collect_date: -1, _id: -1 } },
        {
          $group: {
            _id: { customer_id: '$customer_id', scheme_id: '$scheme_id' },
            balance: { $first: '$balance_snapshot.new_balance' },
            last_date: { $first: '$collect_date' },
          },
        },
      ]),
    ])

    const custSchemeGroup = new Map()
    customerSchemes.forEach((cs) => {
      const cid = String(cs.customer_id)
      if (!custSchemeGroup.has(cid)) custSchemeGroup.set(cid, [])
      custSchemeGroup.get(cid).push(cs)
    })

    const schemeBalMap = new Map(
      (await zeroPastCycles(latestBalances, 'balance')).map((b) => [`${b._id.customer_id}_${b._id.scheme_id}`, Number(b.balance)]),
    )
    const custStatsMap = new Map(txTotals.map(({ _id, ...stats }) => [String(_id), stats]))

    const formattedCustomers = await Promise.all(customers.map(async (c) => {
      const cid = String(c._id)
      const csList = custSchemeGroup.get(cid) || []
      const enrolledSchemes = csList
        .filter((cs) => cs.scheme_id)
        .map((cs) => {
          const sId = String(cs.scheme_id._id || cs.scheme_id)
          const bal = schemeBalMap.get(`${cid}_${sId}`) ?? (cs.scheme_opening_amount != null ? Number(cs.scheme_opening_amount) : null)
          return {
            _id: sId,
            schemeId: sId,
            name: cs.scheme_id.scheme_name,
            schemeName: cs.scheme_id.scheme_name,
            description: cs.scheme_id.scheme_description,
            permittedOperation: cs.scheme_id.permitted_operation || 'A',
            balance: bal,
            monthlyTarget: cs.monthly_target != null ? Number(cs.monthly_target) : null,
          }
        })

      const primaryScheme = enrolledSchemes[0] || (bankSchemes[0] ? {
        _id: String(bankSchemes[0]._id),
        schemeId: String(bankSchemes[0]._id),
        name: bankSchemes[0].scheme_name,
        schemeName: bankSchemes[0].scheme_name,
        description: bankSchemes[0].scheme_description,
        permittedOperation: bankSchemes[0].permitted_operation || 'A',
        balance: null,
        monthlyTarget: null,
      } : null)

      const totalBalance = enrolledSchemes.length > 0
        ? (enrolledSchemes.every((s) => s.balance != null) ? enrolledSchemes.reduce((sum, s) => sum + s.balance, 0) : null)
        : (primaryScheme ? primaryScheme.balance : null)

      const stats = custStatsMap.get(cid) || {
        totalDeposits: 0,
        totalWithdrawals: 0,
        monthCollections: 0,
        monthTxCount: 0,
        txCount: 0,
        lastTxDate: null,
      }

      return {
        _id: cid,
        name: c.name,
        shopName: c.shop_name || '',
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        location: toLatLng(c.location),
        category: c.type || 'Retail Daily Pigmy (MBS)',
        accountNo: c.account_no ?? null,
        balance: primaryScheme ? primaryScheme.balance : null,
        totalBalance,
        enrolledSchemes: enrolledSchemes.length > 0 ? enrolledSchemes : (primaryScheme ? [primaryScheme] : []),
        enrolledSchemeIds: enrolledSchemes.map((s) => s.schemeId),
        schemeTargets: Object.fromEntries(enrolledSchemes.map((s) => [s.schemeId, s.monthlyTarget])),
        status: effectiveStatus(c),
        approvalStatus: c.pending_update != null ? 'PENDING_UPDATE' : (c.approval_status || 'APPROVED'),
        isApproved: effectiveStatus(c) === 'A',
        pendingUpdate: c.pending_update || null,
        customerPhotoUrl: await getPhotoUrl('customer_photo', c.customer_photo_url),
        shopPhotoUrl: await getPhotoUrl('shop_photo', c.shop_photo_url),
        stats,
      }
    }))

    res.json({
      customers: formattedCustomers,
      availableSchemes: bankSchemes.map((s) => ({
        _id: String(s._id),
        name: s.scheme_name,
        description: s.scheme_description,
        permittedOperation: s.permitted_operation,
      })),
    })
  } catch (error) {
    console.error('getAgentCustomersList error:', error)
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ message: 'Unable to load customer directory.' })
  }
}
