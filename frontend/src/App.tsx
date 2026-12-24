import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'

type User = { id: number; username: string; email?: string; privileges: number }
type Message = { id: number; chat_id: number; user_id: number; sent_at: string; edited_at: string | null; text: string }
type Chat = { id: number; title: string | null; created_at: string; type: 'private' | 'group'; owner_id: number; members: User[]; last_message: Message | null }
type Session = { token: string; expires_in: number; user: User }
const API = '/api/v1'

async function request<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
  })
  const data = await response.json().catch(() => null)
  if (response.status === 401 && token) {
    window.dispatchEvent(new Event('messenger:unauthorized'))
  }
  if (!response.ok) throw new Error(data?.error || `Ошибка ${response.status}`)
  return data as T
}

function passwordByteLength(value: string) { return new TextEncoder().encode(value).length }
function initials(name: string) { return name.slice(0, 2).toUpperCase() }
function time(value?: string) { return value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '' }

function Avatar({ name, small = false }: { name: string; small?: boolean }) {
  const colors = ['#6d5dfc', '#168c85', '#d47b48', '#3978c8', '#b35ca7']
  const color = colors[name.split('').reduce((a, c) => a + c.charCodeAt(0), 0) % colors.length]
  return <span className={`avatar ${small ? 'avatar-small' : ''}`} style={{ background: color }}>{initials(name)}</span>
}

function App() {
  const [session, setSession] = useState<Session | null>(() => {
    const token = localStorage.getItem('messenger_token')
    const user = localStorage.getItem('messenger_user')
    return token && user ? { token, user: JSON.parse(user), expires_in: 21600 } : null
  })
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [authForm, setAuthForm] = useState({ username: '', password: '', email: '' })
  const [authError, setAuthError] = useState('')
  const [busy, setBusy] = useState(false)
  const [chats, setChats] = useState<Chat[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [activeChat, setActiveChat] = useState<Chat | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [search, setSearch] = useState('')
  const [showUsers, setShowUsers] = useState(false)
  const [usersMode, setUsersMode] = useState<'new-chat' | 'add-member'>('new-chat')
  const [showAdmin, setShowAdmin] = useState(false)
  const [adminTarget, setAdminTarget] = useState<User | null>(null)
  const [adminCreate, setAdminCreate] = useState(false)
  const [showProfile, setShowProfile] = useState(false)
  const [showDetails, setShowDetails] = useState(true)
  const [newGroup, setNewGroup] = useState(false)
  const [groupTitle, setGroupTitle] = useState('')
  const [selectedUsers, setSelectedUsers] = useState<number[]>([])
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState<number | null>(null)
  const [editText, setEditText] = useState('')
  const [olderLoading, setOlderLoading] = useState(false)
  const [hasOlder, setHasOlder] = useState(false)
  const preserveScroll = useRef(false)
  const previousScrollHeight = useRef(0)
  const previousScrollTop = useRef(0)
  const messageScroller = useRef<HTMLDivElement>(null)
  const messagesEnd = useRef<HTMLDivElement>(null)
  const activeChatIdRef = useRef<number | null>(null)
  const activeChatGenerationRef = useRef(0)
  const pollingWindowMinIdRef = useRef<number | null>(null)
  const messagesRequestsInFlightRef = useRef(new Set<number>())
  const token = session?.token
  const me = session?.user

  const logout = useCallback(() => {
    localStorage.removeItem('messenger_token'); localStorage.removeItem('messenger_user')
    setSession(null); setActiveChat(null); setChats([]); setMessages([])
  }, [])

  useEffect(() => {
    const handleUnauthorized = () => logout()
    window.addEventListener('messenger:unauthorized', handleUnauthorized)
    return () => window.removeEventListener('messenger:unauthorized', handleUnauthorized)
  }, [logout])

  const loadChats = useCallback(async () => {
    if (!token) return
    try {
      const result = await request<Chat[]>('/chats', token)
      setChats(result)
    } catch (error) { if ((error as Error).message === 'unauthorized') logout() }
  }, [token, logout])

  const loadUsers = useCallback(async () => {
    if (!token) return
    try { setUsers(await request<User[]>('/users', token)) } catch { /* keep current list */ }
  }, [token])

  const loadMessages = useCallback(async (chat: Chat, reconcile = true) => {
    if (!token || messagesRequestsInFlightRef.current.has(chat.id)) return

    messagesRequestsInFlightRef.current.add(chat.id)
    const requestGeneration = activeChatGenerationRef.current
    try {
      const result = await request<Message[]>(`/messages?chat_id=${chat.id}&limit=150`, token)

      if (activeChatIdRef.current !== chat.id || activeChatGenerationRef.current !== requestGeneration) return

      const ordered = [...result].sort((a, b) => a.id - b.id)
      const responseMinId = ordered[0]?.id ?? null

      if (!reconcile) {
        pollingWindowMinIdRef.current = responseMinId
        setHasOlder(result.length === 150)
        setMessages(ordered)
        return
      }

      if (responseMinId !== null) pollingWindowMinIdRef.current = responseMinId
      const minId = responseMinId ?? pollingWindowMinIdRef.current

      setMessages(current => {
        if (minId === null) return current

        const olderHistory = current.filter(message => message.id < minId)
        const freshById = new Map<number, Message>(
          ordered.map(message => [message.id, message] as const)
        )

        return [...olderHistory, ...freshById.values()].sort((a, b) => a.id - b.id)
      })
    } catch (error) {
      if ((error as Error).message === 'unauthorized') logout()
    } finally {
      messagesRequestsInFlightRef.current.delete(chat.id)
    }
  }, [token, logout])

  useEffect(() => {
    if (!token) return
    void loadChats(); void loadUsers()
    const timer = window.setInterval(() => void loadChats(), 5000)
    return () => window.clearInterval(timer)
  }, [token, loadChats, loadUsers])
  useEffect(() => {
    activeChatGenerationRef.current += 1
    activeChatIdRef.current = activeChat?.id ?? null
    pollingWindowMinIdRef.current = null

    if (!activeChat || !token) return

    void loadMessages(activeChat, false)
    const timer = window.setInterval(() => void loadMessages(activeChat), 4000)
    return () => window.clearInterval(timer)
  }, [activeChat?.id, token, loadMessages])
  useEffect(() => {
    if (preserveScroll.current && messageScroller.current) {
      const element = messageScroller.current
      element.scrollTop = previousScrollTop.current + element.scrollHeight - previousScrollHeight.current
      preserveScroll.current = false
      return
    }
    messagesEnd.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, activeChat?.id])

  async function handleAuth(event: FormEvent) {
    event.preventDefault(); setAuthError(''); setBusy(true)
    if (authMode === 'register' && (passwordByteLength(authForm.password) < 8 || passwordByteLength(authForm.password) > 72)) { setAuthError('Пароль должен занимать от 8 до 72 байт'); setBusy(false); return }
    try {
      const path = authMode === 'login' ? '/auth/login' : '/users'
      const body = authMode === 'login' ? { username: authForm.username, password: authForm.password } : authForm
      if (authMode === 'register') {
        await request<User>(path, undefined, { method: 'POST', body: JSON.stringify(body) })
        setAuthMode('login'); setAuthError('Аккаунт создан. Теперь войдите.'); setAuthForm(form => ({ ...form, password: '' }))
      } else {
        const result = await request<Session>(path, undefined, { method: 'POST', body: JSON.stringify(body) })
        localStorage.setItem('messenger_token', result.token); localStorage.setItem('messenger_user', JSON.stringify(result.user)); setSession(result)
      }
    } catch (error) { setAuthError((error as Error).message) } finally { setBusy(false) }
  }

  async function openPrivate(user: User) {
    if (!token || !me || user.id === me.id) return
    try {
      if (usersMode === 'add-member' && activeChat) {
        await request('/chats/members', token, { method: 'POST', body: JSON.stringify({ chat_id: activeChat.id, user_id: user.id }) })
        const full = await request<Chat>(`/chats?id=${activeChat.id}`, token)
        setActiveChat(full); setShowUsers(false); setNotice('Участник добавлен'); return
      }
      const created = await request<{ id: number }>('/chats', token, { method: 'POST', body: JSON.stringify({ type: 'private', member_ids: [user.id] }) })
      await loadChats()
      const full = await request<Chat>(`/chats?id=${created.id}`, token)
      setMessages([]); setHasOlder(false); setActiveChat(full); setShowUsers(false); setSearch('')
    } catch (error) { setNotice((error as Error).message) }
  }

  async function createGroup(event: FormEvent) {
    event.preventDefault(); if (!token || selectedUsers.length === 0) return
    try {
      const created = await request<{ id: number }>('/chats', token, { method: 'POST', body: JSON.stringify({ type: 'group', title: groupTitle, member_ids: selectedUsers }) })
      const full = await request<Chat>(`/chats?id=${created.id}`, token)
      setMessages([]); setHasOlder(false); setActiveChat(full); setNewGroup(false); setSelectedUsers([]); setGroupTitle(''); await loadChats()
    } catch (error) { setNotice((error as Error).message) }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault(); if (!token || !activeChat || !draft.trim()) return
    try {
      const sent = await request<Message>('/messages', token, { method: 'POST', body: JSON.stringify({ chat_id: activeChat.id, text: draft.trim() }) })
      setMessages(current => [...current, sent]); setDraft(''); void loadChats()
    } catch (error) { setNotice((error as Error).message) }
  }

  async function updateMessage(id: number, text: string) {
    if (!token || !text.trim()) return
    try {
      const updated = await request<Message>(`/messages?id=${id}`, token, { method: 'PATCH', body: JSON.stringify({ text: text.trim() }) })
      setMessages(current => current.map(item => item.id === id ? updated : item)); setEditing(null)
    } catch (error) { setNotice((error as Error).message) }
  }

  async function deleteMessage(id: number) {
    if (!token || !window.confirm('Удалить сообщение?')) return
    try { await request(`/messages?id=${id}`, token, { method: 'DELETE' }); setMessages(current => current.filter(item => item.id !== id)) }
    catch (error) { setNotice((error as Error).message) }
  }

  async function loadOlder() {
    if (!token || !activeChat || !messages.length || olderLoading) return
    setOlderLoading(true)
    try {
      const result = await request<Message[]>(`/messages?chat_id=${activeChat.id}&limit=150&before=${messages[0].id}`, token)
      if (result.length < 150) setHasOlder(false)
      if (result.length) {
        const scroller = messageScroller.current
        previousScrollHeight.current = scroller?.scrollHeight || 0
        previousScrollTop.current = scroller?.scrollTop || 0
        preserveScroll.current = true
        setMessages(current => {
          const byId = new Map<number, Message>()
          ;[...result, ...current].forEach(message => byId.set(message.id, message))
          return [...byId.values()].sort((a, b) => a.id - b.id)
        })
      }
    } catch (error) { setNotice((error as Error).message) } finally { setOlderLoading(false) }
  }

  async function updateProfile(event: FormEvent) {
    event.preventDefault(); if (!token || !me) return
    const form = event.currentTarget as HTMLFormElement
    const data = new FormData(form)
    const body: Record<string, string> = {}
    for (const key of ['username', 'email', 'password']) { const value = String(data.get(key) || ''); if (value && value !== (key === 'username' ? me.username : key === 'email' ? (me.email || '') : '')) body[key] = value }
    if (!Object.keys(body).length) { setShowProfile(false); setNotice('Нет изменений'); return }
    const newPassword = body.password
    if (newPassword && (passwordByteLength(newPassword) < 8 || passwordByteLength(newPassword) > 72)) { setNotice('Пароль должен занимать от 8 до 72 байт'); return }
    try {
      const result = await request<User & { token?: string; password_version?: number }>(`/users?id=${me.id}`, token, { method: 'PATCH', body: JSON.stringify(body) })
      const { token: renewedToken, ...updatedUser } = result
      const next = { token: renewedToken || token, user: { ...me, ...updatedUser } }
      localStorage.setItem('messenger_token', next.token); localStorage.setItem('messenger_user', JSON.stringify(next.user)); setSession({ ...next, expires_in: 21600 }); setShowProfile(false); setNotice('Профиль обновлён')
    } catch (error) { setNotice((error as Error).message) }
  }

  async function renameChat() {
    if (!token || !activeChat || activeChat.type !== 'group' || (activeChat.owner_id !== me?.id && me?.privileges !== 1)) return
    const title = window.prompt('Новое название группы', activeChat.title || '')
    if (title === null || !title.trim()) return
    try {
      await request(`/chats?id=${activeChat.id}`, token, { method: 'PATCH', body: JSON.stringify({ title: title.trim().slice(0, 64) }) })
      const full = await request<Chat>(`/chats?id=${activeChat.id}`, token)
      setActiveChat(full); await loadChats(); setNotice('Название группы обновлено')
    } catch (error) { setNotice((error as Error).message) }
  }

  async function removeMember(user: User) {
    if (!token || !activeChat) return
    if (user.id !== me?.id && activeChat.owner_id !== me?.id && me?.privileges !== 1) return
    if (!window.confirm(user.id === me?.id ? 'Выйти из группы?' : `Убрать ${user.username} из группы?`)) return
    try {
      await request(`/chats/members?chat_id=${activeChat.id}&user_id=${user.id}`, token, { method: 'DELETE' })
      if (user.id === me?.id) { setActiveChat(null); setMessages([]); setNotice('Вы вышли из группы') }
      else { setActiveChat(await request<Chat>(`/chats?id=${activeChat.id}`, token)); setNotice('Участник удалён') }
      await loadChats()
    } catch (error) { setNotice((error as Error).message) }
  }

  async function deleteChat() {
    if (!token || !activeChat || (activeChat.owner_id !== me?.id && me?.privileges !== 1)) return
    if (!window.confirm('Удалить чат вместе со всеми сообщениями?')) return
    try { await request(`/chats?id=${activeChat.id}`, token, { method: 'DELETE' }); setActiveChat(null); setMessages([]); await loadChats(); setNotice('Чат удалён') }
    catch (error) { setNotice((error as Error).message) }
  }

  async function adminUpdateUser(event: FormEvent) {
    event.preventDefault(); if (!token || (!adminTarget && !adminCreate)) return
    const data = new FormData(event.currentTarget as HTMLFormElement)
    const body: Record<string, string | number> = {}
    const username = String(data.get('username') || '').trim()
    const email = String(data.get('email') || '').trim()
    const password = String(data.get('password') || '')
    const privileges = Number(data.get('privileges'))
    if (password && (passwordByteLength(password) < 8 || passwordByteLength(password) > 72)) { setNotice('Пароль должен занимать от 8 до 72 байт'); return }
    if (adminCreate) {
      if (username) body.username = username
      if (email) body.email = email
      if (password) body.password = password
      body.privileges = privileges
    } else if (adminTarget) {
      if (username && username !== adminTarget.username) body.username = username
      if (email && email !== (adminTarget.email || '')) body.email = email
      if (password) body.password = password
      if (privileges !== adminTarget.privileges) body.privileges = privileges
    }
    if (!Object.keys(body).length) { setAdminTarget(null); setAdminCreate(false); return }
    try {
      if (adminCreate) await request('/users', token, { method: 'POST', body: JSON.stringify(body) })
      else if (adminTarget) await request(`/users?id=${adminTarget.id}`, token, { method: 'PATCH', body: JSON.stringify(body) })
      setAdminTarget(null); setAdminCreate(false); await loadUsers(); setNotice(adminCreate ? 'Пользователь создан' : 'Данные пользователя обновлены')
    } catch (error) { setNotice((error as Error).message) }
  }

  async function adminDeleteUser(user: User) {
    if (!token || me?.privileges !== 1 || !window.confirm(`Удалить пользователя ${user.username}? Это также удалит его сообщения и принадлежащие ему группы.`)) return
    try {
      await request(`/users?id=${user.id}`, token, { method: 'DELETE' })
      await loadUsers(); await loadChats()
      if (activeChat?.members.some(member => member.id === user.id)) { setActiveChat(null); setMessages([]) }
      setNotice('Пользователь удалён')
    } catch (error) { setNotice((error as Error).message) }
  }

  async function deleteAccount() {
    if (!token || !me || !window.confirm('Удалить аккаунт без возможности восстановления?')) return
    try { await request(`/users?id=${me.id}`, token, { method: 'DELETE' }); logout() }
    catch (error) { setNotice((error as Error).message) }
  }

  const filteredChats = useMemo(() => chats.filter(chat => {
    const name = chat.type === 'private' ? chat.members.find(member => member.id !== me?.id)?.username || 'Личный чат' : chat.title || 'Группа'
    return name.toLowerCase().includes(search.toLowerCase())
  }), [chats, search, me?.id])
  const filteredUsers = users.filter(user => user.id !== me?.id && user.username.toLowerCase().includes(search.toLowerCase()))
  const chatName = (chat: Chat) => chat.type === 'private' ? chat.members.find(member => member.id !== me?.id)?.username || 'Личный чат' : chat.title || 'Группа'

  if (!session) return <main className="auth-page"><div className="auth-glow glow-one"/><div className="auth-glow glow-two"/><section className="auth-card"><div className="brand brand-auth brand-auth-word">MESSENGER</div><p className="eyebrow">ВАШЕ ПРОСТРАНСТВО ДЛЯ ОБЩЕНИЯ</p><h1>{authMode === 'login' ? 'С возвращением' : 'Создать аккаунт'}</h1><p className="auth-subtitle">{authMode === 'login' ? 'Продолжайте разговор там, где остановились.' : 'Присоединяйтесь к своим людям.'}</p><form onSubmit={handleAuth} className="auth-form"><label>Имя пользователя<input required minLength={3} maxLength={32} autoComplete="username" value={authForm.username} onChange={e => setAuthForm({ ...authForm, username: e.target.value })}/></label>{authMode === 'register' && <label>Email<input required type="email" maxLength={254} value={authForm.email} onChange={e => setAuthForm({ ...authForm, email: e.target.value })} /></label>}<label>Пароль<input required type="password" maxLength={72} autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} value={authForm.password} onChange={e => setAuthForm({ ...authForm, password: e.target.value })}/></label>{authError && <p className="form-error">{authError}</p>}<button className="primary-button" disabled={busy}>{busy ? 'Подождите…' : authMode === 'login' ? 'Войти' : 'Создать аккаунт'} <span>↗</span></button></form><p className="auth-switch">{authMode === 'login' ? 'Впервые здесь?' : 'Уже есть аккаунт?'} <button onClick={() => { setAuthMode(authMode === 'login' ? 'register' : 'login'); setAuthError('') }}>{authMode === 'login' ? 'Создать аккаунт' : 'Войти'}</button></p></section><div className="auth-caption">MESSENGER</div></main>

  return <main className="app-shell">
    <aside className="rail">
      <button className="rail-button active" title="Сообщения" aria-label="Сообщения">▤</button>
      <button className="rail-button" title="Контакты" aria-label="Контакты" onClick={() => { setUsersMode('new-chat'); setShowUsers(true); setSearch('') }}>♙</button>
      <button className="rail-button" title="Создать группу" aria-label="Создать группу" onClick={() => setNewGroup(true)}>⊞</button>
      <div className="rail-spacer" />
      <button className="rail-button" title="Настройки профиля" aria-label="Настройки профиля" onClick={() => setShowProfile(true)}>⚙</button>
      <button className="rail-user" title="Профиль" onClick={() => setShowProfile(true)}><Avatar name={me?.username || 'Me'} small/></button>
    </aside>

    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="brand-word">MESSENGER</div>
        <button className="round-button" title="Новый диалог" onClick={() => { setUsersMode('new-chat'); setShowUsers(true); setSearch('') }}>＋</button>
      </div>
      <div className="sidebar-tabs">
        <button className="selected">Сообщения <span>{filteredChats.length}</span></button>
        <button onClick={() => { setUsersMode('new-chat'); setShowUsers(true); setSearch('') }}>Контакты</button>
      </div>
      <label className="search-box"><span>⌕</span><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск диалогов"/><kbd>⌘ K</kbd></label>
      <div className="list-label">ВСЕ ДИАЛОГИ <span>{filteredChats.length}</span></div>
      <div className="chat-list">
        {filteredChats.map(chat => {
          const name = chatName(chat)
          const selected = activeChat?.id === chat.id
          return <button key={chat.id} className={`chat-item ${selected ? 'current' : ''}`} onClick={async () => {
            try {
              const full = await request<Chat>(`/chats?id=${chat.id}`, token)
              setMessages([]); setHasOlder(false); setActiveChat(full); setShowUsers(false)
            } catch (error) { setNotice((error as Error).message) }
          }}>
            <span className="avatar-wrap"><Avatar name={name}/></span>
            <span className="chat-copy"><b>{name}</b><small>{chat.last_message?.text || (chat.type === 'group' ? `${chat.members.length} участников` : 'Начните общение')}</small></span>
            <span className="chat-meta"><small>{time(chat.last_message?.sent_at || chat.created_at)}</small></span>
          </button>
        })}
        {filteredChats.length === 0 && <div className="empty-list">Здесь пока тихо.<br/>Начните новый диалог.</div>}
      </div>
      <div className="sidebar-bottom"><div className="workspace-card"><span className="workspace-icon">M</span><div><b>Рабочее пространство</b><small>{me?.username || 'Ваш аккаунт'}</small></div></div></div>
    </aside>
    <section className="conversation">{activeChat ? <><header className="conversation-header"><div className="header-person"><Avatar name={chatName(activeChat)}/><div><h2>{chatName(activeChat)}</h2><p>{activeChat.type === 'group' ? `${activeChat.members.length} участников` : 'Личный диалог'}</p></div></div><div className="header-actions"><button className="icon-button" title="Информация" onClick={() => setShowDetails(!showDetails)}>ⓘ</button>{activeChat.type === 'group' && <button className="icon-button" title="Добавить участника" onClick={() => { setUsersMode('add-member'); setShowUsers(true) }}>＋</button>}</div></header><div className="message-area" ref={messageScroller} onScroll={event => { if (event.currentTarget.scrollTop < 48 && hasOlder && !olderLoading) void loadOlder() }}><div className="message-date"><span>НАЧАЛО ПЕРЕПИСКИ</span></div>{olderLoading && <div className="history-loading">Загружаем предыдущие сообщения…</div>}{messages.map(message => { const mine = message.user_id === me?.id; const author = activeChat.members.find(member => member.id === message.user_id)?.username || 'Пользователь'; return <div key={message.id} className={`message-row ${mine ? 'mine' : ''}`}>{!mine && <Avatar name={author} small/>}<div className="message-content">{!mine && <span className="message-author">{author}</span>}{editing === message.id ? <div className="edit-box"><textarea value={editText} onChange={e => setEditText(e.target.value)}/><div><button onClick={() => setEditing(null)}>Отмена</button><button onClick={() => void updateMessage(message.id, editText)}>Сохранить</button></div></div> : <div className="bubble"><p>{message.text}</p><span className="message-time">{time(message.sent_at)} {message.edited_at && <i>изменено</i>}</span></div>}{(mine || me?.privileges === 1) && <div className="message-tools">{(mine || me?.privileges === 1) && <button onClick={() => { setEditing(message.id); setEditText(message.text) }}>Изменить</button>}<button onClick={() => void deleteMessage(message.id)}>Удалить</button></div>}</div></div> })}<div ref={messagesEnd}/>{messages.length === 0 && <div className="empty-conversation"><div className="empty-icon">✦</div><h3>Здесь начинается история</h3><p>Отправьте первое сообщение, чтобы начать разговор.</p></div>}</div><form className="composer" onSubmit={sendMessage}><input value={draft} maxLength={4000} onChange={e => setDraft(e.target.value)} placeholder={`Написать ${chatName(activeChat)}…`}/><span className="composer-hint">Enter ↵</span><button className="send-button" disabled={!draft.trim()} title="Отправить">➤</button></form></> : <div className="welcome-state"><div className="welcome-orbit"><span>✦</span><i/><b/></div><p className="eyebrow">ВАШЕ ПРОСТРАНСТВО</p><h1>Все важные<br/><em>разговоры</em> — здесь.</h1><p>Выберите диалог или найдите человека,<br/>с которым хочется пообщаться.</p><button className="primary-button" onClick={() => setShowUsers(true)}>Найти собеседника <span>↗</span></button></div>}</section>
    {showDetails && activeChat && <aside className="details-panel"><div className="details-header"><span>ИНФОРМАЦИЯ</span><button className="icon-button" onClick={() => setShowDetails(false)}>×</button></div><div className="details-profile"><Avatar name={chatName(activeChat)}/><h3>{chatName(activeChat)}</h3><p>{activeChat.type === 'group' ? 'Групповой чат' : 'Личный чат'}</p></div><div className="details-section"><div className="details-section-title">УЧАСТНИКИ <span>{activeChat.members.length}</span></div>{activeChat.members.map(member => <div className="member-row" key={member.id}><Avatar name={member.username} small/><span>{member.username}{member.id === me?.id ? ' (вы)' : ''}</span>{member.id === activeChat.owner_id && <small>владелец</small>}{activeChat.type === 'group' && member.id !== activeChat.owner_id && (member.id === me?.id || activeChat.owner_id === me?.id || me?.privileges === 1) && <button className="member-remove" title={member.id === me?.id ? 'Выйти' : 'Убрать участника'} onClick={() => void removeMember(member)}>×</button>}</div>)}</div><div className="details-section"><div className="details-section-title">О ЧАТЕ</div><div className="info-line"><span>Тип</span><b>{activeChat.type === 'group' ? 'Группа' : 'Личный чат'}</b></div><div className="info-line"><span>Сообщений</span><b>{messages.length}</b></div><div className="info-line"><span>Создан</span><b>{new Date(activeChat.created_at).toLocaleDateString('ru-RU')}</b></div></div>{activeChat.type === 'private' && <div className="details-section"><button className="text-action danger" onClick={() => me && void removeMember(me)}>Завершить диалог</button></div>}{activeChat.type === 'group' && <div className="details-section"><button className="text-action" onClick={() => { setUsersMode('add-member'); setShowUsers(true) }}>＋ Добавить участника</button>{(activeChat.owner_id === me?.id || me?.privileges === 1) && <><button className="text-action" onClick={() => void renameChat()}>✎ Переименовать группу</button><button className="text-action danger" onClick={() => void deleteChat()}>Удалить группу</button></>}</div>}</aside>}
    {showUsers && <div className="modal-backdrop" onClick={() => setShowUsers(false)}><section className="modal" onClick={e => e.stopPropagation()}><div className="modal-head"><div><span className="eyebrow">ВАШ КРУГ</span><h2>{usersMode === 'add-member' ? 'Добавить участника' : 'Найти людей'}</h2></div><button className="icon-button" onClick={() => setShowUsers(false)}>×</button></div><div className="search-box modal-search"><span>⌕</span><input autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск по имени пользователя"/></div><div className="user-results">{filteredUsers.map(user => <button key={user.id} className="user-result" onClick={() => void openPrivate(user)}><Avatar name={user.username}/><span><b>{user.username}</b><small>{user.privileges === 1 ? 'Администратор' : 'В Messenger'}</small></span><span className="result-arrow">↗</span></button>)}{filteredUsers.length === 0 && <p className="empty-list">Пользователи не найдены.</p>}</div>{usersMode === 'new-chat' && <button className="secondary-button" onClick={() => { setShowUsers(false); setNewGroup(true) }}>＋ Создать групповой чат</button>}</section></div>}
    {newGroup && <div className="modal-backdrop" onClick={() => setNewGroup(false)}><section className="modal" onClick={e => e.stopPropagation()}><div className="modal-head"><div><span className="eyebrow">НОВОЕ ПРОСТРАНСТВО</span><h2>Создать группу</h2></div><button className="icon-button" onClick={() => setNewGroup(false)}>×</button></div><form onSubmit={createGroup}><label className="modal-label">Название группы<input required maxLength={64} value={groupTitle} onChange={e => setGroupTitle(e.target.value)} placeholder="Например, Команда проекта"/></label><p className="modal-label">Добавить участников</p><div className="user-results selection-list">{users.filter(user => user.id !== me?.id).map(user => <label className="user-result" key={user.id}><Avatar name={user.username}/><span><b>{user.username}</b><small>Пользователь</small></span><input type="checkbox" checked={selectedUsers.includes(user.id)} onChange={e => setSelectedUsers(current => e.target.checked ? [...current, user.id] : current.filter(id => id !== user.id))}/></label>)}</div><button className="primary-button" disabled={!groupTitle.trim() || selectedUsers.length === 0}>Создать группу <span>↗</span></button></form></section></div>}
    {showProfile && me && <div className="modal-backdrop" onClick={() => setShowProfile(false)}><section className="modal" onClick={e => e.stopPropagation()}><div className="modal-head"><div><span className="eyebrow">АККАУНТ</span><h2>Ваш профиль</h2></div><button className="icon-button" onClick={() => setShowProfile(false)}>×</button></div><div className="profile-summary"><Avatar name={me.username}/><div><b>{me.username}</b><small>{me.privileges === 1 ? 'Администратор' : 'Участник Messenger'}</small></div></div><form className="profile-form" onSubmit={updateProfile}><label>Имя пользователя<input name="username" minLength={3} maxLength={32} defaultValue={me.username}/></label><label>Email<input name="email" type="email" maxLength={254} defaultValue={me.email || ''}/></label><label>Новый пароль<input name="password" type="password" maxLength={72} placeholder="Оставьте пустым, чтобы не менять"/></label><button className="primary-button">Сохранить изменения <span>↗</span></button></form><button className="logout-button" onClick={logout}>Выйти из аккаунта ↗</button><button className="text-action danger" onClick={() => void deleteAccount()}>Удалить мой аккаунт</button>{me.privileges === 1 && <button className="secondary-button" onClick={() => { setShowProfile(false); setShowAdmin(true) }}>Управление пользователями ↗</button>}</section></div>}
    {showAdmin && me?.privileges === 1 && <div className="modal-backdrop" onClick={() => setShowAdmin(false)}><section className="modal admin-modal" onClick={e => e.stopPropagation()}><div className="modal-head"><div><span className="eyebrow">АДМИНИСТРИРОВАНИЕ</span><h2>Пользователи</h2></div><button className="icon-button" onClick={() => setShowAdmin(false)}>×</button></div><button className="secondary-button" onClick={() => setAdminCreate(true)}>＋ Создать пользователя</button><div className="user-results">{users.map(user => <div className="user-result admin-user" key={user.id}><Avatar name={user.username}/><span><b>{user.username}</b><small>{user.email || 'Email скрыт'} · {user.privileges === 1 ? 'Администратор' : 'Пользователь'}</small></span><button className="member-remove" title="Редактировать" onClick={() => { setAdminCreate(false); setAdminTarget(user) }}>✎</button>{user.id !== me.id && <button className="member-remove" title="Удалить" onClick={() => void adminDeleteUser(user)}>×</button>}</div>)}</div></section></div>}
    {(adminTarget || adminCreate) && <div className="modal-backdrop" onClick={() => { setAdminTarget(null); setAdminCreate(false) }}><section className="modal" onClick={e => e.stopPropagation()}><div className="modal-head"><div><span className="eyebrow">АДМИНИСТРАТОР</span><h2>{adminCreate ? 'Создать пользователя' : 'Изменить пользователя'}</h2></div><button className="icon-button" onClick={() => { setAdminTarget(null); setAdminCreate(false) }}>×</button></div><form className="profile-form" onSubmit={adminUpdateUser}><label>Имя пользователя<input name="username" required minLength={3} maxLength={32} defaultValue={adminTarget?.username || ''}/></label><label>Email<input name="email" required type="email" maxLength={254} defaultValue={adminTarget?.email || ''}/></label><label>{adminCreate ? 'Пароль' : 'Сбросить пароль'}<input name="password" type="password" required={adminCreate} maxLength={72} placeholder="Пароль (8–72 байта)"/></label><label>Права<select name="privileges" defaultValue={adminTarget?.privileges ?? 0}><option value="0">Пользователь</option><option value="1">Администратор</option></select></label><button className="primary-button">Сохранить изменения ↗</button></form></section></div>}
    {notice && <div className="toast" onClick={() => setNotice('')}>{notice}<button>×</button></div>}
  </main>
}

export default App
