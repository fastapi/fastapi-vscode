import * as vscode from "vscode"
import {
  trackCloudAppOpened,
  trackCloudDashboardOpened,
} from "../../utils/telemetry"
import { AUTH_PROVIDER_ID } from "../auth"
import { CloudCliError, cloudCli } from "../cli"
import type { App, Config, Team } from "../types"
import { ui } from "./dialogs"

export interface MenuActions {
  signOut: () => Promise<void>
  unlinkProject: (uri: vscode.Uri) => Promise<void>
  deploy: (uri: vscode.Uri) => Promise<void>
  viewLogs: () => Promise<void>
  setAppSlug: (appId: string, slug: string) => Promise<void>
}

/**
 * MenuHandler shows interactive menus for FastAPI Cloud actions in the status bar.
 * It adapts the menu options based on the current workspace state.
 */
export class MenuHandler {
  constructor(
    private getConfig: (uri: vscode.Uri) => Promise<Config | null>,
    private getActiveWorkspaceFolder: () => vscode.Uri | null,
    private actions: MenuActions,
    private dashboardBaseUrl: string,
  ) {}

  async showMenu(): Promise<void> {
    const session = await vscode.authentication.getSession(
      AUTH_PROVIDER_ID,
      [],
      { silent: true },
    )
    if (!session) {
      void vscode.authentication.getSession(AUTH_PROVIDER_ID, [], {
        createIfNone: true,
      })
      return
    }

    const activeFolder = this.getActiveWorkspaceFolder()
    if (!activeFolder) {
      ui.showErrorMessage("No workspace folder open")
      return
    }

    const config = await this.getConfig(activeFolder)
    if (!config?.app_id) {
      await this.actions.deploy(activeFolder)
      return
    }
    await this.showAppMenu(activeFolder, config)
  }

  private async showAppMenu(
    workspaceRoot: vscode.Uri,
    config: Config,
  ): Promise<void> {
    let app: App | undefined
    let team: Team | undefined
    const command = await cloudCli.resolveCloudCli(workspaceRoot)
    if (command) {
      try {
        const [appResult, teamResult] = await Promise.all([
          cloudCli.runCloudCliJson<{ app: App }>(command, [
            "apps",
            "get",
            config.app_id,
          ]),
          cloudCli.runCloudCliJson<{ team: Team }>(command, [
            "teams",
            "get",
            config.team_id,
          ]),
        ])
        app = appResult.data?.app
        team = teamResult.data?.team
      } catch (error) {
        if (error instanceof CloudCliError && error.code === "not_found") {
          const action = await vscode.window.showWarningMessage(
            error.message,
            "Unlink",
          )
          if (action === "Unlink") {
            await this.actions.unlinkProject(workspaceRoot)
            return
          }
        } else {
          void ui.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not load app details.",
          )
        }
      }
    }

    if (app) await this.actions.setAppSlug(app.id, app.slug)

    const dashboardUrl =
      app && team
        ? `${this.dashboardBaseUrl}/${team.slug}/apps/${app.slug}/general`
        : undefined
    const items = [
      {
        label: "$(rocket) Deploy App",
        description: "Deploy your FastAPI app",
        id: "deploy",
      },
      {
        label: "$(output) Stream Application Logs",
        description: "View and stream application logs",
        id: "viewLogs",
      },
    ]
    if (app?.url) {
      items.push({
        label: "$(globe) Open App",
        description: app.url,
        id: "open",
      })
    }
    if (dashboardUrl) {
      items.push({
        label: "$(link-external) Dashboard",
        description: dashboardUrl,
        id: "dashboard",
      })
    }
    items.push({ label: "$(ellipsis) More", description: "", id: "more" })

    const selected = await ui.showQuickPick(items, {
      placeHolder: app?.slug ?? config.app_slug ?? "FastAPI Cloud",
    })

    if (selected) {
      switch (selected.id) {
        case "deploy":
          await this.actions.deploy(workspaceRoot)
          break
        case "viewLogs":
          await this.actions.viewLogs()
          break
        case "open":
          if (app?.url) {
            vscode.env.openExternal(vscode.Uri.parse(app.url))
            trackCloudAppOpened(app.slug)
          }
          break
        case "dashboard":
          if (dashboardUrl && app) {
            vscode.env.openExternal(vscode.Uri.parse(dashboardUrl))
            trackCloudDashboardOpened(app.slug)
          }
          break
        case "more":
          await this.showMoreMenu(workspaceRoot)
          break
      }
    }
  }

  private async showMoreMenu(workspaceRoot: vscode.Uri): Promise<void> {
    const items = [
      {
        label: "$(trash) Unlink Project",
        description: "Disconnect from FastAPI Cloud app",
        id: "unlink",
      },
      {
        label: "$(sign-out) Sign Out",
        description: "Sign out of FastAPI Cloud",
        id: "signout",
      },
    ]

    const selected = await ui.showQuickPick(items, {
      placeHolder: "More options",
    })

    switch (selected?.id) {
      case "unlink":
        await this.actions.unlinkProject(workspaceRoot)
        break
      case "signout":
        await this.actions.signOut()
        break
    }
  }
}
