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
  getMonthlyConsolidatedReport,
  verifyHandover,
  reallocateAgentCustomers,
  rejectCancellation,
  setAgentSuspension,
  updateAgent,
  updateAgentLimit,
  approveAgentUpdate,
  rejectAgentUpdate,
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
import { bankSchemas } from '../middleware/requestSchemas.js'

const router = Router()

router.use(requireAuth, requireRole('Bank'))
router.get('/dashboard', getDashboard)
router.get('/audit-events', getAuditEvents)
router.get('/agents', listAgents)
router.post('/agents', validateAddAgent, createAgent)
router.put('/agents/:id', validateUpdateAgent, updateAgent)
router.put('/agents/:id/limit', bankSchemas.updateAgentLimit, updateAgentLimit)
router.post('/agents/:id/approve-update', bankSchemas.approveAgentUpdate, approveAgentUpdate)
router.post('/agents/:id/reject-update', bankSchemas.rejectAgentUpdate, rejectAgentUpdate)
router.put('/agents/:id/status', bankSchemas.setAgentSuspension, setAgentSuspension)
router.post('/agents/:id/suspension', bankSchemas.setAgentSuspension, setAgentSuspension)
router.get('/agents/:id/customers', listAgentCustomers)
router.post('/agents/reallocate-customers', bankSchemas.reallocateAgentCustomers, reallocateAgentCustomers)
router.get('/transactions', listTransactions)
router.get('/transactions/monthly-report', getMonthlyConsolidatedReport)
router.post('/handovers/:id/verify', verifyHandover)
router.get('/cancellations/pending-count', getPendingCancellationsCount)
router.post('/transactions/:id/approve', bankSchemas.approveTransaction, approveTransaction)
router.post('/transactions/:id/cancel', bankSchemas.cancelTransaction, cancelTransaction)
router.post('/transactions/:id/reject-cancellation', bankSchemas.rejectCancellation, rejectCancellation)

// Customer Operations & Approvals
router.get('/customers/pending-approvals-count', getPendingCustomerApprovalsCount)
router.get('/customers', listBankCustomers)
router.put('/customers/:id', bankSchemas.updateBankCustomer, updateBankCustomer)
router.put('/customers/:id/status', bankSchemas.setBankCustomerStatus, setBankCustomerStatus)
router.post('/customers/:id/approve-enrollment', bankSchemas.approveCustomerEnrollment, approveCustomerEnrollment)
router.post('/customers/:id/reject-enrollment', bankSchemas.rejectCustomerEnrollment, rejectCustomerEnrollment)
router.post('/customers/:id/approve-update', bankSchemas.approveCustomerUpdate, approveCustomerUpdate)
router.post('/customers/:id/reject-update', bankSchemas.rejectCustomerUpdate, rejectCustomerUpdate)
router.put('/customers/:id/reallocate', bankSchemas.reallocateSingleCustomer, reallocateSingleCustomer)
router.get('/customers/:id/transactions', getBankCustomerTransactionReport)

// Scheme & Receipt Configuration
router.get('/schemes', listSchemes)
router.post('/schemes', bankSchemas.createScheme, createScheme)
router.put('/schemes/:id', bankSchemas.updateScheme, updateScheme)
router.delete('/schemes/:id', deleteScheme)

export default router
