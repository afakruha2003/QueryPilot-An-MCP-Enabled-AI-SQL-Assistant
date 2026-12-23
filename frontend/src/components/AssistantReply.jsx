import { useRef } from 'react'

const languageCopy = {
  en: {
    pending: 'Preparing an answer…',
    stop: 'Stop',
    stopped: 'Response stopped.',
    retry: 'Try again',
    signIn: 'Sign in to query retail data.',
    network: 'Could not connect to the assistant. Check your connection and try again.',
    unavailable: 'The assistant is unavailable for this dataset.',
    unexpected: 'The assistant returned an unexpected response.',
    failure: 'The assistant could not complete this request.',
    reference: 'Reference',
    empty: 'No matching results.',
    nullValue: 'Unavailable',
    firstPage: 'Showing only the first page of results.',
    table: 'Retail results',
    viewTable: 'View table',
    closeTable: 'Close',
  },
  ar: {
    pending: 'عم جهّز الجواب…',
    stop: 'إيقاف',
    stopped: 'تم إيقاف الرد.',
    retry: 'جرّبي مرة ثانية',
    signIn: 'سجّلي الدخول للاستعلام عن بيانات المبيعات.',
    network: 'تعذّر الاتصال بالمساعد. تحققي من الاتصال وجرّبي مرة ثانية.',
    unavailable: 'المساعد غير متاح لمجموعة البيانات الحالية.',
    unexpected: 'وصل رد غير متوقع من المساعد.',
    failure: 'المساعد ما قدر يكمل الطلب.',
    reference: 'رقم المرجع',
    empty: 'ما في نتائج مطابقة.',
    nullValue: 'غير متاح',
    firstPage: 'عم نعرض الصفحة الأولى من النتائج فقط.',
    table: 'نتائج الاستعلام',
    viewTable: 'اضغط لعرض الجدول',
    closeTable: 'إغلاق',
  },
}

export function questionLanguage(question) {
  const firstLetter = question.match(/\p{L}/u)?.[0]
  return firstLetter && /\p{Script=Arabic}/u.test(firstLetter) ? 'ar' : undefined
}

export function assistantCopy(language) {
  return language?.toLowerCase().split('-')[0] === 'ar' ? languageCopy.ar : languageCopy.en
}

export function assistantError(error) {
  if (error.code === 'ASSISTANT_UNAVAILABLE') return 'unavailable'
  if (error instanceof TypeError) return 'network'
  if (error instanceof SyntaxError) return 'unexpected'
  return 'failure'
}

function Result({ result, copy }) {
  const tableDialog = useRef(null)
  const { columns, rows, truncated, labels } = result
  const names = new Map((labels ?? []).map(({ column, label }) => [column, label]))
  const labelFor = (column) => names.get(column) ?? column.replaceAll('_', ' ')
  const display = (value) => value == null ? copy.nullValue : String(value)

  if (!rows.length) return <p>{copy.empty}</p>

  return (
    <>
      {rows.length === 1 && columns.length === 1 ? (
        <dl className="assistant-metric">
          <dt dir="auto">{labelFor(columns[0])}</dt>
          <dd><bdi>{display(rows[0][columns[0]])}</bdi></dd>
        </dl>
      ) : (
        <>
          <button type="button" className="button button-secondary assistant-table-trigger"
            aria-haspopup="dialog" onClick={() => tableDialog.current?.showModal()}>
            {copy.viewTable}
          </button>
          <dialog ref={tableDialog} className="assistant-results-dialog" aria-label={copy.table}>
            <header className="assistant-results-header">
              <h3>{copy.table}</h3>
              <form method="dialog">
                <button type="submit" className="button button-secondary">{copy.closeTable}</button>
              </form>
            </header>
            <div className="assistant-result-scroll" tabIndex={0} role="region" aria-label={copy.table}>
              <table className="assistant-result-table" aria-label={copy.table}>
                <thead>
                  <tr>{columns.map((column) => <th key={column} scope="col"><bdi>{labelFor(column)}</bdi></th>)}</tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={index}>
                      {columns.map((column) => <td key={column}><bdi>{display(row[column])}</bdi></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {truncated && <p className="assistant-result-note">{copy.firstPage}</p>}
          </dialog>
        </>
      )}
      {truncated && rows.length === 1 && columns.length === 1 && <p className="assistant-result-note">{copy.firstPage}</p>}
    </>
  )
}

export default function AssistantReply({ message, canRetry, onRetry }) {
  const copy = assistantCopy(message.language)

  if (message.status === 'pending') {
    return <p className="assistant-waiting-label" role="status">{copy.pending}</p>
  }

  if (message.status === 'result') return <Result result={message.result} copy={copy} />

  if (message.status === 'error' || message.status === 'stopped') {
    return (
      <div className="assistant-reply-actions">
        <p>{copy[message.errorKind ?? 'stopped']}</p>
        {message.referenceId && <p className="assistant-result-note">
          {copy.reference} <bdi>{message.referenceId}</bdi>
        </p>}
        {canRetry && (
          <button type="button" className="button button-secondary" onClick={onRetry}>{copy.retry}</button>
        )}
      </div>
    )
  }

  return <p dir="auto">{message.text ?? copy.signIn}</p>
}
