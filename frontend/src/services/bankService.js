import { post, put, request } from './apiClient'

export const getBankDashboard = (query = {}) => {
  const params = new URLSearchParams()
  if (query.date) params.set('date', query.date)
  const qs = params.toString()
  return request(`/api/bank/dashboard${qs ? `?${qs}` : ''}`)
}

export const getBankTransactions = (query = {}) => {
  const params = new URLSearchParams()
  if (query.page) params.set('page', String(query.page))
  if (query.pageSize) params.set('pageSize', String(query.pageSize))
  if (query.search) params.set('search', query.search)
  if (query.date) params.set('date', query.date)
  if (query.status && query.status !== 'all') params.set('status', query.status)
  if (query.type && query.type !== 'all') params.set('type', query.type)
  if (query.mode && query.mode !== 'all') params.set('mode', query.mode)
  if (query.scheme && query.scheme !== 'all') params.set('scheme', query.scheme)
  if (query.agent && query.agent !== 'all') params.set('agent', query.agent)
  if (query.dateRange && query.dateRange !== 'all') params.set('dateRange', query.dateRange)
  if (query.startDate) params.set('startDate', query.startDate)
  if (query.endDate) params.set('endDate', query.endDate)
  return request(`/api/bank/transactions?${params.toString()}`)
}

// Every page of a ledger query, for export. An entry posted while paging pushes rows down, so repeats are dropped.
export const getAllBankTransactions = async (query) => {
  const rows = new Map()
  let page = 1
  let totalPages
  do {
    const data = await getBankTransactions({ ...query, page, pageSize: 100 })
    data.transactions.forEach((t) => rows.set(t.transactId, t))
    totalPages = data.totalPages
    page += 1
  } while (page <= totalPages)
  return [...rows.values()]
}

export const getMonthlyConsolidatedReport = (month, agentId, schemeId) => {
  const params = new URLSearchParams()
  if (month) params.set('month', month)
  if (agentId && agentId !== 'all') params.set('agentId', agentId)
  if (schemeId && schemeId !== 'all') params.set('schemeId', schemeId)
  const qs = params.toString()
  return request(`/api/bank/transactions/monthly-report${qs ? `?${qs}` : ''}`)
}

export const getPendingCancellationsCount = () =>
  request('/api/bank/cancellations/pending-count')

export const verifyBankHandover = (id, comment = '') =>
  post(`/api/bank/handovers/${id}/verify`, { comment })

export const notifyCancellationsChanged = () => {
  window.dispatchEvent(new CustomEvent('bank:cancellations-updated'))
  try {
    localStorage.setItem('billsr:cancellations-updated', Date.now().toString())
  } catch {
    // ignore storage quota/sandbox issues
  }
}

export const broadcastCancellationsChanged = notifyCancellationsChanged

export const cancelBankTransaction = (id, reason) =>
  post(`/api/bank/transactions/${id}/cancel`, { reason })

export const rejectBankCancellation = (id) =>
  post(`/api/bank/transactions/${id}/reject-cancellation`, {})

export const getBankAgents = (query = {}) => {
  const params = new URLSearchParams()
  if (query.date) params.set('date', query.date)
  const qs = params.toString()
  return request(`/api/bank/agents${qs ? `?${qs}` : ''}`)
}

export const addAgent = (payload) => post('/api/bank/agents', payload)

export const updateAgent = (id, payload) => put(`/api/bank/agents/${id}`, payload)

export const updateAgentLimit = (id, payload) => put(`/api/bank/agents/${id}/limit`, payload)

export const approveAgentUpdate = (id) => post(`/api/bank/agents/${id}/approve-update`, {})

export const rejectAgentUpdate = (id, reason = '') =>
  post(`/api/bank/agents/${id}/reject-update`, reason ? { reason } : {})

export const setAgentDevice = (id, action, code) =>
  post(`/api/bank/agents/${id}/device`, { action, code })

export const setAgentStatus = (id, suspend, reason = '') =>
  post(`/api/bank/agents/${id}/suspension`, { suspend, reason })

export const getAgentCustomers = (id) =>
  request(`/api/bank/agents/${id}/customers`)

export const reallocateCustomers = ({ sourceAgentId, targetAgentId, customerIds, reason }) =>
  post('/api/bank/agents/reallocate-customers', { sourceAgentId, targetAgentId, customerIds, reason })

export const getBankAuditEvents = (query = {}) => {
  const params = new URLSearchParams()
  if (query.startDate) params.set('startDate', query.startDate)
  if (query.endDate) params.set('endDate', query.endDate)
  if (query.type && query.type !== 'all') params.set('type', query.type)
  if (query.before) params.set('before', query.before)
  const qs = params.toString()
  return request(`/api/bank/audit-events${qs ? `?${qs}` : ''}`)
}

export const getBankSchemes = () => request('/api/bank/schemes')

export const createBankScheme = (payload) => post('/api/bank/schemes', payload)

export const updateBankScheme = (id, payload) => put(`/api/bank/schemes/${id}`, payload)

// Bank Customer Operations & Approvals
export const notifyCustomersChanged = () => {
  window.dispatchEvent(new CustomEvent('bank:customers-updated'))
  try {
    localStorage.setItem('billsr:customers-updated', Date.now().toString())
  } catch {
    // ignore storage quota/sandbox issues
  }
}

export const getPendingCustomerApprovalsCount = () =>
  request('/api/bank/customers/pending-approvals-count')

export const getBankCustomers = (query = {}) => {
  const params = new URLSearchParams()
  if (query.page) params.set('page', String(query.page))
  if (query.pageSize) params.set('pageSize', String(query.pageSize))
  if (query.search) params.set('search', query.search)
  if (query.status && query.status !== 'all') params.set('status', query.status)
  if (query.approval && query.approval !== 'all') params.set('approval', query.approval)
  if (query.agentId && query.agentId !== 'all') params.set('agentId', query.agentId)
  const qs = params.toString()
  return request(`/api/bank/customers${qs ? `?${qs}` : ''}`)
}

export const updateBankCustomer = async (id, payload) => {
  const res = await put(`/api/bank/customers/${id}`, payload)
  notifyCustomersChanged()
  return res
}

export const setBankCustomerStatus = async (id, { status, reason }) => {
  const res = await put(`/api/bank/customers/${id}/status`, { status, reason })
  notifyCustomersChanged()
  return res
}

export const approveCustomerEnrollment = async (id) => {
  const res = await post(`/api/bank/customers/${id}/approve-enrollment`, {})
  notifyCustomersChanged()
  return res
}

export const rejectCustomerEnrollment = async (id, reason) => {
  const res = await post(`/api/bank/customers/${id}/reject-enrollment`, { reason })
  notifyCustomersChanged()
  return res
}

export const approveCustomerUpdate = async (id) => {
  const res = await post(`/api/bank/customers/${id}/approve-update`, {})
  notifyCustomersChanged()
  return res
}

export const rejectCustomerUpdate = async (id, reason) => {
  const res = await post(`/api/bank/customers/${id}/reject-update`, { reason })
  notifyCustomersChanged()
  return res
}

export const reallocateSingleCustomer = async (id, { targetAgentId, reason }) => {
  const res = await put(`/api/bank/customers/${id}/reallocate`, { targetAgentId, reason })
  notifyCustomersChanged()
  return res
}

export const getBankCustomerTransactionReport = (id, params = {}) => {
  const query = new URLSearchParams()
  if (params.range) query.append('range', params.range)
  if (params.startDate) query.append('startDate', params.startDate)
  if (params.endDate) query.append('endDate', params.endDate)
  if (params.schemeId) query.append('schemeId', params.schemeId)
  const qs = query.toString()
  return request(`/api/bank/customers/${id}/transactions${qs ? `?${qs}` : ''}`)
}

export const getBankSettings = () => request('/api/bank/settings')

export const updateAgentDefaults = (defaults) => put('/api/bank/agent-defaults', defaults)
