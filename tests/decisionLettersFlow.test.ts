import { beforeEach, describe, expect, it, vi } from 'vitest'
import { vaFetch } from '../shared/vaClient'
import { fetchBinaryViaVaGovTab } from '../shared/vaGovTabFetch'
import { buildDecisionLetterUploadsForTrack, decisionLetterKey, fetchVaDecisionLetterIndex, isDecisionLetterRow, listVaDecisionLetters, rowFromClaimLetterEntry, rowFromExamResultEntry, downloadVaDecisionLetter, vaLetterIndexCategory, vaLetterListPriority } from '../shared/vaClaimLetters'
import { decisionLetterFilename, fetchImportedDecisionLetterKeys, sendDecisionLetterToVch } from '../shared/decisionLetterImport'
import { hasCloudConsent } from '../shared/privacyConsent'

vi.mock('../shared/vaClient', () => ({ vaFetch: vi.fn() }))
vi.mock('../shared/vaGovTabFetch', () => ({ fetchBinaryViaVaGovTab: vi.fn() }))
vi.mock('../shared/hubSessionRead', () => ({
  readHubAccessToken: vi.fn(async () => 'test-token'),
  readHubSession: vi.fn(async () => ({ accountId: 'account-a', accessToken: 'test-token' }))
}))
vi.mock('../shared/privacyConsent', () => ({ hasCloudConsent: vi.fn(async () => false) }))

const entry = (id: string, docType: number) => ({ documentId: id, docType, receivedAt: '2026-10-22' })

const EXAM_SWITCH = 'https://api.va.gov/v0/feature_toggles?features=cst_surface_dbqs'
const EXAM_LIST = 'https://api.va.gov/v0/dbqs'
const examEntry = (documentId: string, documentVersion = 'v1', uploadedDatetime = '2026-11-20T15:00:00Z') =>
  ({ id: documentId, type: 'dbq', attributes: { documentId, documentVersion, uploadedDatetime } })

type FakeReply = { ok: boolean, status: number, data?: unknown, error?: string, ownerEpoch?: string }
/** A pretend VA.gov: one decision letter, plus whatever the exam switch and exam list should say. */
function fakeVa(replies: { switchedOn?: boolean, switchReply?: FakeReply, exams?: FakeReply } = {}) {
  const asked: string[] = []
  const fetchPage = vi.fn(async (url: string) => {
    asked.push(url)
    if (url === EXAM_SWITCH) return replies.switchReply ?? { ok: true, status: 200, ownerEpoch: 'a', data: { data: { features: [{ name: 'cst_surface_dbqs', value: replies.switchedOn ?? true }] } } }
    if (url === EXAM_LIST) return replies.exams ?? { ok: true, status: 200, ownerEpoch: 'a', data: { data: [examEntry('exam-1')] } }
    return { ok: true, status: 200, ownerEpoch: 'a', data: { data: [entry('request', 34), entry('one', 184)] } }
  })
  return { fetchPage: fetchPage as never, asked }
}

beforeEach(() => { vi.clearAllMocks(); vi.mocked(hasCloudConsent).mockResolvedValue(false) })

describe('VA decision-letter discovery and import', () => {
  it('labels evidence requests from VA index metadata', () => {
    const row = rowFromClaimLetterEntry({
      documentId: 'evidence',
      docType: 34,
      receivedAt: '2026-10-22',
      typeDescription: 'Evidence request letter'
    })!
    expect(vaLetterIndexCategory(row)).toBe('evidence_request')
    expect(vaLetterListPriority(row)).toBeGreaterThan(vaLetterListPriority(rowFromClaimLetterEntry(entry('decision', 184))!))
  })

  it('recognizes actual camelCase VA.gov letter rows without descriptive labels', () => {
    const row = rowFromClaimLetterEntry(entry('document-id', 184))!
    expect(row.documentUuid).toBe('document-id')
    expect(row.document_type).toBe('184')
    expect(isDecisionLetterRow(row)).toBe(true)
    expect(isDecisionLetterRow(rowFromClaimLetterEntry(entry('appeal-id', 27))!)).toBe(true)
    expect(isDecisionLetterRow(rowFromClaimLetterEntry(entry('evidence-request', 34))!)).toBe(false)
  })

  it('reads all reported pages, deduplicates rows, and lists every letter with decisions first', async () => {
    vi.mocked(vaFetch).mockResolvedValueOnce({ ok: true, status: 200, data: { data: [entry('one', 184), entry('request', 34)], meta: { pagination: { totalPages: 2 } } } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { data: [entry('one', 184), entry('two', 27)], meta: { pagination: { totalPages: 2 } } } })
    expect((await listVaDecisionLetters()).map(row => row.documentUuid)).toEqual(['one', 'two', 'request'])
    expect(vaFetch).toHaveBeenNthCalledWith(2, 'https://api.va.gov/v0/claim_letters?page=2')
  })

  it('distinguishes an expired session from no letters', async () => {
    vi.mocked(vaFetch).mockResolvedValue({ ok: false, status: 401, error: 'Sign in to VA.gov' })
    await expect(listVaDecisionLetters()).rejects.toThrow('Sign in')
  })

  it('accepts an explicit empty list and rejects a successful HTTP response with a VA error', async () => {
    vi.mocked(vaFetch).mockResolvedValueOnce({ ok: true, status: 200, data: { data: [] } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { data: { features: [] } } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { data: [], errors: [{ title: 'Session expired' }] } })
    await expect(listVaDecisionLetters()).resolves.toEqual([])
    await expect(listVaDecisionLetters()).rejects.toThrow('valid claim letter list')
  })

  it('does not combine pages from different VA accounts', async () => {
    vi.mocked(vaFetch).mockResolvedValueOnce({ ok: true, status: 200, ownerEpoch: 'a', data: { data: [entry('one', 184)], meta: { pagination: { totalPages: 2 } } } })
      .mockResolvedValueOnce({ ok: true, status: 200, ownerEpoch: 'b', data: { data: [entry('two', 27)] } })
    await expect(listVaDecisionLetters()).rejects.toThrow('VA.gov account changed')
  })

  it('uses the same PDF endpoint and numeric document_type as VA.gov', async () => {
    vi.mocked(fetchBinaryViaVaGovTab).mockResolvedValue({ ok: true, status: 200, base64: btoa('%PDF-1.7') })
    await expect(downloadVaDecisionLetter(rowFromClaimLetterEntry(entry('{letter-id}', 27))!)).resolves.toBe(btoa('%PDF-1.7'))
    expect(fetchBinaryViaVaGovTab).toHaveBeenCalledWith('https://api.va.gov/v0/claim_letters/letter-id?document_type=27')
  })

  it('never assigns unlinked letters to the first completed claim', async () => {
    vi.mocked(vaFetch).mockResolvedValue({ ok: true, status: 200, data: [entry('one', 184)] })
    expect(await buildDecisionLetterUploadsForTrack({ claims: [{ id: 'claim', title: 'PTSD', status: 'COMPLETE' } as never], appeals: [] })).toEqual([])
    expect(fetchBinaryViaVaGovTab).not.toHaveBeenCalled()
  })

  it('does not download or send any PDF before cloud consent', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    await expect(sendDecisionLetterToVch(rowFromClaimLetterEntry(entry('one', 184))!, 'account-a')).rejects.toThrow('Confirm')
    expect(fetchBinaryViaVaGovTab).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends a selected PDF to the existing private library upload after consent', async () => {
    vi.mocked(hasCloudConsent).mockResolvedValue(true)
    vi.mocked(fetchBinaryViaVaGovTab).mockResolvedValue({ ok: true, status: 200, base64: btoa('%PDF-1.7') })
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ document: { id: 'saved-id' }, duplicate: true })))
    vi.stubGlobal('fetch', fetch)
    expect(await sendDecisionLetterToVch(rowFromClaimLetterEntry(entry('one', 184))!, 'account-a')).toEqual({ documentId: 'saved-id', duplicate: true })
    const [url, options] = fetch.mock.calls[0]!
    expect(url).toBe('https://claimbuilder.veteranscentralhub.com/api/documents/upload')
    expect(options.credentials).toBe('omit')
    expect(options.headers.Authorization).toBe('Bearer test-token')
    expect(options.body.get('documentTypeHint')).toBe('va_decision')
    expect(options.body.get('vaDecisionLetterKey')).toBe('one:184')
    expect(options.body.get('file').type).toBe('application/pdf')
    expect(options.body.has('conditionId')).toBe(false)
  })

  it('reads import status through the signed-in VCH account without downloading a PDF', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ letterKeys: ['one:184'] })))
    vi.stubGlobal('fetch', fetch)
    await expect(fetchImportedDecisionLetterKeys('account-a')).resolves.toEqual(['one:184'])
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://claimbuilder.veteranscentralhub.com/api/documents/va-decision-letters', expect.objectContaining({
      credentials: 'omit', headers: expect.objectContaining({ Authorization: 'Bearer test-token' })
    }))
    await expect(fetchImportedDecisionLetterKeys('account-b')).rejects.toThrow('Sign in')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetchBinaryViaVaGovTab).not.toHaveBeenCalled()
  })

  it('stops if permission is revoked during download', async () => {
    vi.mocked(hasCloudConsent).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    vi.mocked(fetchBinaryViaVaGovTab).mockResolvedValue({ ok: true, status: 200, base64: btoa('%PDF-1.7') })
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    await expect(sendDecisionLetterToVch(rowFromClaimLetterEntry(entry('one', 184))!, 'account-a')).rejects.toThrow('session changed')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('VA claim exam results', () => {
  const exam = () => rowFromExamResultEntry(examEntry('{doc-1}', '{ver-1}'))!

  it('lists exam results after decisions and before other letters', async () => {
    const { rows, examsUnavailable } = await fetchVaDecisionLetterIndex(fakeVa().fetchPage)
    expect(rows.map(vaLetterIndexCategory)).toEqual(['decision', 'exam_results', 'correspondence'])
    expect(rows[1]).toMatchObject({ documentTypeLabel: 'Claim exam results', letterDate: '2026-11-20T15:00:00Z' })
    expect(isDecisionLetterRow(rows[1]!)).toBe(false)
    expect(examsUnavailable).toBe(false)
  })

  it('does not ask VA for exam results until VA turns them on for the veteran', async () => {
    const va = fakeVa({ switchedOn: false })
    const { rows, examsUnavailable } = await fetchVaDecisionLetterIndex(va.fetchPage)
    expect(rows).toHaveLength(2)
    expect(examsUnavailable).toBe(false)
    expect(va.asked).not.toContain(EXAM_LIST)
  })

  it.each([
    ['the switch cannot be read', { switchReply: { ok: false, status: 500, error: 'VA API returned 500' } }],
    ['the exam list fails', { exams: { ok: false, status: 503, error: 'VA API returned 503' } }],
    ['the exam list is not a list', { exams: { ok: true, status: 200, ownerEpoch: 'a', data: { data: null } } }]
  ])('keeps the letters and says so when %s', async (_name, replies) => {
    const { rows, examsUnavailable } = await fetchVaDecisionLetterIndex(fakeVa(replies).fetchPage)
    expect(rows.map(row => row.documentUuid)).toEqual(['one', 'request'])
    expect(examsUnavailable).toBe(true)
  })

  it('accepts a veteran with no exam results', async () => {
    const { rows, examsUnavailable } = await fetchVaDecisionLetterIndex(fakeVa({ exams: { ok: true, status: 200, ownerEpoch: 'a', data: { data: [] } } }).fetchPage)
    expect(rows).toHaveLength(2)
    expect(examsUnavailable).toBe(false)
  })

  it('never mixes exam results from another VA account into the list', async () => {
    const va = fakeVa({ exams: { ok: true, status: 200, ownerEpoch: 'b', data: { data: [examEntry('other')] } } })
    await expect(fetchVaDecisionLetterIndex(va.fetchPage)).rejects.toThrow('VA.gov account changed')
  })

  it('skips entries without an ID or version and lists a repeated entry once', async () => {
    const data = [examEntry('exam-1'), examEntry('exam-1'), examEntry('exam-1', 'v2'), { id: 'x', attributes: { documentId: 'x' } }, null]
    const { rows } = await fetchVaDecisionLetterIndex(fakeVa({ exams: { ok: true, status: 200, ownerEpoch: 'a', data: { data } } }).fetchPage)
    expect(rows.filter(row => row.kind).map(row => row.documentVersion)).toEqual(['v1', 'v2'])
  })

  it('gives each exam PDF a key and file name ClaimBuilder accepts', () => {
    const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const row = rowFromExamResultEntry(examEntry(`{${uuid}}`, `{${uuid}}`))!
    expect(decisionLetterKey(row)).toBe(`exam_${uuid}_${uuid}:0`)
    expect(decisionLetterKey(row)).toMatch(/^[A-Za-z0-9_-]{1,100}:[0-9]{1,6}$/)
    expect(decisionLetterFilename(row)).toBe(`VA-exam-results-2026-11-20-${uuid}-aaaaaaaa.pdf`)
    expect(decisionLetterKey(rowFromExamResultEntry(examEntry('a/b c', 'x'.repeat(200)))!)).toMatch(/^[A-Za-z0-9_-]{1,100}:[0-9]{1,6}$/)
  })

  it('downloads the PDF from the address VA.gov uses and files it as a C&P exam', async () => {
    vi.mocked(hasCloudConsent).mockResolvedValue(true)
    vi.mocked(fetchBinaryViaVaGovTab).mockResolvedValue({ ok: true, status: 200, base64: btoa('%PDF-1.7') })
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ document: { id: 'saved-id' } })))
    vi.stubGlobal('fetch', fetch)
    await sendDecisionLetterToVch(exam(), 'account-a')
    expect(fetchBinaryViaVaGovTab).toHaveBeenCalledExactlyOnceWith('https://api.va.gov/v0/dbqs/%7Bdoc-1%7D/version/%7Bver-1%7D/download')
    const body = fetch.mock.calls[0]![1].body as FormData
    expect(body.get('documentTypeHint')).toBe('c_and_p_exam')
    expect(body.get('vaDecisionLetterKey')).toBe('exam_doc-1_ver-1:0')
  })

  it('does not download an exam PDF before cloud consent', async () => {
    await expect(sendDecisionLetterToVch(exam(), 'account-a')).rejects.toThrow('Confirm')
    expect(fetchBinaryViaVaGovTab).not.toHaveBeenCalled()
  })
})
