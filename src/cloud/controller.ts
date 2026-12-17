/**
 * CloudController manages the state and interactions of FastAPI Cloud status bar,
 * including authentication, project linking, and deployment.
 */
import * as vscode from "vscode"
import { AUTH_PROVIDER_ID } from "./auth"
import { signOut } from "./commands/auth"
import { deploy } from "./commands/deploy"
import { LOGS_VIEW_ID } from "./commands/logs"
import { linkProject, unlinkProject } from "./commands/project"
import type { ConfigService } from "./config"
import type { AuthProvider } from "./types"
import { MenuHandler } from "./ui/menus"
import { StatusBarManager } from "./ui/statusBar"

export function getActiveWorkspaceFolder(): vscode.Uri | null {
  const activeEditor = vscode.window.activeTextEditor
  if (activeEditor) {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(
      activeEditor.document.uri,
    )
    if (workspaceFolder) {
      return workspaceFolder.uri
    }
  }
  return vscode.workspace.workspaceFolders?.[0]?.uri ?? null
}

export class CloudController {
  private statusBarManager: StatusBarManager
  private menuHandler: MenuHandler
  private authProvider: AuthProvider
  private sessionListener?: vscode.Disposable
  private statusBarItem: vscode.StatusBarItem

  constructor(
    authProvider: AuthProvider,
    private configService: ConfigService,
    dashboardBaseUrl: string,
    statusBarItem: vscode.StatusBarItem,
    workspaceState: vscode.Memento,
  ) {
    this.authProvider = authProvider
    this.statusBarItem = statusBarItem

    this.statusBarManager = new StatusBarManager(
      statusBarItem,
      (uri) => this.configService.getConfig(uri),
      () => getActiveWorkspaceFolder(),
      workspaceState,
    )

    this.menuHandler = new MenuHandler(
      (uri) => this.configService.getConfig(uri),
      () => getActiveWorkspaceFolder(),
      {
        signOut: () => this.signOut(),
        unlinkProject: (uri) => this.unlinkProject(uri),
        deploy: (uri) => this.deploy(uri),
        viewLogs: () => this.viewLogs(),
        setAppSlug: (appId, slug) =>
          this.statusBarManager.setAppSlug(appId, slug),
      },
      dashboardBaseUrl,
    )
  }

  showStatusBar(): void {
    this.statusBarManager.show()

    if (!this.sessionListener) {
      this.sessionListener = vscode.authentication.onDidChangeSessions((e) => {
        if (e.provider.id === AUTH_PROVIDER_ID)
          void this.statusBarManager.update()
      })
    }
  }

  async initialize(): Promise<void> {
    this.configService.onConfigStateChanged(() =>
      this.statusBarManager.update(),
    )
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      this.configService.startWatching(folder.uri)
    }
    await this.statusBarManager.update()
  }

  async addWorkspaceFolder(uri: vscode.Uri): Promise<void> {
    this.configService.startWatching(uri)
    await this.statusBarManager.update()
  }

  removeWorkspaceFolder(uri: vscode.Uri): void {
    this.configService.stopWatching(uri)
    void this.statusBarManager.update()
  }

  async showMenu(): Promise<void> {
    await this.menuHandler.showMenu()
  }

  async signOut(): Promise<void> {
    const didSignOut = await signOut(this.authProvider)
    if (didSignOut) {
      await this.statusBarManager.update()
    }
  }

  async linkProject(workspaceRoot?: vscode.Uri): Promise<void> {
    const linked = await linkProject(workspaceRoot)
    if (linked) {
      await this.statusBarManager.update()
    }
  }

  async unlinkProject(workspaceRoot?: vscode.Uri): Promise<void> {
    const unlinked = await unlinkProject(
      (uri) => this.configService.getConfig(uri),
      workspaceRoot,
    )
    if (unlinked) {
      await this.statusBarManager.update()
    }
  }

  async viewLogs(): Promise<void> {
    await vscode.commands.executeCommand(`${LOGS_VIEW_ID}.focus`)
  }

  async deploy(workspaceRoot?: vscode.Uri): Promise<void> {
    const root = workspaceRoot ?? getActiveWorkspaceFolder()

    await deploy({
      workspaceRoot: root,
      configService: this.configService,
      statusBarItem: this.statusBarItem,
    })

    await this.statusBarManager.update()
  }

  dispose(): void {
    this.sessionListener?.dispose()
    this.statusBarManager.dispose()
  }
}
