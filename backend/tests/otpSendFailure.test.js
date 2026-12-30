import { jest } from '@jest/globals'

jest.unstable_mockModule('../utils/mailer.js', () => ({
  sendEmailOtp: jest.fn(async () => { throw new Error('mail server down') }),
}))
const { sendEmailOtpController } = await import('../controllers/otp.controller.js')
const { OtpChallenge } = await import('../models/OtpChallenge.js')
const { createMockRes, chain } = await import('./helpers.js')

afterEach(() => jest.restoreAllMocks())

it('removes the code when the email cannot be sent, so it can be asked for again at once', async () => {
  process.env.OTP_SECRET ??= 'test-otp-secret'
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(OtpChallenge, 'findOne').mockImplementation(() => chain(null))
  jest.spyOn(OtpChallenge, 'deleteMany').mockImplementation(async () => ({}))
  jest.spyOn(OtpChallenge, 'create').mockImplementation(async () => ({ _id: 'c1' }))
  const removed = jest.spyOn(OtpChallenge, 'deleteOne').mockImplementation(async () => ({}))

  const res = createMockRes()
  await sendEmailOtpController({ auth: { sub: 'u1' }, body: { email: 'a@example.com', purpose: 'agent_onboard' } }, res)

  expect(res.statusCode).toBe(500)
  expect(removed).toHaveBeenCalledWith({ _id: 'c1' })
})
