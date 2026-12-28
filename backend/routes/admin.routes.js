import { Router } from 'express'
import { extendLicense, listBanks, onboardBank, setSuspension } from '../controllers/admin.banks.controller.js'
import { getGlobalAuditLogs } from '../controllers/admin.audit.controller.js'
import { listAdminAgents, listAdminCustomers } from '../controllers/admin.controller.js'
import { listAdminRecords, updateAdminRecordStatus } from '../controllers/admin.records.controller.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { validateOnboardBank } from '../middleware/onboard-bank.validator.js'
import { adminSchemas } from '../middleware/requestSchemas.js'

const router = Router()

router.use(requireAuth, requireRole('Superadmin'))
router.get('/banks', listBanks)
router.post('/banks', validateOnboardBank, onboardBank)
router.post('/banks/:id/extend', adminSchemas.extendLicense, extendLicense)
router.post('/banks/:id/suspension', adminSchemas.setSuspension, setSuspension)

// Global Audit & Security Logs endpoints
router.get('/audit-logs', getGlobalAuditLogs)
router.get('/agents', listAdminAgents)
router.get('/customers', listAdminCustomers)

// Record status: view and change receipt, customer and agent status, including inactive or cancelled ones. Loaded only on request.
router.get('/records', listAdminRecords)
router.patch('/records/:kind/:id/status', updateAdminRecordStatus)

export default router
