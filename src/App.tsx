import { useEffect, useMemo, useRef, useState } from 'react';
import { confirmResetPassword, confirmSignIn, fetchAuthSession, getCurrentUser, resetPassword, signIn, signOut } from 'aws-amplify/auth';
import { Item, ItemInput, conditions, emptyItem, formats, categories, workingStatuses, validateItem } from './model';
import type { Config } from './main';
import { prepareCover } from './covers';

const samples: Item[] = [
  { title: 'Atari 2600', maker: 'Atari', platform: 'Atari 2600', year: '1977', category: 'hardware', format: 'Console' },
  { title: 'Commodore 64', maker: 'Commodore', platform: 'Commodore 64', year: '1982', category: 'hardware', format: 'Computer' },
  { title: 'The Legend of Zelda', maker: 'Nintendo', platform: 'NES', year: '1986', category: 'software', format: 'Cartridge' },
  { title: 'The Secret of Monkey Island', maker: 'Lucasfilm Games', platform: 'Amiga', year: '1990', category: 'software', format: 'Floppy disk' },
].map((item, i) => ({ ...emptyItem, ...item, category: item.category as Item['category'], id: String(i), createdAt: '', updatedAt: '', status: i === 3 ? 'wishlist' : 'owned' }));
const message = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';

export function App({ config }: { config?: Config }) {
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(!!config);
  const [items, setItems] = useState<Item[]>(config ? [] : samples);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState('owned');
  const [platform, setPlatform] = useState('');
  const [sort, setSort] = useState('title');
  const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function request(path: string, method = 'GET', body?: ItemInput) {
    const session = await fetchAuthSession();
    if (!session.tokens) throw new Error('Your session expired. Sign out and sign in again.');
    const response = await fetch(`${config!.apiUrl}${path}`, { method, headers: { Authorization: `Bearer ${session.tokens.accessToken.toString()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message ?? 'The request failed.');
    return data;
  }
  async function load() {
    setLoading(true); setError('');
    try {
      const loaded: Item[] = []; let cursor: string | null = null;
      const seen = new Set<string>();
      do {
        const page = await request(`/items${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
        loaded.push(...page.items); cursor = page.nextCursor;
        if (cursor) { if (seen.has(cursor)) throw new Error('Collection pagination stalled. Please retry.'); seen.add(cursor); }
      } while (cursor);
      setItems([...new Map(loaded.map(item => [item.id, item])).values()]);
    } catch (e) { setError(message(e)); } finally { setLoading(false); }
  }
  useEffect(() => { if (config) void getCurrentUser().then(() => setAuthenticated(true)).catch(() => {}).finally(() => setChecking(false)); }, [config]);
  useEffect(() => { if (authenticated) void load(); }, [authenticated]);
  const filtered = useMemo(() => items.filter(a => a.status === tab && (!category || a.category === category) && (!platform || a.platform === platform) && `${a.title} ${a.maker} ${a.platform} ${a.format} ${a.serialNumber} ${a.location} ${a.notes}`.toLowerCase().includes(search.toLowerCase())).sort((a, b) => sort === 'year' ? b.year.localeCompare(a.year) : sort === 'recent' ? b.createdAt.localeCompare(a.createdAt) : a[sort as 'maker' | 'title'].localeCompare(b[sort as 'maker' | 'title'])), [items, tab, category, platform, search, sort]);
  async function save(input: ItemInput) {
    const valid = validateItem(input);
    setBusy(true);
    try {
      const existing = editing !== 'new' ? editing : null;
      const item: Item = config ? await request(existing ? `/items/${existing.id}` : '/items', existing ? 'PUT' : 'POST', valid) : { ...valid, id: existing?.id ?? crypto.randomUUID(), createdAt: existing?.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString() };
      setItems(current => [...current.filter(a => a.id !== item.id), item]); setEditing(null); setNotice('Item saved.');
    } finally { setBusy(false); }
  }
  async function remove(item: Item) {
    if (!window.confirm(`Remove “${item.title}” from your collection?`)) return;
    setBusy(true); setError('');
    try { if (config) await request(`/items/${item.id}`, 'DELETE'); setItems(current => current.filter(a => a.id !== item.id)); setEditing(null); setNotice('Item removed.'); }
    catch (e) { throw e; } finally { setBusy(false); }
  }
  return <>
    <header><a className="brand" href="/"><span className="logo">◉</span> retro inventory<span className="brand-dot">.</span></a><span className="header-note">OLD SCHOOL. WELL ORGANIZED.</span>{authenticated && <button className="text-button" onClick={async () => { try { await signOut(); setAuthenticated(false); setItems([]); } catch(e) { setError(message(e)); } }}>Sign out</button>}</header>
    {checking ? <main><p role="status">Checking your session…</p></main> : config && !authenticated ? <SignIn onSuccess={() => setAuthenticated(true)} /> : <main>
      {!config && <div className="preview">LOCAL PREVIEW <span>Explore with sample items. Changes last until you refresh; connect AWS to save your collection.</span></div>}
      <section className="intro"><div><p className="eyebrow">YOUR PERSONAL TIME MACHINE</p><h1>Classic tech.<br/><em>Still treasured.</em></h1><p className="subtitle">Every console, every computer, every game in one place.</p></div><div className="intro-record" aria-hidden="true"><div>READY<span>LOAD "*",8,1</span></div></div></section>
      <section className="stats" aria-label="Collection statistics"><div><strong>{items.filter(a => a.status === 'owned' && a.category === 'software').length}</strong><span>software titles</span></div><div><strong>{items.filter(a => a.status === 'owned' && a.category === 'hardware').length}</strong><span>hardware pieces</span></div><div><strong>{items.filter(a => a.status === 'wishlist').length}</strong><span>on the wishlist</span></div><button className="primary" onClick={() => setEditing('new')}>＋ Add an item</button></section>
      <section className="collection"><div className="collection-top"><div className="tabs" aria-label="Collection"><button aria-pressed={tab === 'owned'} className={tab === 'owned' ? 'active' : ''} onClick={() => setTab('owned')}>The collection</button><button aria-pressed={tab === 'wishlist'} className={tab === 'wishlist' ? 'active' : ''} onClick={() => setTab('wishlist')}>The wishlist</button></div><span className="count">{filtered.length} ITEMS</span></div>
      <div className="filters"><label><span className="sr-only">Category</span><select value={category} onChange={e => setCategory(e.target.value)}><option value="">Hardware &amp; software</option><option value="hardware">Hardware</option><option value="software">Software</option></select></label><label className="search"><span className="sr-only">Search items</span><input placeholder="Search names, platforms, serial numbers…" value={search} onChange={e => setSearch(e.target.value)}/></label><label><span className="sr-only">Filter by platform</span><select value={platform} onChange={e => setPlatform(e.target.value)}><option value="">All platforms</option>{[...new Set(items.map(a => a.platform).filter(Boolean))].sort().map(g => <option key={g}>{g}</option>)}</select></label><label><span className="sr-only">Sort items</span><select value={sort} onChange={e => setSort(e.target.value)}><option value="maker">Maker A–Z</option><option value="title">Name A–Z</option><option value="year">Newest release</option><option value="recent">Recently added</option></select></label></div>
      {error && <div className="error" role="alert">{error} <button onClick={() => void load()}>Retry</button></div>}<p className="sr-only" role="status">{notice}</p>
      {loading ? <p role="status" className="empty">Loading your inventory…</p> : filtered.length ? <div className="grid">{filtered.map(item => <button className="item" key={item.id} onClick={() => setEditing(item)} aria-label={`Edit ${item.title}`}><div className={`sleeve color-${[...item.maker].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4}`}><span className="sleeve-maker">{item.maker}</span>{item.coverData && <img className="cover-image" src={item.coverData} alt={`Cover of ${item.title}`} loading="lazy"/>}<div className={`device-art ${item.category}`} aria-hidden="true">{item.category === 'hardware' ? '▣' : '▤'}</div><span className="sleeve-title">{item.title}</span><small>{item.category} · {item.year || 'UNDATED'}</small></div><div className="item-info"><h3>{item.title}</h3><p>{item.maker || item.platform}</p><div><span>{item.year || '—'}{item.platform && ` · ${item.platform}`}</span><span className="badge">{item.format}</span></div></div></button>)}</div> : <div className="empty"><h2>{search || platform || category ? 'No items match.' : tab === 'wishlist' ? 'Your next great find starts here.' : 'Make room for your first classic.'}</h2><p>{search || platform || category ? 'Try a different search, category, or platform.' : 'Add hardware or software to start building your collection.'}</p><button onClick={() => setEditing('new')}>Add an item</button></div>}
      </section><footer>KEEP THE CLASSICS PLAYING.<span>RETRO INVENTORY / HARDWARE + SOFTWARE</span></footer>
    </main>}
    {editing && <Editor item={editing === 'new' ? { ...emptyItem, category: category === 'software' ? 'software' : 'hardware', format: category === 'software' ? 'Cartridge' : 'Console', status: tab as ItemInput['status'] } : editing} busy={busy} onClose={() => setEditing(null)} onSave={save} onDelete={editing === 'new' ? undefined : () => remove(editing)} />}
  </>;
}

function SignIn({ onSuccess }: { onSuccess: () => void }) {
  const [step, setStep] = useState<'login' | 'newPassword' | 'reset' | 'resetConfirm'>('login');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [code, setCode] = useState('');
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      if (step === 'reset') { await resetPassword({ username: email }); setStep('resetConfirm'); setPassword(''); return; }
      if (step === 'resetConfirm') { await confirmResetPassword({ username: email, confirmationCode: code, newPassword: password }); setStep('login'); setPassword(''); return; }
      const result = step === 'newPassword' ? await confirmSignIn({ challengeResponse: password }) : await signIn({ username: email, password });
      if (result.isSignedIn) onSuccess();
      else if (result.nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED') { setStep('newPassword'); setPassword(''); }
      else if (result.nextStep.signInStep === 'RESET_PASSWORD') { setStep('reset'); setPassword(''); }
      else setError('This account requires an additional sign-in step. Contact the app administrator.');
    } catch(e) { setError(message(e)); } finally { setBusy(false); }
  }
  return <main className="auth"><p className="eyebrow">YOUR COLLECTION, YOUR CORNER.</p><h1>Welcome<br/><em>to the good side.</em></h1><p>Sign in to keep your items close, wherever you are.</p><form onSubmit={submit}><h2>{step === 'login' ? 'Sign in' : step === 'newPassword' ? 'Set your permanent password' : 'Reset your password'}</h2><label>Email<input type="email" autoComplete="username" required value={email} disabled={step === 'newPassword' || step === 'resetConfirm'} onChange={e => setEmail(e.target.value)}/></label>{step === 'resetConfirm' && <label>Email verification code<input required autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)}/></label>}{step !== 'reset' && <label>{step === 'login' ? 'Password' : 'New password'}<input type="password" autoComplete={step === 'login' ? 'current-password' : 'new-password'} required minLength={step === 'login' ? undefined : 12} value={password} onChange={e => setPassword(e.target.value)}/></label>}{['newPassword', 'resetConfirm'].includes(step) && <p className="hint">Use at least 12 characters with uppercase, lowercase, a number, and a symbol.</p>}{error && <p className="error" role="alert">{error}</p>}<button className="primary" disabled={busy}>{busy ? 'One moment…' : step === 'login' ? 'Sign in →' : 'Continue →'}</button>{step === 'login' && <button type="button" className="text-button" onClick={() => { setStep('reset'); setError(''); }}>Forgot password?</button>}{step === 'login' && <p className="hint">Invitation only. Use the temporary password from your welcome email the first time you sign in.</p>}</form></main>;
}

function Editor({ item, busy: saving, onClose, onSave, onDelete }: { item: ItemInput; busy: boolean; onClose: () => void; onSave: (item: ItemInput) => Promise<void>; onDelete?: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(item); const [error, setError] = useState('');
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverNotice, setCoverNotice] = useState('');
  const busy = saving || coverBusy;
  async function coverTask(action: () => Promise<void>) {
    setCoverBusy(true); setError(''); setCoverNotice('');
    try { await action(); } catch (e) { setError(message(e)); } finally { setCoverBusy(false); }
  }
  async function setCover(blob: Blob) {
    const coverData = await prepareCover(blob);
    setDraft(current => ({ ...current, coverData })); setCoverNotice('Cover ready. Save the item to keep it.');
  }
  useEffect(() => { ref.current?.showModal(); const dialog = ref.current; return () => dialog?.close(); }, []);
  const field = (key: keyof ItemInput, label: string, required = false) => <label>{label}<input value={draft[key]} required={required} maxLength={200} inputMode={key === 'year' ? 'numeric' : undefined} pattern={key === 'year' ? '(19|20|21)[0-9]{2}' : undefined} onChange={e => setDraft({ ...draft, [key]: e.target.value })}/></label>;
  const select = (key: keyof ItemInput, label: string, options: readonly string[]) => <label>{label}<select value={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.value, ...(key === 'category' ? { format: formats[e.target.value as ItemInput['category']][0] } : {}) })}>{options.map(v => <option key={v}>{v}</option>)}</select></label>;
  return <dialog aria-label="Inventory item editor" ref={ref} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}><form onSubmit={async e => { e.preventDefault(); if (busy) return; setError(''); try { await onSave(draft); } catch(e) { setError(message(e)); } }}><div className="dialog-heading"><div><p className="eyebrow">EVERY CLASSIC HAS A STORY</p><h2>{onDelete ? 'Edit your item' : 'A new addition.'}</h2></div><button type="button" disabled={busy} onClick={onClose} aria-label="Close">✕</button></div><fieldset disabled={busy}><section className="cover-editor" aria-label="Item cover">
      {draft.coverData ? <img src={draft.coverData} alt="Selected item cover"/> : <div className="cover-placeholder">No cover yet</div>}
      <div className="cover-controls"><label>Upload your own image<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => {
        const file = e.target.files?.[0]; e.target.value = ''; if (file) void coverTask(() => setCover(file));
      }}/></label>{draft.coverData && <button type="button" onClick={() => { setDraft(current => ({ ...current, coverData: '' })); setCoverNotice('Cover removed. Save the item to keep this change.'); }}>Remove cover</button>}
      <p className="hint">JPEG, PNG, or WebP. Images are resized automatically.</p></div>
    </section><p role="status" className="hint">{coverBusy ? 'Preparing your cover...' : coverNotice}</p>
    <div className="form-grid">{select('category', 'Category', categories)}{field('title', 'Name / title', true)}{field('maker', draft.category === 'hardware' ? 'Manufacturer' : 'Publisher / developer')}{field('platform', 'Platform', true)}{field('year', 'Release year')}{select('format', 'Type / media', formats[draft.category])}{select('condition', 'Cosmetic condition', conditions)}{select('workingStatus', 'Working status', workingStatuses)}{field('serialNumber', draft.category === 'hardware' ? 'Model / serial number' : 'Catalog / version number')}{field('location', 'Storage location')}{field('region', 'Region')}{field('completeness', 'Included items / completeness')}{select('status', 'Collection', ['owned', 'wishlist'])}</div><label>Notes<textarea rows={3} maxLength={4000} placeholder="Repairs, accessories, purchase details, memories…" value={draft.notes} onChange={e => setDraft({ ...draft, notes: e.target.value })}/></label></fieldset>{error && <p className="error" role="alert">{error}</p>}<div className="dialog-actions">{onDelete && <button type="button" className="danger" disabled={busy} onClick={async () => { try { await onDelete(); } catch(e) { setError(message(e)); } }}>Remove item</button>}<button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save item'}</button></div></form></dialog>;
}
