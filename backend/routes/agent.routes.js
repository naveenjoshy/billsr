import { Router } from 'express'
import {
  getAgentHome,
  getAgentLedger,
  getAgentCustomersList,
  updateAgentCustomer,
  getCustomerTransactionReport,
  createAgentTransaction,
  onboardCustomer,
  requestTransactionCancellation,
  withdrawCancellationRequest,
  getAgentTransactionDetail,
  getHandoverSummary,
  confirmHandover,
} from '../controllers/agent.controller.js'
import { requireAuth, requireRole } from '../middleware/auth.js'

const router = Router()

router.use(requireAuth, requireRole('Agent'))
router.get('/home', getAgentHome)
router.get('/ledger', getAgentLedger)
router.get('/customers', getAgentCustomersList)
router.put('/customers/:id', updateAgentCustomer)
router.get('/customers/:id/transactions', getCustomerTransactionReport)
router.get('/transactions/:id', getAgentTransactionDetail)
router.post('/transact', createAgentTransaction)
router.post('/customers', onboardCustomer)
router.post('/transactions/:id/cancel-request', requestTransactionCancellation)
router.post('/transactions/:id/withdraw-cancel', withdrawCancellationRequest)
router.get('/handover/summary', getHandoverSummary)
router.post('/handover/confirm', confirmHandover)

export default router
