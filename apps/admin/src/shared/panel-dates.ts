import dayjs from 'dayjs'

export function dateBoundary(value: string | undefined, end: boolean) {
  if (!value) return undefined
  const day = dayjs(value)
  if (!day.isValid() || day.format('YYYY-MM-DD') !== value) return NaN
  return (end ? day.endOf('day') : day.startOf('day')).valueOf()
}
