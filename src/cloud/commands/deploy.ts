import * as vscode from "vscode"
import { log } from "../../utils/logger"
import { trackCloudDashboardOpened } from "../../utils/telemetry"
import type { ApiService } from "../api"
import { AUTH_PROVIDER_ID } from "../auth"
import { cloudCli } from "../cli"
import type { ConfigService } from "../config"
import { ui } from "../ui/dialogs"
import { createNewApp, pickExistingApp, pickTeam } from "../ui/pickers"

export interface DeployContext {
  workspaceRoot: vscode.Uri | null
  configService: ConfigService
  apiService: ApiService
  statusBarItem: vscode.StatusBarItem
}

export async function deploy(
  context: DeployContext,
): Promise<string | undefined> {
  const { workspaceRoot, configService, apiService, statusBarItem } = context

  if (!workspaceRoot) {
    ui.showErrorMessage("No workspace folder open")
    return undefined
  }

  const session = await vscode.authentication.getSession(AUTH_PROVIDER_ID, [], {
    silent: true,
  })
  if (!session) {
    const result = await ui.showErrorMessage(
      "Please sign in to FastAPI Cloud first.",
      "Sign In",
    )
    if (result === "Sign In") {
      vscode.commands.executeCommand("fastapi-vscode.signIn")
    }
    return undefined
  }

  const command = await cloudCli.resolveCloudCli(workspaceRoot)
  if (!command) return undefined

  let config = await configService.getConfig(workspaceRoot)
  if (!config?.app_id) {
    const team = await pickTeam(apiService)
    if (!team) return undefined

    const choice = await ui.showQuickPick(
      [
        {
          label: "$(add) Create New App",
          description: "Create a new app and deploy",
          id: "create",
        },
        {
          label: "$(link) Link Existing App",
          description: "Connect to an app already on FastAPI Cloud",
          id: "link",
        },
      ],
      { placeHolder: "Set up FastAPI Cloud" },
    )
    if (!choice) return undefined

    const app =
      choice.id === "create"
        ? await createNewApp(
            apiService,
            team,
            workspaceRoot.path.split("/").pop() || "my-app",
          )
        : await pickExistingApp(apiService, team)
    if (!app) return undefined

    config = { app_id: app.id, team_id: team.id, app_slug: app.slug }
    await configService.writeConfig(workspaceRoot, config)
  }

  const appId = config.app_id
  try {
    statusBarItem.text = "$(sync~spin) Preparing and uploading..."
    const { data } = await cloudCli.runCloudCliJson<{
      dashboard_url: string
    }>(command, ["deploy", "--app-id", appId], {
      timeout: 0,
    })
    const dashboardUrl = data?.dashboard_url
    if (!dashboardUrl) {
      throw new Error(
        "Could not confirm the upload. Check the dashboard before trying again.",
      )
    }

    statusBarItem.text = `$(cloud) ${config.app_slug ?? "Upload complete"}`
    void ui
      .showInformationMessage("Upload complete", "View Dashboard")
      .then(async (action) => {
        if (action === "View Dashboard") {
          await vscode.env.openExternal(vscode.Uri.parse(dashboardUrl))
          trackCloudDashboardOpened(appId)
        }
      })
      .catch(() => log("Could not handle the upload completion notification."))
    return appId
  } catch (error) {
    statusBarItem.text = "$(cloud) Deploy failed"
    void ui.showErrorMessage(
      `Deploy failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    )
    return undefined
  }
}
