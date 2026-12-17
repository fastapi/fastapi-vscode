import * as vscode from "vscode"
import { type CloudCliCommand, cloudCli } from "../cli"
import type { App, Team } from "../types"
import { ui } from "./dialogs"

/**
 * Shows a quick pick to select a workspace folder. Auto-selects if only one matches.
 */
export async function pickWorkspaceFolder(
  placeHolder: string,
  filter?: (uri: vscode.Uri) => boolean | Promise<boolean>,
): Promise<vscode.Uri | null> {
  const workspaceFolders = vscode.workspace.workspaceFolders

  if (!workspaceFolders || workspaceFolders.length === 0) {
    vscode.window.showErrorMessage("No workspace folder open")
    return null
  }

  let filteredFolders = workspaceFolders
  if (filter) {
    const matches = await Promise.all(
      workspaceFolders.map(({ uri }) => filter(uri)),
    )
    filteredFolders = workspaceFolders.filter((_, index) => matches[index])
  }

  if (filteredFolders.length === 0) {
    return null
  }

  if (filteredFolders.length === 1) {
    return filteredFolders[0].uri
  }

  const items = filteredFolders.map((folder) => ({
    label: folder.name,
    description: folder.uri.fsPath,
    uri: folder.uri,
  }))

  const selected = await vscode.window.showQuickPick(items, { placeHolder })
  return selected?.uri ?? null
}

/**
 * Shows a quick pick to select a team. Auto-selects if only one team.
 */
export async function pickTeam(command: CloudCliCommand): Promise<Team | null> {
  let teams: Team[] | undefined
  try {
    const { data } = await cloudCli.runCloudCliJson<{ teams: Team[] }>(
      command,
      ["teams", "list"],
    )
    teams = data?.teams
  } catch (error) {
    ui.showErrorMessage(
      error instanceof Error ? error.message : "Failed to list teams.",
    )
    return null
  }

  if (!teams?.length) {
    ui.showErrorMessage(
      "No teams found. Please create a team on FastAPI Cloud first.",
    )
    return null
  }

  if (teams.length === 1) {
    return teams[0]
  }

  const teamItems = teams.map((t) => ({ label: t.name, team: t }))
  const picked = await ui.showQuickPick(teamItems, {
    placeHolder: "Select a team",
  })

  return picked?.team ?? null
}

type AppIdentity = Pick<App, "id" | "slug">
type ListedApp = AppIdentity & { url: string | null }

/**
 * Shows a quick pick to select an existing app from a team.
 */
export async function pickExistingApp(
  command: CloudCliCommand,
  team: Team,
): Promise<ListedApp | null> {
  let apps: ListedApp[] | undefined
  try {
    const { data } = await cloudCli.runCloudCliJson<{ apps: ListedApp[] }>(
      command,
      ["apps", "list", "--team-id", team.id],
    )
    apps = data?.apps
  } catch (error) {
    ui.showErrorMessage(
      error instanceof Error ? error.message : "Failed to list apps.",
    )
    return null
  }

  if (!apps?.length) {
    ui.showErrorMessage(
      "No apps found for this team. Please create an app on FastAPI Cloud first.",
    )
    return null
  }

  const appItems = apps.map((a) => ({
    label: a.slug,
    description: a.url ?? undefined,
    app: a,
  }))
  const picked = await ui.showQuickPick(appItems, {
    placeHolder: "Select an app",
  })

  return picked?.app ?? null
}

/** Shows an input box and creates the app through the CLI. */
export async function createNewApp(
  command: CloudCliCommand,
  team: Team,
  defaultName: string,
): Promise<AppIdentity | null> {
  const appName = await vscode.window.showInputBox({
    prompt: "Enter app name",
    value: defaultName,
    validateInput: (value) => {
      if (!value || value.length < 2)
        return "Name must be at least 2 characters."
      if (!/^[a-z0-9-]+$/.test(value))
        return "Name can only contain lowercase letters, numbers, and hyphens."
      return null
    },
  })

  if (!appName) return null

  try {
    const { data } = await cloudCli.runCloudCliJson<{ app: AppIdentity }>(
      command,
      ["apps", "create", "--team-id", team.id, "--name", appName],
      { timeout: 0 },
    )
    if (!data?.app?.id || !data.app.slug) {
      throw new Error(
        "Could not confirm app creation. Check the dashboard before trying again.",
      )
    }
    return data.app
  } catch (error) {
    ui.showErrorMessage(
      `Failed to create app: ${error instanceof Error ? error.message : "Unknown error"}`,
    )
    return null
  }
}
