import * as vscode from "vscode"
import {
  trackCloudAppOpened,
  trackCloudDashboardOpened,
} from "../../utils/telemetry"
import { AUTH_PROVIDER_ID } from "../auth"
import { cloudCli } from "../cli"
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
    const appDetails = this.loadApp(workspaceRoot, config.app_id).catch(
      (error: unknown) => ({ error }),
    )
    const selected = await ui.showQuickPick(
      [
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
        { label: "$(globe) Open App", id: "open" },
        { label: "$(link-external) Dashboard", id: "dashboard" },
        { label: "$(ellipsis) More", id: "more" },
      ],
      { placeHolder: config.app_slug ?? "FastAPI Cloud" },
    )

    switch (selected?.id) {
      case "deploy":
        await this.actions.deploy(workspaceRoot)
        break
      case "viewLogs":
        await this.actions.viewLogs()
        break
      case "more":
        await this.showMoreMenu(workspaceRoot)
        break
      case "open":
      case "dashboard": {
        try {
          const details = await appDetails
          if (!details) return
          if ("error" in details) throw details.error

          const { app, command } = details
          if (selected.id === "open") {
            if (!app.url) {
              void ui.showInformationMessage("This app has no public URL yet.")
              return
            }
            void vscode.env.openExternal(vscode.Uri.parse(app.url))
            trackCloudAppOpened(app.slug)
            return
          }

          const { data } = await cloudCli.runCloudCliJson<{ team: Team }>(
            command,
            ["teams", "get", config.team_id],
          )
          if (!data?.team) throw new Error("Could not load team details.")
          const url = `${this.dashboardBaseUrl}/${data.team.slug}/apps/${app.slug}/general`
          void vscode.env.openExternal(vscode.Uri.parse(url))
          trackCloudDashboardOpened(app.slug)
        } catch (error) {
          void ui.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not load app details.",
          )
        }
        return
      }
    }
    await appDetails
  }

  private async loadApp(workspaceRoot: vscode.Uri, appId: string) {
    const command = await cloudCli.resolveCloudCli(workspaceRoot)
    if (!command) return

    const { data } = await cloudCli.runCloudCliJson<{ app: App }>(command, [
      "apps",
      "get",
      appId,
    ])
    if (!data?.app) throw new Error("Could not load app details.")

    const { app } = data
    await this.actions.setAppSlug(app.id, app.slug)
    return { app, command }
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
