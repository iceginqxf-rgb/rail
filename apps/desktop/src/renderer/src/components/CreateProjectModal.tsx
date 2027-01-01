import React, { useEffect, useState } from 'react'
import { FolderOpen, Github, Lock, X } from 'lucide-react'
import { initialBoardChoice } from '../../../shared/project-navigation'
import type { ProjectDirectory, RepositoryProjects } from '../../../shared/types'
import { resolveUserErrorMessageKey, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

const control = 'block mt-1 w-full rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] px-2.5 py-2 focus:outline-none focus:border-[var(--accent)]'

export function CreateProjectModal(): React.ReactElement | null {
  const open = useRailStore(s => s.createProjectOpen)
  return open ? <ProjectForm /> : null
}

function ProjectForm(): React.ReactElement {
  const { t } = useI18n()
  const { snapshot, setSnapshot, setCreateProjectOpen, createProject, refreshLocal, selectLocal } = useRailStore()
  const [github, setGithub] = useState(false)
  const [directory, setDirectory] = useState<ProjectDirectory>()
  const [login, setLogin] = useState('')
  const [options, setOptions] = useState<RepositoryProjects>()
  const [repos, setRepos] = useState<string[]>([])
  const [repo, setRepo] = useState('')
  const [newName, setNewName] = useState('')
  const [boardId, setBoardId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [privateDescription, setPrivateDescription] = useState('')
  const [template, setTemplate] = useState(false)
  const [workflow, setWorkflow] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const accounts = snapshot?.accounts.filter(a => a.enabled) ?? []
  const owner = directory?.binding?.owner?.toLowerCase() ?? directory?.repo?.split('/')[0]
  const account = accounts.find(a => a.login === login) ??
    accounts.find(a => a.login.toLowerCase() === owner) ?? accounts[0]
  const current = account?.login
  const creatingRepo = repo === '+'
  const choices = new Set([directory?.binding?.repo.toLowerCase(), directory?.repo, ...repos].filter((r): r is string => !!r))
  const selected = options?.boards.find(b => b.id === boardId)
  const needsChoice = github && !creatingRepo && !!options && boardId === null
  const creationDenied = github && !creatingRepo && boardId === '' && options?.projectOwnerId === null
  const ready = directory && !needsChoice && !creationDenied && (!github || (current && (creatingRepo
    ? /^[\w.-]{1,100}$/.test(newName) && !/^\.{1,2}$/.test(newName)
    : repo && options && options.repo.accountLogin === current && options.repo.nameWithOwner.toLowerCase() === repo)))
  const close = () => { if (!busy) setCreateProjectOpen(false) }

  useEffect(() => {
    if (!github) return
    let active = true
    void window.rail.projectAccounts().then(s => {
      if (active) setSnapshot(s)
    }).catch(() => { if (active) setError(t('workspace.error')) })
    return () => { active = false }
  }, [github, setSnapshot, t])

  useEffect(() => {
    setRepos([])
    if (!github || !current) return
    let active = true
    void window.rail.projectRepositories(current).then(list => {
      if (active) setRepos(list.map(r => r.nameWithOwner.toLowerCase()))
    }).catch(() => { if (active) setError(t('createProject.scanError')) })
    return () => { active = false }
  }, [github, current, t])

  useEffect(() => {
    let active = true
    setOptions(undefined)
    setBoardId(null)
    setTemplate(false)
    setWorkflow(true)
    if (github && directory && current && repo && !creatingRepo) {
      void window.rail.projectOptions(current, directory.root, repo).then(data => {
        if (!active) return
        setOptions(data)
        const choice = initialBoardChoice(data.boards, directory.binding, useRailStore.getState().snapshot?.projects)
        setBoardId(choice)
        setWorkflow(choice === '')
      }).catch(() => { if (active) setError(t('createProject.scanError')) })
    }
    return () => { active = false }
  }, [github, directory, current, repo, creatingRepo, t])

  async function pick(): Promise<void> {
    const { path } = await window.rail.pickLocalRepoDir()
    if (!path) return
    setError('')
    setDirectory(undefined)
    try {
      const dir = await window.rail.workstream.inspectDirectory(path)
      setDirectory(dir)
      setTitle(dir.name)
      setPrivateDescription(dir.description ?? '')
      setRepo(dir.binding?.repo.toLowerCase() || dir.repo || '')
      setNewName(dir.name.replace(/[^\w.-]+/g, '-'))
      setLogin('')
    } catch (err) {
      setError(t(String(err).includes('Unreadable Workstream state') ? 'createProject.unreadable' : 'createProject.invalid'))
    }
  }

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (busy || !ready || !directory) return
    setBusy(true)
    setError('')
    try {
      if (github && current) {
        await createProject({
          workspaceRoot: directory.root, accountLogin: current,
          repo: creatingRepo ? `${current}/${newName}` : repo,
          newRepoName: creatingRepo ? newName : undefined,
          title: selected?.title || title.trim(), boardId: selected?.id,
          description: description.trim() || undefined, useTemplate: template, installSyncWorkflow: workflow
        })
      } else {
        const local = await window.rail.workstream.createPrivate(directory.root, title.trim(),
          privateDescription === (directory.description ?? '') ? undefined : privateDescription)
        await refreshLocal()
        selectLocal(local.workspaceRoot)
      }
      setCreateProjectOpen(false)
    } catch (err) {
      if (String(err).includes('Unreadable Workstream state')) setError(t('createProject.unreadable'))
      else if (String(err).includes('Repository link not confirmed')) setError(t('createProject.linkFailed'))
      else if (String(err).includes('Project creation not permitted')) setError(t('createProject.creationDenied'))
      else setError(github ? t(resolveUserErrorMessageKey(String(err), 'mutation')) : t('createProject.privateError'))
    } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-3" onClick={close}>
      <div role="dialog" aria-modal="true" aria-labelledby="new-project" onClick={e => e.stopPropagation()}
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] text-[length:var(--fs-sm)] text-[var(--text-primary)]">
        <div className="flex items-center justify-between p-4 pb-0">
          <h3 id="new-project" className="text-[length:var(--fs-base)] font-semibold">{t('createProject.title')}</h3>
          <button onClick={close} aria-label={t('common.cancel')}><X size={16} /></button>
        </div>
        <form onSubmit={submit}>
          <fieldset disabled={busy} className="p-4 space-y-4 min-w-0">
            <div className="grid grid-cols-2 gap-1 bg-[var(--bg-surface)] rounded-lg p-1">
              {[false, true].map(mode => (
                <button key={String(mode)} type="button" aria-pressed={github === mode}
                  onClick={() => { if (github !== mode) { setGithub(mode); setError('') } }}
                  className={`rounded-md h-8 flex items-center gap-2 justify-center font-medium ${github === mode
                    ? 'bg-[var(--bg-elevated)] shadow-[var(--shadow-card)]' : 'text-[var(--text-secondary)]'}`}>
                  {mode ? <Github size={15} /> : <Lock size={14} />}
                  {mode ? t('createProject.github') : t('createProject.private')}
                </button>
              ))}
            </div>
            <div>
              {t('createProject.main')}
              <button type="button" onClick={() => void pick()} className={control + ' flex items-center gap-2'} title={directory?.root}>
                <FolderOpen size={15} className="shrink-0" />
                <span className="truncate">{directory?.root || t('createProject.choose')}</span>
              </button>
            </div>
            {directory?.initialized && <p className="text-[var(--text-muted)]">{t('createProject.existingWorkspace')}</p>}
            {github && <>
              {current ? <label className="block">{t('createProject.account')}
                <select className={control} value={current} onChange={e => {
                  setLogin(e.target.value)
                  setRepo(directory?.binding?.repo.toLowerCase() || directory?.repo || '')
                  setError('')
                }}>
                  {accounts.map(a => <option key={a.login}>{a.login}</option>)}
                </select>
              </label> : <p>{t('sidebar.noEnabledAccountHint')}</p>}
              {directory && current && <label className="block">{t('createProject.repository')}
                <select className={control} value={repo} onChange={e => { setRepo(e.target.value); setError('') }}>
                  <option value="" disabled>{t('createProject.repoExisting')}</option>
                  {[...choices].map(name => <option key={name} value={name}>{name}</option>)}
                  <option value="+">{t('createProject.repoCreatePrivate')}</option>
                </select>
              </label>}
              {creatingRepo && <label className="block">{t('createProject.newRepoName')}
                <input required maxLength={100} className={control} value={newName} onChange={e => setNewName(e.target.value)} />
              </label>}
              {directory && repo && repo !== directory.repo && <p className="text-[var(--text-muted)]">
                {t('createProject.keepRemote')}
              </p>}
              {options ? <label className="block">{t('createProject.board')}
                <select className={control} value={boardId ?? 'choose'} onChange={e => { setBoardId(e.target.value); setWorkflow(!e.target.value) }}>
                  {needsChoice && <option disabled value="choose">{t('createProject.chooseBoard')}</option>}
                  {options.boards.map(b => <option key={b.id} value={b.id}>{b.title} #{b.number}</option>)}
                  <option value="">{t('createProject.defaultBoard')}</option>
                </select>
              </label> : directory && repo && !creatingRepo && current && !error && <p role="status">{t('createProject.scanning')}</p>}
            </>}
            {needsChoice && <p role="alert">{t('createProject.missingBoard')}</p>}
            {creationDenied && <p role="alert">{t('createProject.creationDenied')}</p>}
            {!needsChoice && (!github || !selected) && <label className="block">{t('createProject.name')}
              <input required className={control} value={title} onChange={e => setTitle(e.target.value)} />
            </label>}
            {!github && <label className="block">{t('createProject.shortDesc')}
              <input className={control} value={privateDescription} onChange={e => setPrivateDescription(e.target.value)} />
            </label>}
            {github && !needsChoice && (options || creatingRepo) && <>
              {!selected && <label className="block">{t('createProject.shortDesc')}
                <input className={control} value={description} onChange={e => setDescription(e.target.value)} />
              </label>}
              {!selected && account?.templateProjectId && <label className="flex gap-2">
                <input type="checkbox" className="accent-[var(--accent)]" checked={template} onChange={e => setTemplate(e.target.checked)} />
                {t('createProject.cloneTemplate')}
              </label>}
              <label className="flex gap-2">
                <input type="checkbox" className="accent-[var(--accent)]" checked={workflow} onChange={e => setWorkflow(e.target.checked)} />
                {t('createProject.autoSyncWorkflow')}
              </label>
              {workflow && <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">{t('createProject.autoSyncWorkflowDesc')}</p>}
            </>}
            {error && <p role="alert" className="text-amber-600 dark:text-amber-400">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} className="px-3 py-2">{t('common.cancel')}</button>
              <button type="submit" disabled={!ready || (!selected && !title.trim())}
                className="rounded-md px-3 py-2 font-medium bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45">
                {busy ? t('createProject.submitting') : needsChoice ? t('createProject.chooseBoard') : selected ? t('createProject.bind') : t('createProject.submit')}
              </button>
            </div>
          </fieldset>
        </form>
      </div>
    </div>
  )
}
