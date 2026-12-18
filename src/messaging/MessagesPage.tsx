import { Button } from '@base-ui/react/button'
import { Input } from '@base-ui/react/input'
import { MessageCircle, Plus, Search, X } from 'lucide-react'
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { StaffLedgerContext } from '../staffReplicaContext'
import { matchesText } from '../../shared/studentSearch'
import type { CachedAccess } from '../offlineAccess'
import type { Profile } from '../ProfileMenu'
import {
  messagesInbox,
  openChildView,
  queryHref,
  returnToParent,
  setQuery,
  useCoursePreference,
  useQueryState,
} from '../queryState'
import type { AssistantRole } from '../SiteAssistant'
import { useLanguage } from '../useLanguage'
import { WorkspaceBackButton } from '../WorkspaceBackButton'
import { WorkspaceNavigation } from '../WorkspaceNavigation'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { DirectChat } from './DirectChat'
import {
  accessDenied,
  readDirectContacts,
  readDirectRooms,
  type DirectRoom,
} from './directMessagesApi'
import { InboxAssistant } from './InboxAssistant'
import { messageLabels, type MessageLabels } from './messageLabels'
import './messages.css'

function subscribeOnline(update: () => void) {
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
  return () => {
    window.removeEventListener('online', update)
    window.removeEventListener('offline', update)
  }
}

export default function MessagesPage({
  userId,
  role,
  canWrite,
  profile,
  signOut,
  cached,
}: {
  userId: string
  role: AssistantRole
  canWrite: boolean
  profile: Profile
  signOut: () => void
  cached?: CachedAccess
}) {
  const { language, t } = useLanguage()
  const assistant = useRef<HTMLDialogElement>(null)
  const labels = messageLabels(language)
  const query = useQueryState()
  const { messagePeer, messageView, q } = query
  const ledger = useContext(StaffLedgerContext)
  const { defaultCourse } = useCoursePreference(
    ledger ? userId : undefined,
    {
      loaded: !!ledger?.loaded,
      defaultsReady: !!ledger?.serverLoaded || !!ledger?.offline,
    },
    ledger?.courses ?? [],
    query,
  )
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)
  const connected = online && !cached
  const canStart = canWrite && role !== 'student'
  const picker = messageView === 'new'
  const inbox = !messagePeer && !picker
  const back = { label: labels.back, onClick: () => returnToParent(messagesInbox) }

  return (
    <div className="workspace">
      <WorkspaceNavigation
        defaultCourse={defaultCourse || undefined}
        administrator={role === 'administrator'}
        student={role === 'student'}
        offline={!connected}
        profile={profile}
        leave={signOut}
        onMessages={() => assistant.current?.close()}
        back={!inbox ? back : undefined}
      />
      <main id="main-content" tabIndex={-1} className="workspace-main messages-main">
        {(!messagePeer || !connected) && (
          <WorkspacePageHeader
            title={picker && canStart ? labels.newMessage : labels.messages}
            parent={!inbox && <WorkspaceBackButton {...back} />}
            actions={
              inbox &&
              connected &&
              canStart && (
                <Button
                  type="button"
                  className="icon-button"
                  aria-label={labels.newMessage}
                  title={labels.newMessage}
                  onClick={() => openChildView({ ...messagesInbox, messageView: 'new' })}
                >
                  <Plus size={22} aria-hidden="true" />
                </Button>
              )
            }
            toolbar={
              picker && canStart && connected && <ContactSearch labels={labels} search={q} />
            }
          />
        )}
        {inbox && (
          <InboxAssistant
            dialog={assistant}
            userId={userId}
            connected={connected}
            canWrite={canWrite}
            role={role}
          />
        )}
        {!connected ? (
          <>
            <p role="status">
              {cached && !cached.offline ? t('Checking your access…') : labels.offline}
            </p>
            {cached?.offline && (
              <Button className="secondary" onClick={cached.reconnect}>
                {labels.retry}
              </Button>
            )}
          </>
        ) : messagePeer ? (
          <DirectChat key={messagePeer} userId={userId} peerId={messagePeer} back={back} />
        ) : picker && !canStart ? (
          <p role="status">{labels.denied}</p>
        ) : (
          <DirectRoomList
            key={picker ? 'contacts' : 'rooms'}
            userId={userId}
            picker={picker}
            search={q}
          />
        )}
      </main>
    </div>
  )
}

function ContactSearch({ labels, search }: { labels: MessageLabels; search: string }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="messages-search">
      <Search size={18} aria-hidden="true" />
      <Input
        ref={input}
        type="search"
        dir={search ? 'auto' : undefined}
        value={search}
        placeholder={labels.search}
        aria-label={labels.search}
        onChange={(event) => setQuery({ q: event.target.value })}
      />
      {search && (
        <Button
          type="button"
          className="icon-button"
          aria-label={labels.clear}
          title={labels.clear}
          onClick={() => {
            setQuery({ q: '' })
            input.current?.focus()
          }}
        >
          <X size={18} aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}

type ListedRoom = DirectRoom & { peerRole?: 'teacher' | 'student' }
type ListState = { kind: 'loading' | 'error' | 'denied' } | { kind: 'ready'; rooms: ListedRoom[] }

function DirectRoomList({
  userId,
  picker,
  search,
}: {
  userId: string
  picker: boolean
  search: string
}) {
  const { language } = useLanguage()
  const labels = messageLabels(language)
  const [state, setState] = useState<ListState>({ kind: 'loading' })
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const request = new AbortController()
    const read = picker ? readDirectContacts : readDirectRooms
    void read({ userId, signal: request.signal }).then(
      (rooms) => setState({ kind: 'ready', rooms }),
      (error: unknown) => {
        if (!request.signal.aborted) setState({ kind: accessDenied(error) ? 'denied' : 'error' })
      },
    )
    return () => request.abort()
  }, [userId, picker, retry])
  if (state.kind !== 'ready') {
    if (state.kind === 'loading') return <p role="status">{labels.loading}</p>
    if (state.kind === 'denied') return <p role="status">{labels.denied}</p>
    return (
      <div className="messages-load-status">
        <p role="alert">{labels.loadError}</p>
        <Button
          className="secondary"
          onClick={() => {
            setState({ kind: 'loading' })
            setRetry((previous) => previous + 1)
          }}
        >
          {labels.retry}
        </Button>
      </div>
    )
  }
  const rooms = state.rooms.filter(({ peerName }) => matchesText(peerName, search))
  if (picker && rooms.length === 0)
    return <p role="status">{search.trim() ? labels.noMatches : labels.noContacts}</p>
  if (!rooms.length) return null
  return (
    <ul className="panel messages-list">
      {rooms.map(({ peerId, peerName, peerRole }) => {
        const destination = { ...messagesInbox, messagePeer: peerId }
        return (
          <li key={peerId}>
            <a
              href={queryHref(destination)}
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return
                event.preventDefault()
                openChildView(destination)
              }}
            >
              <MessageCircle size={20} aria-hidden="true" />
              <bdi>{peerName}</bdi>
              {peerRole && <span>{labels[peerRole]}</span>}
            </a>
          </li>
        )
      })}
    </ul>
  )
}
