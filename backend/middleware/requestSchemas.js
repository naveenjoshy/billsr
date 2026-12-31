import { requireEmptyBody, requireStrictBody } from './strictBody.js'

export const authSchemas = {
  login: requireStrictBody({
    email: { type: 'string' },
    username: { type: 'string' },
    password: { type: 'string', required: true },
  }),
  refresh: requireEmptyBody,
  enrolDevice: requireEmptyBody,
  deviceLogin: requireStrictBody({
    deviceToken: { type: 'string', required: true },
  }),
  logout: requireEmptyBody,
  passwordResetVerify: requireStrictBody({
    email: { type: 'string', required: true },
  }),
  passwordReset: requireStrictBody({
    email: { type: 'string', required: true },
    otp: { type: 'string', required: true },
    newPassword: { type: 'string', required: true },
    confirmPassword: { type: 'string', required: true },
  }),
  firstLoginPassword: requireStrictBody({
    newPassword: { type: 'string', required: true },
    confirmPassword: { type: 'string', required: true },
  }),
  updateProfile: requireStrictBody({
    name: { type: 'string', required: true },
    email: { type: 'string', required: true },
    phone: { type: 'string' },
    address: { type: 'string' },
    bankName: { type: 'string' },
    agentIdType: { type: 'string' },
    agentIdNumber: { type: 'string' },
    currentPassword: { type: 'string' },
    emailVerificationToken: { type: 'string', required: true },
  }),
}

export const adminSchemas = {
  extendLicense: requireStrictBody({
    justification: { type: 'string', required: true },
    days: { type: 'finiteNumber' },
    expiryDate: { type: 'string' },
  }),
  sendRenewalReminder: requireEmptyBody,
  setSuspension: requireStrictBody({
    justification: { type: 'string', required: true },
    suspend: { type: 'boolean', required: true },
  }),
}

export const bankSchemas = {
  updateAgentLimit: requireStrictBody({
    limit: { type: 'finiteNumber', required: true },
    holdingDays: { type: 'finiteNumber', required: true },
  }),
  setAgentSuspension: requireStrictBody({
    suspend: { type: 'boolean', required: true },
    reason: { type: 'string' },
  }),
  setAgentDevice: requireStrictBody({
    action: { type: 'string', required: true },
    code: { type: 'string', required: true },
  }),
  approveAgentUpdate: requireStrictBody({
    requestedAt: { type: 'string', required: true },
  }),
  rejectAgentUpdate: requireStrictBody({
    reason: { type: 'string' },
  }, { allowEmpty: true }),
  reallocateAgentCustomers: requireStrictBody({
    sourceAgentId: { type: 'string', required: true },
    targetAgentId: { type: 'string', required: true },
    customerIds: { type: 'array' },
    reason: { type: 'string' },
  }),
  cancelTransaction: requireStrictBody({
    reason: { type: 'string' },
  }, { allowEmpty: true }),
  rejectCancellation: requireStrictBody({
    reason: { type: 'string' },
  }, { allowEmpty: true }),
  approveCustomerEnrollment: requireEmptyBody,
  rejectCustomerEnrollment: requireStrictBody({
    reason: { type: 'string' },
  }, { allowEmpty: true }),
  approveCustomerUpdate: requireEmptyBody,
  rejectCustomerUpdate: requireStrictBody({
    reason: { type: 'string' },
  }, { allowEmpty: true }),
  updateBankCustomer: requireStrictBody({
    accountNo: { type: 'string' },
    category: { type: 'string' },
    name: { type: 'string' },
    shopName: { type: 'string' },
    phone: { type: 'string' },
    email: { type: 'string' },
    emailVerificationToken: { type: 'string' },
    address: { type: 'string' },
    enrolledSchemeIds: { type: 'array' },
    schemeTargets: { type: 'object' },
    agentId: { type: 'string' },
    latitude: { type: 'finiteNumber', nullable: true },
    longitude: { type: 'finiteNumber', nullable: true },
    customerPhotoUrl: { type: 'string', nullable: true },
    shopPhotoUrl: { type: 'string', nullable: true },
  }),
  setBankCustomerStatus: requireStrictBody({
    status: { type: 'string', required: true },
    reason: { type: 'string' },
  }),
  reallocateSingleCustomer: requireStrictBody({
    targetAgentId: { type: 'string', required: true },
    reason: { type: 'string' },
  }),
  createScheme: requireStrictBody({
    scheme_name: { type: 'string', required: true },
    scheme_description: { type: 'string' },
    status: { type: 'string' },
    permitted_operation: { type: 'string' },
    reset_opening_monthly: { type: 'boolean' },
    receipt_config: { type: 'object' },
  }),
  updateScheme: requireStrictBody({
    scheme_name: { type: 'string' },
    scheme_description: { type: 'string' },
    status: { type: 'string' },
    permitted_operation: { type: 'string' },
    reset_opening_monthly: { type: 'boolean' },
    receipt_config: { type: 'object' },
  }),
}

export const agentSchemas = {
  transact: requireStrictBody({
    customerId: { type: 'string', required: true },
    schemeId: { type: 'string', nullable: true },
    amount: { type: 'finiteNumber', required: true },
    type: { type: 'string' },
    mode: { type: 'string' },
    transactTime: { type: 'string' },
    transactionTime: { type: 'string' },
    time: { type: 'string' },
    clientTxId: { type: 'string' },
  }),
  onboardCustomer: requireStrictBody({
    name: { type: 'string', required: true },
    accountNo: { type: 'string', required: true },
    routeId: { type: 'string', nullable: true },
    phone: { type: 'string', required: true },
    email: { type: 'string' },
    emailVerificationToken: { type: 'string' },
    shopName: { type: 'string', required: true },
    address: { type: 'string', required: true },
    category: { type: 'string', required: true },
    schemeId: { type: 'string' },
    schemeIds: { type: 'array' },
    schemeTargets: { type: 'object' },
    schemes: { type: 'array' },
    latitude: { type: 'finiteNumber', nullable: true },
    longitude: { type: 'finiteNumber', nullable: true },
    customerPhotoUrl: { type: 'string', nullable: true },
    shopPhotoUrl: { type: 'string', nullable: true },
    initialDeposit: { type: 'finiteNumber' },
    monthlyTarget: { type: 'finiteNumber', nullable: true },
  }),
  updateCustomer: requireStrictBody({
    accountNo: { type: 'string' },
    category: { type: 'string' },
    name: { type: 'string' },
    shopName: { type: 'string' },
    phone: { type: 'string' },
    email: { type: 'string' },
    emailVerificationToken: { type: 'string' },
    address: { type: 'string' },
    enrolledSchemeIds: { type: 'array' },
    schemeTargets: { type: 'object' },
    latitude: { type: 'finiteNumber', nullable: true },
    longitude: { type: 'finiteNumber', nullable: true },
    customerPhotoUrl: { type: 'string', nullable: true },
    shopPhotoUrl: { type: 'string', nullable: true },
  }),
  createRoute: requireStrictBody({
    name: { type: 'string', required: true },
    description: { type: 'string' },
  }),
  setRouteCustomers: requireStrictBody({
    customerIds: { type: 'array', required: true },
  }),
  cancelRequest: requireStrictBody({
    reason: { type: 'string', required: true },
  }),
  withdrawCancel: requireEmptyBody,
  confirmHandover: requireStrictBody({
    fromDate: { type: 'string', required: true },
    toDate: { type: 'string', required: true },
  }),
}

export const otpSchemas = {
  sendEmail: requireStrictBody({
    email: { type: 'string', required: true },
    purpose: { type: 'string', required: true },
  }),
  verifyEmail: requireStrictBody({
    email: { type: 'string', required: true },
    purpose: { type: 'string', required: true },
    code: { type: 'string', required: true },
  }),
}

export const uploadSchemas = {
  uploadPhoto: requireStrictBody({
    purpose: { type: 'string', required: true },
  }),
}

export const portalSchemas = {
  sendOtp: requireStrictBody({
    email: { type: 'string', required: true },
  }),
  verifyOtp: requireStrictBody({
    email: { type: 'string', required: true },
    code: { type: 'string', required: true },
  }),
  logout: requireEmptyBody,
}
