import { api } from '../../shared/api'
export type { RecordRow } from '@starter/api-client'
export const { listRecords, saveRecord, deleteRecord } = api
