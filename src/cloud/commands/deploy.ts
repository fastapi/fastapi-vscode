import * as vscode from "vscode"
import {
  trackCloudAppOpened,
  trackCloudDashboardOpened,
} from "../../utils/telemetry"
import type { ApiService } from "../api"
import { AUTH_PROVIDER_ID } from "../auth"
import { cloudCli } from "../cli"
import type { ConfigService } from "../config"
import {
  type App,
  type Config,
  type Deployment,
  DeploymentStatus,
  failedStatuses,
  statusMessages,
} from "../types"
import { ui } from "../ui/dialogs"
import { createNewApp, pickExistingApp, pickTeam } from "../ui/pickers"

// 300 attempts x 2 seconds = 10 minutes maximum
const MAX_POLL_ATTEMPTS = 300
const DEPLOYMENT_POLL_INTERVAL_MS = 2000
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000

export interface DeployContext {
  workspaceRoot: vscode.Uri | null
  configService: ConfigService
  apiService: ApiService
  statusBarItem: vscode.StatusBarItem
}

export async function deploy(context: DeployContext): Promise<boolean> {
  const { workspaceRoot, configService, apiService, statusBarItem } = context

  if (!workspaceRoot) {
    ui.showErrorMessage("No workspace folder open")
    return false
  }

  const updateStatus = (text: string) => {
    statusBarItem.text = `$(sync~spin) ${text}`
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
    return false
  }

  const command = await cloudCli.resolveCloudCli(workspaceRoot)
  if (!command) return false

  const existingConfig = await configService.getConfig(workspaceRoot)
  const config: Config = existingConfig ?? { app_id: "", team_id: "" }
  if (!config.app_id) {
    const team = await pickTeam(apiService)
    if (!team) return false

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
    if (!choice) return false

    let app: App | null
    if (choice.id === "create") {
      const folderName = workspaceRoot.path.split("/").pop() || "my-app"
      app = await createNewApp(apiService, team, folderName)
    } else {
      app = await pickExistingApp(apiService, team)
    }
    if (!app) return false

    config.app_id = app.id
    config.team_id = team.id
    config.app_slug = app.slug
    await configService.writeConfig(workspaceRoot, config)
  }

  try {
    updateStatus("Preparing and uploading...")
    const { data: deployment } = await cloudCli.runCloudCliJson<{
      deployment_id: string
      dashboard_url: string
    }>(command, ["deploy", "--app-id", config.app_id, "--no-wait"], {
      timeout: UPLOAD_TIMEOUT_MS,
    })
    if (!deployment?.deployment_id) {
      throw new Error(
        "Could not confirm the upload. Check the dashboard before trying again.",
      )
    }

    updateStatus("Waiting for build...")
    const result = await pollDeploymentStatus(
      apiService,
      deployment.deployment_id,
      updateStatus,
    ).catch(() => null)
    const dashboard = result?.dashboard_url || deployment.dashboard_url
    const dashboardAction = dashboard ? ["View Dashboard"] : []

    const isSuccess =
      result !== null &&
      (result.status === DeploymentStatus.success ||
        result.status === DeploymentStatus.verifying_skipped)

    if (isSuccess) {
      statusBarItem.text = `$(cloud) ${config.app_slug ?? "Deployed"}`

      const action = await ui.showInformationMessage(
        "Deployed successfully!",
        "Open App",
        ...dashboardAction,
      )

      if (action === "Open App" && result.url) {
        vscode.env.openExternal(vscode.Uri.parse(result.url))
        trackCloudAppOpened(config.app_id)
      } else if (action === "View Dashboard" && dashboard) {
        vscode.env.openExternal(vscode.Uri.parse(dashboard))
        trackCloudDashboardOpened(config.app_id)
      }
      return true
    }

    statusBarItem.text = result
      ? "$(cloud) Deploy failed"
      : "$(cloud) Deployment uploaded"
    const action = result
      ? await ui.showErrorMessage(
          result.status === DeploymentStatus.extracting_failed_archive_too_large
            ? "The extracted archive is too large. Exclude files with .fastapicloudignore."
            : "Deployment failed.",
          ...dashboardAction,
        )
      : await ui.showInformationMessage(
          "Upload complete. We couldn't confirm the deployment status.",
          ...dashboardAction,
        )
    if (action === "View Dashboard" && dashboard) {
      vscode.env.openExternal(vscode.Uri.parse(dashboard))
      trackCloudDashboardOpened(config.app_id)
    }
    return false
  } catch (error) {
    statusBarItem.text = "$(cloud) Deploy failed"
    void ui.showErrorMessage(
      `Deploy failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    )
    return false
  }
}

async function pollDeploymentStatus(
  apiService: ApiService,
  deploymentId: string,
  updateStatus: (text: string) => void,
): Promise<Deployment | null> {
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    const deployment = await apiService.getDeployment(deploymentId)

    if (
      deployment.status === DeploymentStatus.success ||
      deployment.status === DeploymentStatus.verifying_skipped
    ) {
      return deployment
    }

    if (failedStatuses.includes(deployment.status)) {
      return deployment
    }

    const message =
      statusMessages[deployment.status] || `Status: ${deployment.status}`
    updateStatus(message)

    await new Promise((resolve) =>
      setTimeout(resolve, DEPLOYMENT_POLL_INTERVAL_MS),
    )
  }

  return null
}
