import { formatDateDDMMYYYY } from '../utils/dateFormat'

export { money } from '../utils/money'

export const initials = (name = '') =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase()

export const dateText = (value) => formatDateDDMMYYYY(value, { utc: true })

export const licenseLabels = {
  active: 'License Active',
  expiring: 'License Expiring',
  grace: 'In Grace Period',
  suspended: 'License Suspended',
}
