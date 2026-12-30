import { Router } from 'express'
import { validateAddAgent, validateAgentDefaults, validateUpdateAgent } from '../middleware/add-agent.validator.js'
import {
  createAgent,
  listAgentCustomers,
  listAgents,
  setAgentDevice,
  setAgentSuspension,
  updateAgent,
  updateAgentLimit,
} from '../controllers/bank.agents.controller.js'
import { approveAgentUpdate, rejectAgentUpdate } from '../controllers/bank.agent.updates.controller.js'
import { reallocateAgentCustomers } from '../controllers/bank.agent.reallocation.controller.js'
import { reallocateSingleCustomer } from '../controllers/bank.customers.controller.js'
import { updateBankCustomer, setBankCustomerStatus } from '../controllers/bank.customer.edits.controller.js'
import { getPendingCustomerApprovalsCount, listBankCustomers } from '../controllers/bank.customer.directory.controller.js'
import {
  approveCustomerEnrollment,
  rejectCustomerEnrollment,
  approveCustomerUpdate,
  rejectCustomerUpdate,
} from '../controllers/bank.customer.approvals.controller.js'
import {
  getDashboard,
  verifyHandover,
} from '../controllers/bank.dashboard.controller.js'
import {
  getMonthlyConsolidatedReport,
  getBankCustomerTransactionReport,
} from '../controllers/bank.reports.controller.js'
import {
  createScheme,
  deleteScheme,
  listSchemes,
  updateScheme,
} from '../controllers/bank.schemes.controller.js'
import {
  cancelTransaction,
  getAuditEvents,
  getPendingCancellationsCount,
  listTransactions,
  rejectCancellation,
} from '../controllers/bank.transactions.controller.js'
import { getBankSettings, updateAgentDefaults } from '../controllers/bank.settings.controller.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { bankSchemas } from '../middleware/requestSchemas.js'

const router = Router()

router.use(requireAuth, requireRole('Bank'))
router.get('/dashboard', getDashboard)
router.get('/audit-events', getAuditEvents)
router.get('/settings', getBankSettings)
router.put('/agent-defaults', validateAgentDefaults, updateAgentDefaults)
router.get('/agents', listAgents)
router.post('/agents', validateAddAgent, createAgent)
router.put('/agents/:id', validateUpdateAgent, updateAgent)
router.put('/agents/:id/limit', bankSchemas.updateAgentLimit, updateAgentLimit)
router.post('/agents/:id/approve-update', bankSchemas.approveAgentUpdate, approveAgentUpdate)
router.post('/agents/:id/reject-update', bankSchemas.rejectAgentUpdate, rejectAgentUpdate)
router.post('/agents/:id/suspension', bankSchemas.setAgentSuspension, setAgentSuspension)
router.post('/agents/:id/device', bankSchemas.setAgentDevice, setAgentDevice)
router.get('/agents/:id/customers', listAgentCustomers)
router.post('/agents/reallocate-customers', bankSchemas.reallocateAgentCustomers, reallocateAgentCustomers)
router.get('/transactions', listTransactions)
router.get('/transactions/monthly-report', getMonthlyConsolidatedReport)
router.post('/handovers/:id/verify', verifyHandover)
router.get('/cancellations/pending-count', getPendingCancellationsCount)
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
