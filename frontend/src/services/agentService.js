import { request } from './apiClient'
import {
  applyOutboxToAgentHome,
  generateClientTxId,
  listOfflineTransactions,
  loadAgentHomeSnapshot,
  saveAgentHomeSnapshot,
} from '../utils/offlineCollections'

export const getAgentHome = async () => {
  try {
    const data = await request('/api/agent/home')
    await saveAgentHomeSnapshot(data?.agent, data)
    const outbox = await listOfflineTransactions(data?.agent)
    return applyOutboxToAgentHome(data, outbox)
  } catch (err) {
    if (err instanceof Error && err.message === 'Server unreachable') {
      const snapshot = await loadAgentHomeSnapshot()
      if (snapshot?.data) {
        const outbox = await listOfflineTransactions(snapshot.data?.agent)
        return {
          ...applyOutboxToAgentHome(snapshot.data, outbox),
          _offlineCachedAt: snapshot.updatedAt,
        }
      }
    }
    throw err
  }
}

export const getAgentLedger = (date) =>
  request(`/api/agent/ledger${date ? `?date=${encodeURIComponent(date)}` : ''}`)
export const getAgentTransaction = (id) => request(`/api/agent/transactions/${id}`)
export const createAgentTransaction = (data) =>
  request('/api/agent/transact', {
    method: 'POST',
    // On a very weak signal this gives up, and the entry is saved on the phone instead.
    timeout: 20000,
    body: JSON.stringify({
      ...data,
      clientTxId: data?.clientTxId || generateClientTxId(),
    }),
  })

export const onboardCustomer = (data) =>
  request('/api/agent/customers', {
    method: 'POST',
    body: JSON.stringify(data),
  })

export const getAgentCustomers = () => request('/api/agent/customers')

export const updateAgentCustomer = (id, data) =>
  request(`/api/agent/customers/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })

export const getCustomerTransactionReport = (id, params = {}) => {
  const query = new URLSearchParams()
  if (params.range) query.append('range', params.range)
  if (params.startDate) query.append('startDate', params.startDate)
  if (params.endDate) query.append('endDate', params.endDate)
  if (params.schemeId) query.append('schemeId', params.schemeId)
  const qs = query.toString()
  return request(`/api/agent/customers/${id}/transactions${qs ? `?${qs}` : ''}`)
}

export const requestTransactionCancellation = (id, reason) =>
  request(`/api/agent/transactions/${id}/cancel-request`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  })

export const withdrawCancellationRequest = (id) =>
  request(`/api/agent/transactions/${id}/withdraw-cancel`, {
    method: 'POST',
  })

export const getHandoverSummary = (fromDate, toDate) =>
  request(`/api/agent/handover/summary?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`)

export const confirmHandover = (fromDate, toDate) =>
  request('/api/agent/handover/confirm', {
    method: 'POST',
    body: JSON.stringify({ fromDate, toDate }),
  })

export const createAgentRoute = (data) =>
  request('/api/agent/routes', {
    method: 'POST',
    body: JSON.stringify(data),
  })

export const setAgentRouteCustomers = (routeId, customerIds) =>
  request(`/api/agent/routes/${routeId}/customers`, {
    method: 'PUT',
    body: JSON.stringify({ customerIds }),
  })
