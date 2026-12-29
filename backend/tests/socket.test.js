import { jest, describe, it, beforeAll, beforeEach, afterAll, afterEach, expect } from '@jest/globals'
import http from 'node:http'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { io as connectClient } from 'socket.io-client'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Session } from '../models/Session.js'
import { User } from '../models/User.js'
import { chain } from './helpers.js'

process.env.JWT_SECRET ??= 'test-jwt-secret'

const waitFor = (socket, event) => new Promise((resolve) => socket.once(event, resolve))

describe('socket realtime gate', () => {
  const userId = new mongoose.Types.ObjectId()
  const agentId = new mongoose.Types.ObjectId()
  const token = jwt.sign({ sub: String(userId), sid: 'sess-1', role: 'Agent' }, process.env.JWT_SECRET)

  let closeSocket
  let io
  let port
  let client

  beforeAll(async () => {
    const { initSocket, closeSocket: close } = await import('../realtime/socket.js')
    closeSocket = close
    const httpServer = http.createServer()
    io = initSocket(httpServer)
    await new Promise((resolve) => httpServer.listen(0, resolve))
    port = httpServer.address().port
  })

  afterAll(async () => {
    await closeSocket()
  })

  beforeEach(() => {
    jest.spyOn(Bank, 'findOne').mockImplementation(() => chain(null))
    jest.spyOn(User, 'findById').mockImplementation(() => chain({ is_active: true }))
    jest.spyOn(Session, 'findOne').mockImplementation(() => chain({ last_activity_at: new Date() }))
    jest.spyOn(Agent, 'findOne').mockImplementation(() => chain({ _id: agentId }))
    // The periodic recheck reads every token's user and session in one query each.
    jest.spyOn(User, 'find').mockImplementation(() => chain([{ _id: userId, is_active: true }]))
    jest.spyOn(Agent, 'find').mockImplementation(() => chain([{ user_id: userId, bank_id: agentId }]))
    jest.spyOn(Bank, 'find').mockImplementation(() => chain([]))
    jest.spyOn(Session, 'find').mockImplementation(() => chain([{ session_id: 'sess-1', user_id: userId }]))
  })

  afterEach(() => {
    client?.close()
    client = null
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const open = (headers) => {
    client = connectClient(`http://localhost:${port}`, {
      transports: ['websocket'],
      extraHeaders: headers,
      forceNew: true,
      reconnection: false,
    })
    return client
  }

  it('refuses a connection with no login cookie', async () => {
    const socket = open({})
    await waitFor(socket, 'connect_error')
    expect(socket.connected).toBe(false)
  })

  it('joins the agent room for a logged-in agent', async () => {
    const socket = open({ Cookie: `accessToken=${token}` })
    await waitFor(socket, 'connect')
    expect(io.sockets.adapter.rooms.get(`agent:${agentId}`)?.has(socket.id)).toBe(true)
  })

  it('disconnects a live socket once its session is gone', async () => {
    const { recheckSessions } = await import('../realtime/socket.js')
    const socket = open({ Cookie: `accessToken=${token}` })
    await waitFor(socket, 'connect')

    Session.find.mockImplementation(() => chain([]))
    const disconnected = waitFor(socket, 'disconnect')
    await recheckSessions()
    await disconnected
    expect(socket.connected).toBe(false)
  })

  it('checks a shared login token once, however many sockets use it', async () => {
    const { recheckSessions } = await import('../realtime/socket.js')
    const first = open({ Cookie: `accessToken=${token}` })
    const second = open({ Cookie: `accessToken=${token}` })
    await Promise.all([waitFor(first, 'connect'), waitFor(second, 'connect')])

    const sessionLookups = Session.find.mock.calls.length
    await recheckSessions()
    expect(Session.find.mock.calls.length - sessionLookups).toBe(1)
    expect(first.connected && second.connected).toBe(true)
  })

  it('disconnects a live socket whose user has been deactivated', async () => {
    const { recheckSessions } = await import('../realtime/socket.js')
    const socket = open({ Cookie: `accessToken=${token}` })
    await waitFor(socket, 'connect')

    User.find.mockImplementation(() => chain([{ _id: userId, is_active: false }]))
    const disconnected = waitFor(socket, 'disconnect')
    await recheckSessions()
    await disconnected
    expect(socket.connected).toBe(false)
  })

  it('disconnects a live socket whose bank has been blocked', async () => {
    const { recheckSessions } = await import('../realtime/socket.js')
    const socket = open({ Cookie: `accessToken=${token}` })
    await waitFor(socket, 'connect')
    Bank.find.mockImplementation(() => chain([{ _id: agentId, license_expiry: new Date('2030-01-01'), compliance_status: { account_status: 'Suspended' } }]))
    const gone = waitFor(socket, 'disconnect')
    await recheckSessions()
    await gone
  })

  it('disconnects every socket if the recheck query itself fails', async () => {
    const { recheckSessions } = await import('../realtime/socket.js')
    const socket = open({ Cookie: `accessToken=${token}` })
    await waitFor(socket, 'connect')

    jest.spyOn(console, 'error').mockImplementation(() => {})
    Session.find.mockImplementation(() => { throw new Error('database down') })
    const disconnected = waitFor(socket, 'disconnect')
    await recheckSessions()
    await disconnected
    expect(socket.connected).toBe(false)
  })
})
