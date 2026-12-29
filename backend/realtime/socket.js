import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { Server } from 'socket.io'
import { loginError, verifyTokenAndSession } from '../middleware/auth.js'
import { Agent } from '../models/Agent.js'
import { Bank } from '../models/Bank.js'
import { Session } from '../models/Session.js'
import { User } from '../models/User.js'
import { blockedUserIds } from '../utils/bankAccess.js'

let ioInstance = null
let recheckTimer = null
const SESSION_RECHECK_MS = 60 * 1000

function parseCookieHeader(cookieHeader = '') {
  const cookies = {}
  if (!cookieHeader) return cookies
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx === -1) continue
    const key = part.slice(0, eqIdx).trim()
    const val = part.slice(eqIdx + 1).trim()
    if (!key) continue
    try {
      cookies[key] = decodeURIComponent(val)
    } catch {
      cookies[key] = val
    }
  }
  return cookies
}

/**
 * Initializes Socket.IO on the shared HTTP server with JWT/Session auth and
 * tenant-scoped rooms (`user:<id>`, `bank:<id>`, `agent:<id>`, `role:Superadmin`).
 */
export function initSocket(httpServer) {
  if (ioInstance) return ioInstance

  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CLIENT_URL || 'http://localhost:5173',
      credentials: true,
    },
  })

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookieHeader(socket.handshake.headers?.cookie)
      const bearer = socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '')
      const token = cookies.accessToken || socket.handshake.auth?.token || bearer

      const result = await verifyTokenAndSession(token, { allowPending: false, touchSession: false })
      if (result.errorStatus) {
        return next(new Error(result.errorMessage || 'Unauthorized'))
      }

      socket.data.auth = result.auth
      socket.data.token = token
      await joinRooms(socket)

      return next()
    } catch {
      return next(new Error('Unauthorized'))
    }
  })

  ioInstance = io
  // One timer for all sockets: each login token is checked once per tick, however many tabs share it.
  recheckTimer = setInterval(recheckSessions, SESSION_RECHECK_MS)
  if (typeof recheckTimer.unref === 'function') recheckTimer.unref()
  return io
}

export async function recheckSessions() {
  if (!ioInstance) return
  const socketsByToken = new Map()
  for (const socket of ioInstance.sockets.sockets.values()) {
    const list = socketsByToken.get(socket.data.token) || []
    list.push(socket)
    socketsByToken.set(socket.data.token, list)
  }
  // A fixed number of queries for all tokens together, instead of some per token.
  const tokens = [...socketsByToken.keys()]
  const decoded = tokens.map((token) => {
    try {
      return jwt.verify(token, process.env.JWT_SECRET)
    } catch {
      return null
    }
  })
  try {
    const valid = decoded.filter(Boolean)
    const [users, sessions] = await Promise.all([
      User.find({ _id: { $in: valid.map((d) => d.sub).filter((id) => mongoose.isValidObjectId(id)) } }).select('is_active').lean(),
      Session.find({
        session_id: { $in: valid.map((d) => d.sid).filter(Boolean) },
        expires_at: { $gt: new Date() },
        superseded: { $ne: true },
      }).select('session_id user_id').lean(),
    ])
    const blocked = await blockedUserIds(valid)
    const userById = new Map(users.map((u) => [String(u._id), u]))
    const sessionById = new Map(sessions.map((s) => [s.session_id, s]))
    tokens.forEach((token, i) => {
      const d = decoded[i]
      const user = d && userById.get(String(d.sub))
      const session = d && sessionById.get(d.sid)
      const ok = d && session && String(session.user_id) === String(d.sub) && loginError(d, user, session) === null
      if (!ok || blocked.has(String(d.sub))) socketsByToken.get(token).forEach((socket) => socket.disconnect(true))
    })
  } catch (err) {
    // If the check itself fails, disconnect rather than trust the session (same as the old per-token check).
    console.error('Socket session recheck error:', err)
    for (const sockets of socketsByToken.values()) sockets.forEach((socket) => socket.disconnect(true))
  }
}

// Joins before the connection opens, so no event emitted during setup is missed.
async function joinRooms(socket) {
  const { sub: userId, role } = socket.data.auth
  socket.join(`user:${String(userId)}`)

  try {
    if (role === 'Bank') {
      const bank = await Bank.findOne({ user_id: userId }).select('_id').lean()
      if (bank?._id) socket.join(`bank:${String(bank._id)}`)
    } else if (role === 'Agent') {
      const agent = await Agent.findOne({ user_id: userId }).select('_id').lean()
      if (agent?._id) socket.join(`agent:${String(agent._id)}`)
    } else if (role === 'Superadmin') {
      socket.join('role:Superadmin')
    }
  } catch (err) {
    console.error('Socket room resolution error:', err)
  }
}

export async function closeSocket() {
  if (!ioInstance) return
  clearInterval(recheckTimer)
  recheckTimer = null
  await ioInstance.close()
  ioInstance = null
}

function emitToRoom(room, event, payload) {
  if (!ioInstance || !room) return
  ioInstance.to(room).emit(event, {
    ...payload,
    emittedAt: new Date().toISOString(),
  })
}

export function emitToBank(bankId, event, payload = {}) {
  if (!bankId) return
  emitToRoom(`bank:${String(bankId)}`, event, payload)
}

export function emitToAgent(agentId, event, payload = {}) {
  if (!agentId) return
  emitToRoom(`agent:${String(agentId)}`, event, payload)
}

export function emitToUser(userId, event, payload = {}) {
  if (!userId) return
  emitToRoom(`user:${String(userId)}`, event, payload)
}

export function emitToSuperadmin(event, payload = {}) {
  emitToRoom('role:Superadmin', event, payload)
}
