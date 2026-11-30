import { Router } from 'express'
import { validateAddAgent, validateUpdateAgent } from '../middleware/add-agent.validator.js'
import {
  approveTransaction,
  cancelTransaction,
  createAgent,
  createScheme,
  deleteScheme,
  getAuditEvents,
  getDashboard,
  getPendingCancellationsCount,
  listAgentCustomers,
  listAgents,
  listSchemes,
  listTransactions,
  reallocateAgentCustomers,
  rejectCancellation,
  setAgentSuspension,
  updateAgent,
  updateAgentLimit,
  updateScheme,
  getPendingCustomerApprovalsCount,
  listBankCustomers,
  approveCustomerEnrollment,
  rejectCustomerEnrollment,
  approveCustomerUpdate,
  rejectCustomerUpdate,
  updateBankCustomer,
  setBankCustomerStatus,
  reallocateSingleCustomer,
  getBankCustomerTransactionReport,
} from '../controllers/bank.controller.js'
import { requireAuth, requireRole } from '../middleware/auth.js'

const router = Router()

router.use(requireAuth, requireRole('Bank'))
router.get('/dashboard', getDashboard)
router.get('/audit-events', getAuditEvents)
router.get('/agents', listAgents)
router.post('/agents', validateAddAgent, createAgent)
router.put('/agents/:id', validateUpdateAgent, updateAgent)
router.put('/agents/:id/limit', updateAgentLimit)
router.put('/agents/:id/status', setAgentSuspension)
router.post('/agents/:id/suspension', setAgentSuspension)
router.get('/agents/:id/customers', listAgentCustomers)
router.post('/agents/reallocate-customers', reallocateAgentCustomers)
router.get('/transactions', listTransactions)
router.get('/cancellations/pending-count', getPendingCancellationsCount)
router.post('/transactions/:id/approve', approveTransaction)
router.post('/transactions/:id/cancel', cancelTransaction)
router.post('/transactions/:id/reject-cancellation', rejectCancellation)

// Customer Operations & Approvals
router.get('/customers/pending-approvals-count', getPendingCustomerApprovalsCount)
router.get('/customers', listBankCustomers)
router.put('/customers/:id', updateBankCustomer)
router.put('/customers/:id/status', setBankCustomerStatus)
router.post('/customers/:id/approve-enrollment', approveCustomerEnrollment)
router.post('/customers/:id/reject-enrollment', rejectCustomerEnrollment)
router.post('/customers/:id/approve-update', approveCustomerUpdate)
router.post('/customers/:id/reject-update', rejectCustomerUpdate)
router.put('/customers/:id/reallocate', reallocateSingleCustomer)
router.get('/customers/:id/transactions', getBankCustomerTransactionReport)

// Scheme & Receipt Configuration
router.get('/schemes', listSchemes)
router.post('/schemes', createScheme)
router.put('/schemes/:id', updateScheme)
router.delete('/schemes/:id', deleteScheme)

export default router
