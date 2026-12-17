import * as vscode from "vscode"
import {
  trackCloudProjectLinked,
  trackCloudProjectUnlinked,
} from "../../utils/telemetry"
import { cloudCli } from "../cli"
import type { Config } from "../types"
import { pickExistingApp, pickTeam, pickWorkspaceFolder } from "../ui/pickers"

export async function linkProject(
  workspaceRoot?: vscode.Uri,
): Promise<vscode.Uri | null> {
  const targetFolder =
    workspaceRoot ??
    (await pickWorkspaceFolder("Select workspace folder to link"))
  if (!targetFolder) return null

  const command = await cloudCli.resolveCloudCli(targetFolder)
  if (!command) return null

  const team = await pickTeam(command)
  if (!team) return null

  const app = await pickExistingApp(command, team)
  if (!app) return null

  await cloudCli.runCloudCliJson(command, [
    "apps",
    "link",
    "--app-id",
    app.id,
    "--force",
  ])
  trackCloudProjectLinked(app.slug)
  vscode.window.showInformationMessage(`Linked to ${app.slug}`)
  return targetFolder
}

export async function unlinkProject(
  getConfig: (uri: vscode.Uri) => Promise<Config | null>,
  workspaceRoot?: vscode.Uri,
): Promise<vscode.Uri | null> {
  const targetFolder =
    workspaceRoot ??
    (await pickWorkspaceFolder(
      "Select workspace folder to unlink",
      async (uri) => Boolean((await getConfig(uri))?.app_id),
    ))
  if (!targetFolder) return null

  const label = (await getConfig(targetFolder))?.app_slug ?? "this app"

  const confirm = await vscode.window.showWarningMessage(
    `Unlink "${label}" from this project?`,
    { modal: true },
    "Unlink",
  )

  if (confirm !== "Unlink") return null

  const command = await cloudCli.resolveCloudCli(targetFolder)
  if (!command) return null

  try {
    await cloudCli.runCloudCliJson(command, ["apps", "unlink"])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    void vscode.window.showErrorMessage(`Failed to unlink app: ${message}`)
    return null
  }

  trackCloudProjectUnlinked(label)
  return targetFolder
}
