import * as vscode from "vscode"
import { log } from "../../utils/logger"
import { AUTH_PROVIDER_ID } from "../auth"
import type { Config } from "../types"

const STATUS_BAR_UPDATE_DEBOUNCE_MS = 100
const STATUS_DEFAULT = "$(cloud) FastAPI Cloud"
const STATUS_SIGN_IN = "$(cloud) Sign into FastAPI Cloud"
const STATUS_DEPLOY = "$(rocket) Deploy to FastAPI Cloud"
const APP_SLUG_KEY_PREFIX = "cloud.appSlug."

export class StatusBarManager {
  private activeEditorListener?: vscode.Disposable
  private statusBarUpdateTimeout?: NodeJS.Timeout
  private latestUpdate = 0

  constructor(
    private statusBarItem: vscode.StatusBarItem,
    private getConfig: (uri: vscode.Uri) => Promise<Config | null>,
    private getActiveWorkspaceFolder: () => vscode.Uri | null,
    private readonly workspaceState: vscode.Memento,
  ) {}

  show(): void {
    this.statusBarItem.text = STATUS_DEFAULT
    this.statusBarItem.show()

    if (!this.activeEditorListener) {
      this.activeEditorListener = vscode.window.onDidChangeActiveTextEditor(
        () => {
          // Debounce status bar updates to avoid excessive auth calls
          if (this.statusBarUpdateTimeout) {
            clearTimeout(this.statusBarUpdateTimeout)
          }
          this.statusBarUpdateTimeout = setTimeout(() => {
            this.update()
          }, STATUS_BAR_UPDATE_DEBOUNCE_MS)
        },
      )
    }
  }

  async setAppSlug(appId: string, slug: string): Promise<void> {
    const key = APP_SLUG_KEY_PREFIX + appId
    try {
      if (this.workspaceState.get<string>(key) !== slug) {
        await this.workspaceState.update(key, slug)
      }
    } catch (error) {
      log(`Failed to save the Cloud app name: ${error}`)
    }
    await this.update()
  }

  async update(): Promise<void> {
    const update = ++this.latestUpdate
    let text = STATUS_SIGN_IN
    try {
      const session = await vscode.authentication.getSession(
        AUTH_PROVIDER_ID,
        [],
        { silent: true },
      )

      if (session) {
        const activeFolder = this.getActiveWorkspaceFolder()
        const config = activeFolder && (await this.getConfig(activeFolder))

        if (activeFolder && this.statusBarItem.text.includes("$(sync~spin)")) {
          return
        }
        if (config?.app_id) {
          const key = APP_SLUG_KEY_PREFIX + config.app_id
          const slug = this.workspaceState.get<string>(key) ?? config.app_slug
          text = slug ? `$(cloud) ${slug}` : STATUS_DEFAULT
        } else {
          text = STATUS_DEPLOY
        }
      }
    } catch (err) {
      // Auth provider may not be ready yet
      log(`Failed to update status bar: ${err}`)
    }
    if (update === this.latestUpdate) this.statusBarItem.text = text
  }

  dispose(): void {
    this.latestUpdate++
    this.activeEditorListener?.dispose()
    if (this.statusBarUpdateTimeout) {
      clearTimeout(this.statusBarUpdateTimeout)
    }
    this.statusBarItem.dispose()
  }
}
