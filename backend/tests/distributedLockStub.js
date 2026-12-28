import { jest } from '@jest/globals'
import mongoose from 'mongoose'
import { TxLock } from '../models/TxLock.js'

// Lets handlers that take the per-customer lock run in unit tests without a database.
const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState')

export function stubDistributedTxLock() {
  Object.defineProperty(mongoose.connection, 'readyState', { get: () => 1, configurable: true })
  jest.spyOn(TxLock, 'findOneAndUpdate').mockImplementation(async () => ({}))
  jest.spyOn(TxLock, 'updateOne').mockImplementation(async () => ({ matchedCount: 1 }))
  jest.spyOn(TxLock, 'deleteOne').mockImplementation(async () => ({ deletedCount: 1 }))
  stubTransactionSession()
}

// Transactions need a real replica set; unit tests only check that the callback runs with a session.
// Covers both styles the code uses: withTransaction (lease helper) and startTransaction/commitTransaction (withAuditTransaction).
export function stubTransactionSession() {
  jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
    withTransaction: async (fn) => fn(),
    startTransaction() {},
    commitTransaction: async () => {},
    abortTransaction: async () => {},
    inTransaction: () => false,
    endSession: async () => {},
  }))
}

export function restoreDistributedTxLock() {
  jest.restoreAllMocks()
  if (originalReadyState) Object.defineProperty(mongoose.connection, 'readyState', originalReadyState)
}
