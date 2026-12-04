// Rupee display with two decimals, Indian digit grouping, and a leading minus for negatives.
export const money = (value) => {
  const num = Number(value) || 0
  const formatted = `₹${Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
  return num < 0 ? `-${formatted}` : formatted
}

export const moneyShort = (val) =>
  `₹${Number(val || 0).toLocaleString('en-IN', {
    maximumFractionDigits: 0,
  })}`
