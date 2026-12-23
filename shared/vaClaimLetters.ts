import type { ParsedVaAppeal } from './vaAppealParse'
import type { ParsedVaClaim } from './vaClaimParse'
import { vaFetch } from './vaClient'
import {
  fetchVaBinaryInPage,
  fetchVaJsonInPage,
  isVaGovPageContext
} from './vaInPageFetch'
import { fetchBinaryViaVaGovTab } from './vaGovTabFetch'
import { VA_ENDPOINTS } from './vaEndpoints'
import { requestVa } from './vaRequest'
import type { VaFetchResponse } from './messaging'

export type TrackLetterUploadPayload = {
  entityKind: 'claim' | 'appeal'
  entityId: string
  filename: string
  contentBase64: string
  letterDate?: string | null
  entityTitle?: string | null
}

const MAX_LETTERS_PER_SYNC = 10
const MAX_LETTER_BYTES = 24 * 1024 * 1024

export type VaLetterIndexRow = {
  /** Set only for claim exam results (C&P exams and DBQs). Claim letters leave it out. */
  kind?: 'exam_results'
  /** VA's version of an exam PDF. The exam download needs it; letters do not have one. */
  documentVersion?: string
  documentUuid?: string
  documentId?: string
  id?: string
  /** VBMS document type code (required for legacy GET download, e.g. 184, 27). */
  document_type?: string
  claimId?: string
  benefitsClaimId?: string
  appealId?: string
  receivedAt?: string
  documentDate?: string
  letterDate?: string
  uploadedDateTime?: string
  documentType?: string
  documentTypeLabel?: string
  typeDescription?: string
  subject?: string
  downloadUrl?: string
}

function readDocumentTypeCode(record: Record<string, unknown>) {
  const raw = record.document_type
    ?? record.documentType
    ?? record.docType
    ?? record.doc_type
    ?? record.typeId
    ?? record.type_id
  if (raw == null) return undefined
  const digits = String(raw).trim()
  return /^\d{1,6}$/.test(digits) ? digits : undefined
}

/** Flatten JSON:API claim_letters rows (same shape VeteranHQ claimPage expects). */
export function rowFromClaimLetterEntry(entry: unknown): VaLetterIndexRow | null {
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>
  const attrs = record.attributes && typeof record.attributes === 'object'
    ? record.attributes as Record<string, unknown>
    : {}
  const merged: Record<string, unknown> = { ...attrs, ...record }
  const topId = readString(record.id, 100)
  const attrDocId = readString(attrs.document_id, 100)
    ?? readString(attrs.documentId, 100)
    ?? readString(attrs.documentUuid, 100)
  const flatDocId = readString(merged.document_id, 100)
    ?? readString(merged.documentId, 100)
    ?? readString(merged.documentUuid, 100)
  const documentId = attrDocId ?? flatDocId ?? topId

  const documentType = readDocumentTypeCode(merged)
  const letterTypeLabel = readString(merged.letterType, 200)
    ?? readString(merged.letter_type, 200)
    ?? readString(merged.typeDescription, 200)
    ?? readString(merged.type_description, 200)
    ?? readString(merged.documentTypeLabel, 200)

  return normalizeLetterRow({
    documentUuid: documentId,
    documentId,
    id: topId,
    document_type: documentType,
    documentType: documentType,
    claimId: readString(merged.claimId, 80) ?? readString(merged.claim_id, 80),
    benefitsClaimId: readString(merged.benefitsClaimId, 80) ?? readString(merged.benefits_claim_id, 80),
    appealId: readString(merged.appealId, 80) ?? readString(merged.appeal_id, 80),
    receivedAt: readString(merged.receivedAt, 40) ?? readString(merged.received_at, 40),
    documentDate: readString(merged.documentDate, 40) ?? readString(merged.document_date, 40),
    letterDate: readString(merged.letterDate, 40)
      ?? readString(merged.letter_date, 40)
      ?? readString(merged.received_at, 40),
    uploadedDateTime: readString(merged.uploadedDateTime, 40),
    documentTypeLabel: letterTypeLabel,
    typeDescription: letterTypeLabel,
    subject: readString(merged.subject, 200),
    downloadUrl: readString(merged.downloadUrl, 500) ?? readString(merged.download_url, 500)
  })
}

export function isVaExamResultRow(row: VaLetterIndexRow) {
  return row.kind === 'exam_results'
}

/** One entry of VA.gov's exam results list. VA gives an ID, a version and a date, nothing about the condition. */
export function rowFromExamResultEntry(entry: unknown): VaLetterIndexRow | null {
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>
  const attrs = (record.attributes && typeof record.attributes === 'object' ? record.attributes : record) as Record<string, unknown>
  const documentId = readString(attrs.documentId, 100) ?? readString(attrs.document_id, 100)
  const documentVersion = readString(attrs.documentVersion, 100) ?? readString(attrs.document_version, 100)
  if (!documentId || !documentVersion) return null
  return {
    kind: 'exam_results',
    documentId,
    documentVersion,
    letterDate: readString(attrs.uploadedDatetime, 40) ?? readString(attrs.uploaded_datetime, 40),
    documentTypeLabel: 'Claim exam results'
  }
}

function claimLettersTotalPages(payload: unknown) {
  if (!payload || typeof payload !== 'object') return 1
  const record = payload as Record<string, unknown>
  const meta = record.meta && typeof record.meta === 'object'
    ? record.meta as Record<string, unknown>
    : null
  const pagination = meta?.pagination && typeof meta.pagination === 'object'
    ? meta.pagination as Record<string, unknown>
    : record.pagination && typeof record.pagination === 'object'
      ? record.pagination as Record<string, unknown>
      : meta
  const total = pagination?.totalPages ?? pagination?.total_pages ?? 1
  const n = typeof total === 'number' ? total : Number(total)
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(Math.trunc(n), 100)
}

function readString(value: unknown, max = 200) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function normalizeUuid(value: unknown) {
  const raw = readString(value, 80)
  if (!raw) return undefined
  return raw.replace(/[{}]/g, '')
}

function normalizeLetterRow(row: VaLetterIndexRow): VaLetterIndexRow {
  const documentUuid = normalizeUuid(row.documentUuid)
    ?? normalizeUuid(row.documentId)
    ?? normalizeUuid(row.id)
  const documentType = row.document_type
    ?? readDocumentTypeCode(row as unknown as Record<string, unknown>)
    ?? row.documentType
  return {
    ...row,
    documentUuid,
    documentId: documentUuid,
    document_type: documentType,
    documentType,
    letterDate: row.letterDate
      ?? row.documentDate
      ?? row.receivedAt
      ?? readString(row.uploadedDateTime, 40),
    documentTypeLabel: row.documentTypeLabel
      ?? row.typeDescription
      ?? readString(row.subject, 200)
  }
}

export function unwrapLetterRows(payload: unknown): VaLetterIndexRow[] {
  if (!payload) return []

  const collected: VaLetterIndexRow[] = []
  const seenPayload = new Set<unknown>()

  function collect(value: unknown, depth: number) {
    if (value == null || depth > 8) return
    if (typeof value !== 'object') return
    if (seenPayload.has(value)) return
    seenPayload.add(value)

    if (Array.isArray(value)) {
      for (const entry of value) {
        const row = rowFromClaimLetterEntry(entry)
        if (row) collected.push(row)
      }
      return
    }

    const record = value as Record<string, unknown>
    const candidates = [
      record.data,
      record.claimLetters,
      record.letters,
      record.documents
    ]

    let handled = false
    for (const candidate of candidates) {
      if (Array.isArray(candidate)) {
        handled = true
        for (const entry of candidate) {
          const row = rowFromClaimLetterEntry(entry)
          if (row) collected.push(row)
        }
        continue
      }
      if (candidate && typeof candidate === 'object') {
        const nested = candidate as Record<string, unknown>
        if (Array.isArray(nested.documents)) {
          handled = true
          for (const entry of nested.documents) {
            const row = rowFromClaimLetterEntry(entry)
            if (row) collected.push(row)
          }
        }
        if (Array.isArray(nested.data)) {
          handled = true
          for (const entry of nested.data) {
            const row = rowFromClaimLetterEntry(entry)
            if (row) collected.push(row)
          }
        }
      }
    }

    if (!handled) {
      for (const child of Object.values(record)) {
        collect(child, depth + 1)
      }
    }
  }

  collect(payload, 0)

  const deduped = new Map<string, VaLetterIndexRow>()
  for (const row of collected) {
    const id = letterRowId(row)
    const key = id
      ? `${id}:${row.document_type ?? row.documentType ?? ''}`
      : `${row.documentTypeLabel ?? ''}:${row.letterDate ?? ''}:${deduped.size}`
    if (!deduped.has(key)) deduped.set(key, row)
  }

  return [...deduped.values()]
}

function letterRowId(row: VaLetterIndexRow) {
  return row.documentUuid ?? row.documentId ?? row.id ?? null
}

export function isDecisionLetterRow(row: VaLetterIndexRow) {
  if (isVaExamResultRow(row)) return false
  if (['27', '184'].includes(row.document_type ?? row.documentType ?? '')) return true
  const label = `${row.documentTypeLabel ?? ''} ${row.documentType ?? ''} ${row.typeDescription ?? ''} ${row.subject ?? ''}`.toLowerCase()
  if (!label.trim()) return false
  return /decision|rating|denial|grant/.test(label)
    && !/evidence request|we need (?:you to|the following)|intent to file/.test(label)
}

/** Lower sorts earlier in the Letters tab (decisions, then exam results, then correspondence). */
export function vaLetterListPriority(row: VaLetterIndexRow) {
  if (isVaExamResultRow(row)) return 2
  const type = row.document_type ?? row.documentType ?? ''
  if (['27', '184'].includes(type)) return 0
  if (isDecisionLetterRow(row)) return 1
  const label = `${row.documentTypeLabel ?? ''} ${row.typeDescription ?? ''} ${row.subject ?? ''}`.toLowerCase()
  if (/evidence|development letter|we need|please (?:send|provide|submit)/.test(label)) return 3
  if (/intent to file/.test(label)) return 4
  return 5
}

export function sortVaLettersForDisplay(rows: VaLetterIndexRow[]) {
  return [...rows].sort((a, b) => {
    const priority = vaLetterListPriority(a) - vaLetterListPriority(b)
    if (priority !== 0) return priority
    const dateA = a.letterDate ?? a.documentDate ?? a.receivedAt ?? ''
    const dateB = b.letterDate ?? b.documentDate ?? b.receivedAt ?? ''
    return dateB.localeCompare(dateA)
  })
}

export type VaLetterIndexCategory = 'decision' | 'exam_results' | 'evidence_request' | 'intent_to_file' | 'correspondence'

export function vaLetterIndexCategory(row: VaLetterIndexRow): VaLetterIndexCategory {
  const priority = vaLetterListPriority(row)
  if (priority <= 1) return 'decision'
  if (priority === 2) return 'exam_results'
  if (priority === 3) return 'evidence_request'
  if (priority === 4) return 'intent_to_file'
  return 'correspondence'
}

export function vaLetterIndexCategoryLabel(category: VaLetterIndexCategory) {
  const labels: Record<VaLetterIndexCategory, string> = {
    decision: 'Decision',
    exam_results: 'C&P exam',
    evidence_request: 'Evidence request',
    intent_to_file: 'Intent to File',
    correspondence: 'Correspondence'
  }
  return labels[category]
}

function resolveEntityForLetter(
  row: VaLetterIndexRow,
  claims: ParsedVaClaim[],
  appeals: ParsedVaAppeal[]
): { entityKind: 'claim' | 'appeal', entityId: string, entityTitle: string } | null {
  const claimId = readString(row.claimId) ?? readString(row.benefitsClaimId)
  if (claimId) {
    const claim = claims.find(entry => entry.id === claimId)
    return {
      entityKind: 'claim',
      entityId: claimId,
      entityTitle: claim?.title ?? 'VA claim'
    }
  }

  const appealId = readString(row.appealId)
  if (appealId) {
    const appeal = appeals.find(entry => entry.id === appealId)
    return {
      entityKind: 'appeal',
      entityId: appealId,
      entityTitle: appeal?.title ?? 'VA appeal'
    }
  }

  // VA's index usually has no claim ID. Never guess that all letters belong
  // to the first completed claim; unlinked letters use the explicit Letters import.
  return null
}


/**
 * How VCH remembers which VA documents are already in the library: letters are `{id}:{type}`,
 * exam results `exam_{id}_{version}:0`. A new version of an exam PDF counts as a new document.
 */
export function decisionLetterKey(row: VaLetterIndexRow) {
  if (isVaExamResultRow(row)) {
    const clean = (value = '') => value.replace(/[{}]/g, '').replace(/[^A-Za-z0-9_-]/g, '_')
    return `${`exam_${clean(row.documentId)}_${clean(row.documentVersion)}`.slice(0, 100)}:0`
  }
  return `${letterRowId(row) ?? ''}:${row.document_type ?? ''}`
}

export const REFRESH_VA_DECISION_LETTERS = 'VCH_REFRESH_VA_DECISION_LETTERS'
export type VaDecisionLetterRefreshResult =
  | { ok: true, rows: VaLetterIndexRow[], ownerEpoch: string, saved: boolean, examsUnavailable?: boolean }
  | { ok: false, error: string, accountChanged?: boolean }

async function fetchClaimLettersIndexPage(url: string): Promise<VaFetchResponse> {
  if (isVaGovPageContext()) {
    return fetchVaJsonInPage(url)
  }
  return vaFetch(url)
}

function isEmptyLetterIndex(payload: unknown) {
  if (Array.isArray(payload)) return payload.length === 0
  if (!payload || typeof payload !== 'object') return false
  const { data, claimLetters, letters, documents, errors } = payload as Record<string, unknown>
  if (Array.isArray(errors) && errors.length) return false
  return [data, claimLetters, letters, documents].some(value => {
    if (Array.isArray(value)) return value.length === 0
    if (!value || typeof value !== 'object') return false
    const nested = value as Record<string, unknown>
    return [nested.documents, nested.data].some(list => Array.isArray(list) && list.length === 0)
  })
}

const VA_ACCOUNT_CHANGED_ERROR = 'Your VA.gov account changed. Refresh the letter list and try again.'

function examResultsTurnedOn(payload: unknown) {
  const features = (payload as { data?: { features?: unknown } } | null)?.data?.features
  return Array.isArray(features) && features.some(feature =>
    feature?.name === 'cst_surface_dbqs' && feature.value === true)
}

/**
 * Claim exam results, only when VA.gov itself shows them to this veteran: VA is still turning
 * them on account by account, and the extension follows VA's switch. A problem here never hides
 * the claim letters; `failed` lets the Letters tab say the exam results are missing.
 */
async function fetchVaExamResultRows(fetchPage: typeof fetchClaimLettersIndexPage, ownerEpoch: string | undefined) {
  const none = { rows: [] as VaLetterIndexRow[], failed: false }
  const turnedOn = await fetchPage(VA_ENDPOINTS.examResultsSwitch).catch(() => null)
  if (!turnedOn?.ok) return { ...none, failed: true }
  if (!examResultsTurnedOn(turnedOn.data)) return none
  const res = await fetchPage(VA_ENDPOINTS.examResults).catch(() => null)
  const entries = res?.ok ? (res.data as { data?: unknown } | null)?.data : null
  if (!res?.ok || !Array.isArray(entries)) return { ...none, failed: true }
  if (res.ownerEpoch !== ownerEpoch) throw new Error(VA_ACCOUNT_CHANGED_ERROR)
  return { rows: entries.map(rowFromExamResultEntry).filter(row => row !== null), failed: false }
}

/** Every page of GET /v0/claim_letters, then claim exam results: the same lists VA.gov's claim letters page uses. */
export async function fetchVaDecisionLetterIndex(fetchPage = fetchClaimLettersIndexPage) {
  const all: VaLetterIndexRow[] = []
  const seen = new Set<string>()
  let totalPages = 1
  let ownerEpoch: string | undefined

  for (let page = 1; page <= totalPages && page <= 100; page++) {
    const res = await fetchPage(`${VA_ENDPOINTS.claimLetters}?page=${page}`)
    if (!res.ok) throw new Error(res.error)
    if (page === 1) ownerEpoch = res.ownerEpoch
    else if (ownerEpoch !== res.ownerEpoch) throw new Error(VA_ACCOUNT_CHANGED_ERROR)

    totalPages = claimLettersTotalPages(res.data)
    const rows = unwrapLetterRows(res.data).filter(row => letterRowId(row))
    if (!rows.length && !isEmptyLetterIndex(res.data)) {
      throw new Error('VA.gov did not return a valid claim letter list.')
    }
    for (const row of rows) {
      const key = decisionLetterKey(row)
      if (seen.has(key)) continue
      seen.add(key)
      all.push(row)
    }

    if (page >= totalPages) break
  }

  const exams = await fetchVaExamResultRows(fetchPage, ownerEpoch)
  const examRows = new Map(exams.rows.map(row => [decisionLetterKey(row), row])).values()
  return { rows: sortVaLettersForDisplay([...all, ...examRows]), ownerEpoch, examsUnavailable: exams.failed }
}

export async function listVaDecisionLetters(): Promise<VaLetterIndexRow[]> {
  return (await fetchVaDecisionLetterIndex()).rows
}

/** The same signed-in PDF addresses VA.gov's claim letters page downloads from. */
function vaLetterPdfUrl(row: VaLetterIndexRow) {
  if (isVaExamResultRow(row)) {
    if (!row.documentId || !row.documentVersion) throw new Error('VA did not provide a downloadable exam document.')
    return VA_ENDPOINTS.examResultPdf(row.documentId, row.documentVersion)
  }
  const documentId = letterRowId(row)
  const docType = row.document_type ?? row.documentType
  if (!documentId || !docType || !/^\d{1,6}$/.test(docType)) throw new Error('VA did not provide a downloadable document ID and type.')
  return `${VA_ENDPOINTS.claimLetters}/${encodeURIComponent(documentId)}?document_type=${encodeURIComponent(docType)}`
}

export async function downloadVaDecisionLetter(row: VaLetterIndexRow): Promise<string> {
  const url = vaLetterPdfUrl(row)
  const result = isVaGovPageContext() ? await fetchVaBinaryInPage(url) : await fetchBinaryViaVaGovTab(url) ?? await requestVa(url, true)
  if (!result?.ok || !result.base64) throw new Error(result?.error ?? 'Open VA.gov, sign in, and try downloading this document again.')
  return result.base64
}

function base64ByteLength(base64: string) {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

/**
 * Download decision letter PDFs from VA.gov (session cookies) and encode for ClaimBuilder upload.
 * Nothing is stored in extension storage — callers POST to the webapp immediately.
 */
export async function buildDecisionLetterUploadsForTrack(input: {
  claims: ParsedVaClaim[]
  appeals: ParsedVaAppeal[]
}): Promise<TrackLetterUploadPayload[]> {
  const rows = await listVaDecisionLetters()
  if (!rows.length) return []

  const uploads: TrackLetterUploadPayload[] = []
  const seen = new Set<string>()

  for (const row of rows) {
    if (uploads.length >= MAX_LETTERS_PER_SYNC) break
    if (!isDecisionLetterRow(row)) continue

    const entity = resolveEntityForLetter(row, input.claims, input.appeals)
    if (!entity) continue

    const dedupeKey = `${entity.entityKind}:${entity.entityId}:${letterRowId(row) ?? ''}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const contentBase64 = await downloadVaDecisionLetter(row).catch(() => null)
    if (!contentBase64) continue
    if (base64ByteLength(contentBase64) > MAX_LETTER_BYTES) continue

    const letterDate = readString(row.letterDate)
      ?? readString(row.documentDate)
      ?? readString(row.receivedAt)
      ?? null

    const safeName = readString(row.subject, 40)?.replace(/[^\w.-]+/g, '-') || `va-decision-${entity.entityId.slice(0, 8)}`

    uploads.push({
      entityKind: entity.entityKind,
      entityId: entity.entityId,
      filename: `${safeName}.pdf`,
      contentBase64,
      letterDate,
      entityTitle: entity.entityTitle
    })
  }

  return uploads
}
