import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { t } from '@shared/i18n'
import { errMessage } from '../lib/rpc'
import { errorDetails, reportError } from '../lib/report'
import { Button, cx } from './ui'

/**
 * React error boundaries. A render/effect crash inside one panel replaces only that panel with a notice
 * ("Something went wrong in <panel>") offering Reload panel (re-mounts the subtree) and Copy details;
 * the rest of the window keeps working. {@link WindowBoundary} is the last resort around the whole app.
 */

interface BoundaryProps {
  /** Panel name shown to the user ("the sidebar", "Map", …). */
  name: string
  children: ReactNode
  /** Changing this value clears a caught error (e.g. the center panel resets when the view changes). */
  resetKey?: unknown
  /** Extra action for transient roots (sheets, overlays): close them; the boundary then re-renders what is left. */
  onDismiss?: () => void
  /** Roots that float above the window (viewer, sheets, overlays): the notice is a modal card instead of filling the panel. */
  overlay?: boolean
}

interface BoundaryState {
  error: unknown
  componentStack: string | null
  generation: number
  resetKey: unknown
}

const CAUGHT = Symbol('caught')

export class PanelBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: CAUGHT, componentStack: null, generation: 0, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error }
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    if (Object.is(props.resetKey, state.resetKey)) return null
    return { resetKey: props.resetKey, error: CAUGHT, componentStack: null }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportError(`boundary:${this.props.name}`, error)
    this.setState({ componentStack: info.componentStack ?? null })
  }

  private reload = () => this.setState((s) => ({ error: CAUGHT, componentStack: null, generation: s.generation + 1 }))

  private dismiss = () => {
    this.props.onDismiss?.()
    this.reload()
  }

  private copy = () => void navigator.clipboard.writeText(errorDetails(this.props.name, this.state.error, this.state.componentStack))

  override render(): ReactNode {
    const { error, generation } = this.state
    // Bumping the key re-mounts the panel's subtree ("Reload panel").
    if (error === CAUGHT) return <Fragment key={generation}>{this.props.children}</Fragment>
    const { name, onDismiss, overlay } = this.props
    const notice = (
      <div
        role="alert"
        className={cx(
          'flex flex-col items-center justify-center gap-2 p-6 text-center',
          overlay ? 'max-w-md rounded-xl border border-line bg-panel shadow-2xl' : 'h-full w-full'
        )}
      >
        <AlertTriangle size={20} className="text-warn" />
        <div className="text-[13px] font-medium text-fg">{t('shell.boundary.panelError', { name })}</div>
        <div className="max-w-sm truncate text-xs text-muted" title={errMessage(error)}>
          {errMessage(error)}
        </div>
        <div className="mt-1 flex gap-2">
          <Button size="sm" variant="primary" onClick={this.reload}>
            {t('shell.boundary.reloadPanel')}
          </Button>
          <Button size="sm" onClick={this.copy}>
            {t('shell.boundary.copyDetails')}
          </Button>
          {onDismiss && (
            <Button size="sm" variant="ghost" onClick={this.dismiss}>
              {t('common.close')}
            </Button>
          )}
        </div>
      </div>
    )
    if (!overlay) return notice
    return <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60">{notice}</div>
  }
}

/** sessionStorage flag read by the boot sequence: restore the saved session even when the start screen is not "last". */
export const RELOAD_RESTORE_KEY = 'ck.reloadRestore'

/** Reload the window. `keepSession` reopens the current view (the session is saved on unload); otherwise All Photos. */
export function reloadWindow(keepSession: boolean): void {
  try {
    sessionStorage.setItem(RELOAD_RESTORE_KEY, keepSession ? 'last' : 'browse')
  } catch {
    /* storage unavailable: the normal start screen applies */
  }
  location.reload()
}

interface WindowState {
  error: unknown
  componentStack: string | null
}

/** Last-resort boundary around the whole window: offers a reload that brings the session back. */
export class WindowBoundary extends Component<{ children: ReactNode }, WindowState> {
  override state: WindowState = { error: CAUGHT, componentStack: null }

  static getDerivedStateFromError(error: unknown): Partial<WindowState> {
    return { error }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportError('boundary:window', error)
    this.setState({ componentStack: info.componentStack ?? null })
  }

  private copy = () => void navigator.clipboard.writeText(errorDetails(t('shell.panels.window'), this.state.error, this.state.componentStack))

  override render(): ReactNode {
    if (this.state.error === CAUGHT) return this.props.children
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 bg-bg p-8 text-center">
        <AlertTriangle size={28} className="text-warn" />
        <div className="text-[15px] font-medium text-fg">{t('shell.boundary.windowError')}</div>
        <div className="max-w-md text-muted">{t('shell.boundary.windowBody')}</div>
        <div className="max-w-md truncate text-xs text-faint">{errMessage(this.state.error)}</div>
        <div className="mt-2 flex gap-2">
          <Button variant="primary" onClick={() => reloadWindow(true)}>
            {t('shell.boundary.reloadWindow')}
          </Button>
          <Button onClick={() => reloadWindow(false)}>{t('shell.boundary.startFresh')}</Button>
          <Button variant="ghost" onClick={this.copy}>
            {t('shell.boundary.copyDetails')}
          </Button>
        </div>
      </div>
    )
  }
}
