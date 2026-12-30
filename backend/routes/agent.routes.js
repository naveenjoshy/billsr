import { Router } from 'express'
import {
  getAgentHome,
  getAgentTransactionDetail,
} from '../controllers/agent.controller.js'
import { getAgentLedger, getCustomerTransactionReport } from '../controllers/agent.reports.controller.js'
import { getAgentCustomersList, onboardCustomer, updateAgentCustomer } from '../controllers/agent.customers.controller.js'
import { createAgentTransaction } from '../controllers/agent.transactions.controller.js'
import { createAgentRoute, setAgentRouteCustomers } from '../controllers/agent.route.controller.js'
import { requestTransactionCancellation, withdrawCancellationRequest } from '../controllers/agent.cancellation.controller.js'
import { getHandoverSummary, confirmHandover } from '../controllers/agent.handover.controller.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { recordRefusedOffline } from '../utils/refusedOffline.js'
import { agentSchemas } from '../middleware/requestSchemas.js'

const router = Router()

router.use(requireAuth, requireRole('Agent'))
router.get('/home', getAgentHome)
router.get('/ledger', getAgentLedger)
router.get('/customers', getAgentCustomersList)
router.post('/routes', agentSchemas.createRoute, createAgentRoute)
router.put('/routes/:id/customers', agentSchemas.setRouteCustomers, setAgentRouteCustomers)
router.put('/customers/:id', agentSchemas.updateCustomer, updateAgentCustomer)
router.get('/customers/:id/transactions', getCustomerTransactionReport)
router.get('/transactions/:id', getAgentTransactionDetail)
router.post('/transact', recordRefusedOffline, agentSchemas.transact, createAgentTransaction)
router.post('/customers', agentSchemas.onboardCustomer, onboardCustomer)
router.post('/transactions/:id/cancel-request', agentSchemas.cancelRequest, requestTransactionCancellation)
router.post('/transactions/:id/withdraw-cancel', agentSchemas.withdrawCancel, withdrawCancellationRequest)
router.get('/handover/summary', getHandoverSummary)
router.post('/handover/confirm', agentSchemas.confirmHandover, confirmHandover)

export default router
