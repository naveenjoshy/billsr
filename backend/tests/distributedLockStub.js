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
  // Transactions need a real replica set; the unit tests only check the callback runs with the session.
  jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
    withTransaction: async (fn) => fn(),
    endSession: async () => {},
  }))
}

// Lets handlers that run a transaction (withAuditTransaction) run in unit tests without a database.
export function stubTransactionSession() {
  jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
    withTransaction: async (fn) => fn(),
    endSession: async () => {},
  }))
}

export function restoreDistributedTxLock() {
  jest.restoreAllMocks()
  if (originalReadyState) Object.defineProperty(mongoose.connection, 'readyState', originalReadyState)
}
